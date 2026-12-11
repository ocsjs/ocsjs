const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');

/**
 * 将 exec 错误信息输出到 stdout
 * @param {string} command
 * @param {...any} opts
 */
function execOut(command, ...opts) {
	const cmd = opts.length > 1 ? exec(command, opts[0], opts[1]) : exec(command, opts[0]);
	cmd.stdout?.pipe(process.stdout);
	cmd.stderr?.pipe(process.stdout);
	return cmd;
}

exports.execOut = execOut;

/** @param {unknown} err */
const errMsg = (err) => (err instanceof Error ? err.message : String(err));

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_MAP = new Map([...BASE64_CHARS].map((c, i) => [c, i]));

/**
 * 解码 sourcemap mappings 中的一个 VLQ 段，返回数值数组
 * @param {string} segment
 * @returns {number[]}
 */
function decodeVlqSegment(segment) {
	const result = [];
	let shift = 0;
	let value = 0;
	for (const char of segment) {
		let digit = BASE64_MAP.get(char);
		if (digit === undefined) {
			throw new Error('非法的 sourcemap VLQ 字符: ' + char);
		}
		const hasContinuation = digit & 32;
		digit &= 31;
		value += digit << shift;
		if (hasContinuation) {
			shift += 5;
			continue;
		}
		const negative = value & 1;
		value >>= 1;
		result.push(negative ? -value : value);
		shift = 0;
		value = 0;
	}
	return result;
}

/**
 * 解析 sourcemap mappings，返回每个源文件在产物中的最小行号（0 基）。
 * @param {{ mappings: string, sources: string[] }} map
 * @returns {Map<string, number>} source 相对路径 -> 产物行号
 */
function parseModuleStartLines(map) {
	/** @type {Map<string, number>} */
	const result = new Map();
	// source 索引在整个 mappings 中是累计增量编码
	let sourceIndex = 0;
	map.mappings.split(';').forEach((lineMappings, generatedLine) => {
		if (!lineMappings) {
			return;
		}
		for (const segment of lineMappings.split(',')) {
			const fields = decodeVlqSegment(segment);
			// 字段: [生成列, 源文件索引增量, 源行增量, 源列增量, (名称索引增量)]
			if (fields.length >= 4) {
				sourceIndex += fields[1];
				const source = map.sources[sourceIndex];
				if (!source) {
					continue;
				}
				const prev = result.get(source);
				if (prev === undefined || generatedLine < prev) {
					result.set(source, generatedLine);
				}
			}
		}
	});
	return result;
}

/**
 * 基于 sourcemap 向 bundle 注入模块边界注释与分区横幅。
 *
 * 原理：rollup/esbuild 会剥离 transform 阶段的普通注释，
 * 而 sourcemap 精确记录了每行产物对应的源文件，因此构建后用映射反查
 * 每个模块在产物中的首行。第三方库的前置由构建期入口（packages/scripts/libs.entry.js）固定执行顺序实现，
 * 单行化由本函数通过"合法注释哨兵 + esbuild 空白压缩 + 哨兵拆分"实现。
 *
 * 安全措施：注入后做一次语法校验（只解析不执行），失败则不落盘。
 * 注入完成后移除 sourceMappingURL 注释并删除 .map 文件（不随产物发布）。
 *
 * @param {string} bundlePath 产物文件路径（如 dist/index.js）
 * @param {string} repoRoot 仓库根目录（用于把源路径转成可对照 GitHub 的相对路径）
 */
async function injectModuleBoundaryComments(bundlePath, repoRoot) {
	const mapPath = bundlePath + '.map';
	if (!fs.existsSync(mapPath)) {
		console.warn('[inject-module-comments] sourcemap 不存在，跳过: ' + mapPath);
		return;
	}

	const code = fs.readFileSync(bundlePath, 'utf8');
	const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
	const mapDir = path.dirname(mapPath);
	const startLines = parseModuleStartLines(map);

	/** @param {string} source */
	const toLabel = (source) => {
		const absolute = path.resolve(mapDir, source).replace(/\\/g, '/');
		const nmIndex = absolute.lastIndexOf('node_modules/');
		if (nmIndex >= 0) {
			return 'npm包: ' + absolute.slice(nmIndex + 'node_modules/'.length);
		}
		// pnpm link 联调时 easy-us 被解析到本地仓库路径（如 ../eus/lib/...），标注为 npm 包名
		const eusIndex = absolute.lastIndexOf('/eus/');
		if (eusIndex >= 0) {
			return 'npm包: easy-us/' + absolute.slice(eusIndex + '/eus/'.length);
		}
		return '源码: ' + path.relative(repoRoot, absolute).replace(/\\/g, '/');
	};

	const lines = code.split('\n');
	// 按产物行号升序排列，使注释呈现模块的实际执行顺序
	const inserts = [...startLines.entries()]
		// 跳过虚拟模块（\0 开头的 rollup 内部模块）
		.filter(([source]) => !source.includes('\0'))
		.map(([source, line]) => ({ line, label: toLabel(source) }))
		.sort((a, b) => a.line - b.line);

	/**
	 * @typedef {{ label: string, isLib: boolean, lines: string[] }} ModuleSection
	 */
	/** 切分模块段（按下个模块的首个映射行为界） @type {ModuleSection[]} */
	const sections = [];
	for (let i = 0; i < inserts.length; i++) {
		const start = inserts[i].line;
		const end = i + 1 < inserts.length ? inserts[i + 1].line : lines.length;
		if (end <= start) {
			continue;
		}
		sections.push({
			label: inserts[i].label,
			isLib: inserts[i].label.startsWith('npm包:'),
			lines: lines.slice(start, end)
		});
	}
	// 第一个模块之前的内容（UMD 包装头、'use strict'、构建工具 helper 等）保持原位
	const prelude = inserts.length ? lines.slice(0, inserts[0].line).join('\n') : code;

	/** @param {string[]} sectionLines */
	const tryParse = (sectionLines) => {
		try {
			// eslint-disable-next-line no-new, no-new-func
			new Function(sectionLines.join('\n'));
			return true;
		} catch {
			return false;
		}
	};

	const esbuild = require('esbuild');
	const SENTINEL_RE = /\/\*!OCSMOD(\d+)\*\//;

	/**
	 * 组合搜索边缘借行修复：从上段尾部借 p 行、下段头部借 n 行使整段可解析。
	 * CJS 模块会被 commonjs 插件包一层 wrapper（首尾行不参与 sourcemap 映射），
	 * 按"首个映射行"切分时 wrapper 的开头落在上一个段尾部、结尾留在当前段，
	 * 需要在两侧借行补全。
	 *
	 * @param {string[]} workLines 当前段全部行
	 * @param {ModuleSection | null} prev 上一个段（可借尾部行）
	 * @param {ModuleSection | null} next 下一个段（可借头部行）
	 * @returns {{ head: string[], tail: string[] } | null} 借到的首/尾行，无法修复返回 null
	 */
	const findEdgeRepair = (workLines, prev, next) => {
		for (let total = 1; total <= 8; total++) {
			for (let p = 0; p <= total; p++) {
				const n = total - p;
				if (p > 0 && (!prev || prev.lines.length <= p)) {
					continue;
				}
				if (n > 0 && (!next || next.lines.length <= n)) {
					continue;
				}
				const head = p > 0 && prev ? prev.lines.slice(-p) : [];
				const tail = n > 0 && next ? next.lines.slice(0, n) : [];
				if (tryParse([...head, ...workLines, ...tail])) {
					return { head, tail };
				}
			}
		}
		return null;
	};

	/**
	 * 单行化一段连续的第三方库区。
	 *
	 * 先从相邻区域借行使整段可解析，再在每个模块首行前插入合法注释哨兵
	 * （legal comment 在 esbuild 空白压缩中原位保留），整段单行化后按哨兵拆分，
	 * 得到每模块一行注释 + 一行代码。
	 *
	 * @param {ModuleSection[]} run 连续的库模块段
	 * @param {ModuleSection | null} prev 上一个段（可借尾部行）
	 * @param {ModuleSection | null} next 下一个段（可借头部行）
	 * @returns {Promise<string[]>}
	 */
	const compactLibRun = async (run, prev, next) => {
		/** @type {string[]} */
		const headBorrow = [];
		/** @type {string[]} */
		const tailBorrow = [];
		const workLines = run.flatMap((s) => s.lines);

		// 边缘借行修复
		if (!tryParse(workLines)) {
			const repair = findEdgeRepair(workLines, prev, next);
			if (!repair) {
				console.warn(`[inject-module-comments] 库区 "${run[0].label}" 等 ${run.length} 段边缘修复失败，保留多行`);
				return run.map((s) => `// ── [模块] ${s.label} ──\n${s.lines.join('\n')}`);
			}
			if (repair.head.length > 0 && prev) {
				headBorrow.push(...prev.lines.splice(-repair.head.length));
			}
			if (repair.tail.length > 0 && next) {
				tailBorrow.push(...next.lines.splice(0, repair.tail.length));
			}
		}

		// 插入哨兵：借来的头部行归入第一个模块之前，尾部行追加到末尾
		const withSentinel = [];
		run.forEach((s, k) => {
			withSentinel.push(`/*!OCSMOD${k}*/`);
			if (k === 0) {
				withSentinel.push(...headBorrow);
			}
			withSentinel.push(...s.lines);
		});
		withSentinel.push(...tailBorrow);

		let minified;
		try {
			minified = await esbuild.transform(withSentinel.join('\n'), {
				minifyWhitespace: true,
				minifyIdentifiers: false,
				minifySyntax: false,
				legalComments: 'inline'
			});
		} catch (err) {
			console.warn(`[inject-module-comments] 库区 "${run[0].label}" 单行化失败，保留多行: ${errMsg(err)}`);
			return run.map((s) => `// ── [模块] ${s.label} ──\n${s.lines.join('\n')}`);
		}

		// 按哨兵拆分为每模块一行
		const parts = minified.code.split(SENTINEL_RE);
		// parts: [前导, '0', code0, '1', code1, ...]
		if (parts.length < run.length * 2) {
			console.warn(
				`[inject-module-comments] 库区 "${run[0].label}" 哨兵丢失（esbuild 未保留 legal comment），保留多行`
			);
			return run.map((s) => `// ── [模块] ${s.label} ──\n${s.lines.join('\n')}`);
		}
		const blocks = [];
		const preludePart = parts[0].trim();
		for (let k = 0; k < run.length; k++) {
			const codePart = (parts[k * 2 + 2] || '').trim();
			// 第一个模块带上借来的前导行
			const body = k === 0 && preludePart ? preludePart + ' ' + codePart : codePart;
			blocks.push(`// ── [模块] ${run[k].label} ──\n${body}`);
		}
		return blocks;
	};

	/**
	 * 第一遍：先处理所有连续库区（借行修复会修改相邻段的 lines，
	 * 必须在任何组装输出之前完成，避免内容重复）。
	 * @type {Map<number, string[]>} 库区起始下标 -> 文本块
	 */
	const runBlocks = new Map();
	for (let i = 0; i < sections.length; i++) {
		if (!sections[i].isLib) {
			continue;
		}
		let j = i;
		while (j < sections.length && sections[j].isLib) {
			j++;
		}
		// run 的前驱/后继必为非库段或空（run 是极大连续库段），借行不会影响其他库区
		runBlocks.set(i, await compactLibRun(sections.slice(i, j), sections[i - 1] || null, sections[j] || null));
		i = j - 1;
	}

	// 第二遍：按执行顺序组装，库段输出单行化文本块，源码段保持原样
	const blocks = [];
	let libZoneBannered = false;
	let srcZoneBannered = false;
	for (let i = 0; i < sections.length; i++) {
		if (!sections[i].isLib) {
			if (!srcZoneBannered) {
				blocks.push(
					'',
					'// ════════════════════════════════════════════════════════════',
					'// 以下为 OCS 项目源码（未压缩，与 https://github.com/ocsjs/ocsjs 一致）',
					'// ════════════════════════════════════════════════════════════'
				);
				srcZoneBannered = true;
			}
			blocks.push(`// ── [模块] ${sections[i].label} ──\n${sections[i].lines.join('\n')}`);
			continue;
		}
		if (runBlocks.has(i)) {
			if (!libZoneBannered) {
				blocks.push(
					'// ════════════════════════════════════════════════════════════',
					'// 以下为第三方开源库（为节省篇幅单行展示，可读源码见对应 npm 包）',
					'// ════════════════════════════════════════════════════════════'
				);
				libZoneBannered = true;
			}
			blocks.push(...(runBlocks.get(i) || []));
		}
		// 库区后续段已包含在 runBlocks 中，跳过
	}

	const output = [prelude, ...blocks]
		.join('\n')
		// 移除 sourcemap 引用注释
		.replace(/\n?\/\/# sourceMappingURL=.*(\n)?$/, '\n');

	// 语法校验（只解析不执行）
	// eslint-disable-next-line no-new, no-new-func
	new Function(output);

	fs.writeFileSync(bundlePath, output);
	fs.unlinkSync(mapPath);
	const libCount = sections.filter((s) => s.isLib).length;
	console.log(
		`[inject-module-comments] 第三方库 ${libCount} 段已单行化，源码 ${
			sections.length - libCount
		} 段保持原样: ${bundlePath}`
	);
}

exports.injectModuleBoundaryComments = injectModuleBoundaryComments;

/**
 * CSS 单行化（仅去注释与多余空白，不改写任何规则）。
 * 用于把内联样式表压缩为一行，减少用户脚本中的"样式密墙"。
 * 失败时返回原始文本（功能不受影响）。
 * @param {string} css
 * @returns {string}
 */
function minifyCssToSingleLine(css) {
	try {
		const esbuild = require('esbuild');
		return esbuild
			.transformSync(css, { loader: 'css', minifyWhitespace: true, minifyIdentifiers: false, minifySyntax: false })
			.code.trim();
	} catch (err) {
		console.warn('[minify-css] 单行化失败，使用原始样式:', errMsg(err));
		return css;
	}
}

exports.minifyCssToSingleLine = minifyCssToSingleLine;
