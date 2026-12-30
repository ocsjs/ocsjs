import {
	SimplifyWorkResult,
	WorkerEvents,
	WorkResult,
	defaultAnswerWrapperHandler,
	AnswererWrapper,
	SearchInformation,
	WorkContext,
	$
} from '@ocsjs/core';
import { $ui, $message, MessageElement, Script, h, CommonEventEmitter, cors, $elements } from 'easy-us';
import { CommonEvents, CommonProject } from '../projects/common';
import { $console, BackgroundProject } from '../projects/background';
import { CommonWorkOptions } from '.';
import { createIframeControlSession } from './iframe-control-bar';
import {
	buildAnswererEnv,
	createAnswererWrappersSignature,
	createImageSuggestion,
	imageToBase64,
	ImageSuggestionResult,
	isAnswererWrappersSupportImageOptimize
} from './answerer-env';

// 重新导出，保持对外 API 不变（common.ts / exploration.ts 等仍从本文件导入）
export {
	buildAnswererEnv,
	createAnswererWrappersSignature,
	createImageSuggestion,
	imageToBase64,
	isAnswererWrappersSupportImageOptimize
};
export type { ImageSuggestionResult };
// extractTextWithImages / ExtractTextOptions 已在下方直接 export

/** commonWork 单次调用的可变状态（render 处理器通过绑定引用读取，重复调用时替换引用避免串台） */
interface CommonWorkState {
	worker: CommonEventEmitter<WorkerEvents> | undefined;
	/** 是否已经按下了开始按钮 */
	startBtnPressed: boolean;
	/** 是否题库配置检查失败 */
	checkFailed: boolean;
	/** 是否正在运行 */
	running: boolean;
	/** 当前控制面板元素（start 后为 [暂停|重新答题] 运行态面板） */
	controlPanel: HTMLElement | null;
	/** 是否暂停中（提升到 state：面板重建后按钮状态与 worker 实际状态保持一致） */
	paused: boolean;
	/** 嵌入脚本面板的搜索结果区域（复用避免 createWorkResultsPanel 监听器累积） */
	resultPanel: HTMLElement | null;
}

/**
 * 各脚本的 render 处理器绑定。
 * 每个脚本仅注册一次处理器；重复调用 commonWork 时仅替换执行内容引用，
 * 避免处理器无限叠加、旧闭包持有失效状态互相覆盖面板。
 */
const commonWorkRenderBindings = new WeakMap<Script, { current: () => void }>();

/** 为脚本注册一次性的 render 处理器；已注册过时更新其执行内容 */
function bindCommonWorkRender(script: Script, render: () => void) {
	const binding = commonWorkRenderBindings.get(script);
	if (binding) {
		binding.current = render;
		return;
	}
	const created = { current: render };
	commonWorkRenderBindings.set(script, created);
	script.on('render', () => created.current());
}

/**
 * 通用作业考试工具方法
 * 子 iframe 中无法操作 top 层元素，可直接传递 script: undefined
 */
export function commonWork(options: {
	mount_script?: Script;
	/**
	 * 子 iframe 操控面板：开启后，若当前运行于子 iframe 中（self !== top），
	 * worker 创建后会在顶层窗口的 $elements.root 中渲染操控条（暂停/继续 + 重新答题），
	 * 共享顶层样式；按钮指令经 cors 跨窗口回传子帧执行（见 utils/iframe-control-bar.ts）。
	 */
	iframe_control?: boolean;
	start_delay_seconds?: number;
	workerProvider: (opts: CommonWorkOptions) => CommonEventEmitter<WorkerEvents> | undefined;
	beforeRunning?: () => void | Promise<void>;
	onRestart?: () => void | Promise<void>;
	onWorkerCreated?: (worker: CommonEventEmitter<WorkerEvents>) => void | Promise<void>;
}) {
	// 置顶当前脚本
	if (options.mount_script) BackgroundProject.scripts.render.methods.pin(options.mount_script);

	// worker 工作状态统一通过 CommonEvents.emitWorkerStateChange 广播：
	// 结果面板按钮显隐与搜题气泡均以该事件为唯一数据源

	CommonProject.scripts.settings.on('answerer-wrapper-change', async (curr, prev) => {
		$console.log('answerer-wrapper-change curr.length', curr.length);
		if (curr.length > 0) {
			state.checkFailed = false;
			state.startBtnPressed = false;
			await closeAnswerWrapperEmptyWarning();
			start();
		}
	});
	let workOptions = CommonProject.scripts.settings.methods.getWorkOptions();

	/** 本次调用的可变状态（实例隔离，不与其它 commonWork 调用共享） */
	const state: CommonWorkState = {
		worker: undefined,
		startBtnPressed: false,
		checkFailed: false,
		running: false,
		controlPanel: null,
		paused: false,
		resultPanel: null
	};

	/** 暂停状态访问器（顶层控制面板与子 iframe 操控会话共享） */
	const pausedAccessor = {
		get value() {
			return state.paused;
		},
		set value(v) {
			state.paused = v;
		}
	};

	/**
	 * 子 iframe 操控会话：封装子帧侧全部逻辑（顶层操控条渲染/指令监听/暂停提示/按钮状态同步）。
	 * 未开启 iframe_control 或不在子帧时为 undefined，生命周期中可选调用即可，
	 * 无需在各处重复判断 iframe_control && self !== top
	 */
	const iframeControl = createIframeControlSession({
		enabled: options.iframe_control,
		workerProvider: () => state.worker,
		paused: pausedAccessor
	});

	/** 显示答题控制按钮 */
	const createWorkControlPanel = () => {
		const { controlBtn, restartBtn, startBtn } = createWorkerControl({
			workerProvider: () => state.worker,
			paused: pausedAccessor,
			onStart: async () => {
				state.startBtnPressed = true;
				if (checkMessage instanceof MessageElement) {
					checkMessage.remove();
				}
				await closeAnswerWrapperEmptyWarning();
				start();
			},
			onRestart: async () => {
				state.worker?.emit('close');
				// 允许 start() 重入（start 内有 running 防重入守卫）
				state.running = false;
				await options.onRestart?.();
				start();
			}
		});

		startBtn.style.flex = '1';
		startBtn.style.padding = '4px';
		restartBtn.style.flex = '1';
		restartBtn.style.padding = '4px';
		controlBtn.style.flex = '1';
		controlBtn.style.padding = '4px';

		const container = h(
			'div',
			{ className: 'work-control-panel' },
			state.running ? [controlBtn, restartBtn] : [startBtn]
		);

		state.controlPanel = container;

		return { container, startBtn, restartBtn, controlBtn };
	};

	/** 渲染面板内容（render 事件与 start() 共用，保证两处内容一致） */
	const renderPanelBody = () => {
		const gotoSettingsBtn = $ui.button('👉 前往设置题库配置', {
			className: 'base-style-button',
			style: { flex: '1', padding: '4px' }
		});
		gotoSettingsBtn.onclick = () => {
			BackgroundProject.scripts.render.methods.pin(CommonProject.scripts.settings);
		};

		// 搜索结果区域复用：仅当被框架重建（detached）后才新建，
		// 避免 createWorkResultsPanel 每次调用都累积一组 config/store 监听器
		if (!state.resultPanel?.isConnected) {
			state.resultPanel = CommonProject.scripts.workResults.methods.createWorkResultsPanel();
		}

		options.mount_script?.panel?.body?.replaceChildren(
			h(
				'div',
				{ style: { marginTop: '12px' } },

				state.checkFailed
					? [h('hr'), h('div', { style: { display: 'flex' } }, [gotoSettingsBtn])]
					: [
							h('hr'),
							// 控制面板始终渲染：未开始时为"开始答题"按钮；
							// start() 后复用 state.controlPanel（暂停 | 重新答题），re-render 不会丢失
							state.controlPanel || createWorkControlPanel().container,
							state.resultPanel
					  ]
			)
		);
	};

	// 控制区域与搜索结果区域只嵌入当前（学校）脚本面板；
	// CommonProject 的"搜索结果"脚本面板保持其自身 onrender 的纯结果区，不显示控制按钮，
	// 也避免同一个 DOM 元素被两个面板互相"偷走"导致状态不同步
	if (options.mount_script) bindCommonWorkRender(options.mount_script, renderPanelBody);

	let checkMessage: MessageElement | Promise<void> | undefined;
	if (iframeControl) {
		// 子 iframe 操控模式：$message 经 cors 转发到顶层时无法执行交互回调（取消/倒计时结束），
		// 不能使用交互式预检；但自动答题必须触发，简化为直接校验题库配置 + 延迟自动开始
		if (workOptions.answererWrappers.length === 0) {
			state.checkFailed = true;
			answerWrapperEmptyWarning(0);
		} else {
			const delay = options.start_delay_seconds ?? 5;
			$message.info(`将在 ${delay} 秒后自动答题`);
			setTimeout(() => {
				// 与 workPreCheckMessage 的 onrun 语义一致：已通过其他方式开始时跳过
				if (state.startBtnPressed === false) {
					start();
				}
			}, delay * 1000);
		}
	} else {
		/**
		 * 检查题库是否配置，并询问是否开始答题
		 */
		checkMessage = workPreCheckMessage({
			onrun: () => state.startBtnPressed === false && start(),
			onclose: (_, closedMsg) => (checkMessage = closedMsg),
			onNoAnswererWrappers: () => {
				state.checkFailed = true;
			},
			...workOptions,
			start_delay_seconds: options.start_delay_seconds
		});
	}

	const start = async () => {
		// 防重入：运行中重复触发（如连点重新开始）直接忽略
		if (state.running) {
			return;
		}
		if (state.checkFailed) {
			return answerWrapperEmptyWarning(0);
		}
		// 重新获取题库配置（防止题库变化事件触发后无法获取到最新题库配置）
		workOptions = CommonProject.scripts.settings.methods.getWorkOptions();
		await options.beforeRunning?.();
		state.running = true;
		// 运行答题
		state.worker = options.workerProvider(workOptions);

		if (state.worker) {
			options.onWorkerCreated?.(state.worker);
		}

		const { controlBtn } = createWorkControlPanel();
		// 更新面板为运行态（与 render 事件共用同一渲染逻辑）
		renderPanelBody();

		// 子 iframe 操控会话：worker 创建后激活（渲染操控条到顶层 $elements.root）
		iframeControl?.activate();

		if (state.worker) {
			const emitState = CommonEvents.emitWorkerStateChange;
			emitState('start');
			state.worker.on('stop', () => emitState('stop'));
			// 恢复答题视为重新开始工作（isWorkerWorking=true，气泡重新显示）
			state.worker.on('continuate', () => emitState('start'));
			state.worker.once('close', () => {
				emitState('close');
				iframeControl?.dispose();
			});
			state.worker.once('done', () => {
				state.running = false;
				state.controlPanel = null;
				state.paused = false;
				controlBtn.disabled = true;
				emitState('done');
				iframeControl?.finish();
			});
		}
	};
}

/**
 * 动态答题器提示（一题一题动态作答的作业/考试）：
 * 常驻提示用户在答题过程中不要手动切换题目，防止答题与搜索结果错乱；
 * worker 完成（done）或被关闭（close）时自动移除。
 */
export function dynamicWorkTips(worker: CommonEventEmitter<WorkerEvents>) {
	const msg = $message.warn({
		content: '⚠️ 正在逐题自动答题，过程中请勿手动切换题目，防止答题与搜索结果错乱。',
		duration: 0
	});
	worker.once('done', () => msg?.remove());
	worker.once('close', () => msg?.remove());
}

/**
 * 答题控制
 */
export function createWorkerControl(options: {
	workerProvider: () => CommonEventEmitter<WorkerEvents> | undefined;
	onStart: () => void;
	onRestart: () => void;
	/** 暂停状态（外部托管）：面板重建后按钮状态与 worker 实际状态保持一致；不传则为内部状态 */
	paused?: { value: boolean };
}) {
	let stopMessage: MessageElement | undefined;
	const paused = options.paused ?? { value: false };
	const startBtn = $ui.button('▶️开始答题');
	const restartBtn = $ui.button('🔃重新答题');
	const controlBtn = $ui.button(paused.value ? '▶️继续' : '⏸暂停');

	startBtn.onclick = () => {
		startBtn.remove();
		options.onStart();
	};
	restartBtn.onclick = () => {
		// 重新答题时，清除暂停提示并重置暂停状态（新 worker 从非暂停开始）
		stopMessage?.remove();
		paused.value = false;
		options.onRestart();
	};
	controlBtn.onclick = () => {
		paused.value = !paused.value;
		const worker = options.workerProvider();
		worker?.emit?.(paused.value ? 'stop' : 'continuate');
		controlBtn.value = paused.value ? '▶️继续' : '⏸️暂停';
		if (paused.value) {
			stopMessage = $message.warn({ duration: 0, content: '暂停中...' });
		} else {
			stopMessage?.remove();
		}
	};

	return { startBtn, restartBtn, controlBtn };
}

/**
 * MathJax 特殊符号归一化表（NFKC 不覆盖的数学符号 → ASCII/去除）。
 * 见 .codebuddy/plans/zhs-mathjax-formula-plan.md 附录实测。
 */
const MATH_SYMBOL_MAP: Record<string, string> = {
	'′': "'",
	'″': "''",
	'⁡': '',
	'−': '-',
	'⋅': '*',
	'×': '*',
	'÷': '/'
};
const MATH_SYMBOL_RE = new RegExp(`[${Object.keys(MATH_SYMBOL_MAP).join('')}]`, 'g');

/**
 * 将 MathJax v3 SVG 公式（mjx-container）线性化为纯文本。
 *
 * 原理：SVG 输出保留了 MathML 结构镜像（`g[data-mml-node]`），
 * 每个字形为 `path[data-c="Unicode码位hex"]`（部分配置下为 `use[data-c]`）。
 * 产出形如 `H^{'}(x)=f(k(x))-f(h(x))`、`∫_{a}^{x}f(t)dt`，供题库文本模糊匹配。
 * 未知节点退化为子节点顺序拼接（fail-open）。
 */
export function extractMathJaxText(container: Element): string {
	const math = container.querySelector('g[data-mml-node="math"]');
	return math ? mmlNodeText(math) : '';
}

function mmlNodeText(node: Element): string {
	const type = node.getAttribute('data-mml-node');
	const kids = Array.from(node.children).filter((c) => c.hasAttribute('data-mml-node'));
	const at = (i: number) => (kids[i] ? mmlNodeText(kids[i]) : '');

	switch (type) {
		case 'mi':
		case 'mo':
		case 'mn':
		case 'mtext': {
			const chars: string[] = [];
			node.querySelectorAll('path[data-c],use[data-c]').forEach((p) => {
				chars.push(String.fromCodePoint(parseInt(p.getAttribute('data-c') || '0', 16)));
			});
			return chars
				.join('')
				.normalize('NFKC')
				.replace(MATH_SYMBOL_RE, (c) => MATH_SYMBOL_MAP[c] ?? c);
		}
		case 'msup':
			return `${at(0)}^{${at(1)}}`;
		case 'msub':
			return `${at(0)}_{${at(1)}}`;
		case 'msubsup':
			return `${at(0)}_{${at(1)}}^{${at(2)}}`;
		case 'mfrac':
			return `(${at(0)})/(${at(1)})`;
		case 'msqrt':
			return `√(${kids.map(mmlNodeText).join('')})`;
		case 'mroot':
			return `√[${at(1)}](${at(0)})`;
		case 'munder':
			return `${at(0)}_{${at(1)}}`;
		case 'mover':
			return `${at(0)}^{${at(1)}}`;
		case 'munderover':
			return `${at(0)}_{${at(1)}}^{${at(2)}}`;
		case 'mspace':
			return ' ';
		default:
			// math / mrow / mstyle / 未知节点：顺序拼接
			return kids.map(mmlNodeText).join('');
	}
}

/** detached 元素无法 getComputedStyle 时的块级标签兜底（对齐 innerText 的块级换行） */
const BLOCK_TAGS = new Set([
	'ADDRESS',
	'ARTICLE',
	'ASIDE',
	'BLOCKQUOTE',
	'DD',
	'DIV',
	'DL',
	'DT',
	'FIELDSET',
	'FIGCAPTION',
	'FIGURE',
	'FOOTER',
	'FORM',
	'H1',
	'H2',
	'H3',
	'H4',
	'H5',
	'H6',
	'HEADER',
	'HR',
	'LI',
	'MAIN',
	'NAV',
	'OL',
	'P',
	'PRE',
	'SECTION',
	'TABLE',
	'TBODY',
	'TD',
	'TFOOT',
	'TH',
	'THEAD',
	'TR',
	'UL'
]);

/** 获取元素 display；detached 元素或异常时返回空字符串 */
function getElementDisplay(el: HTMLElement): string {
	try {
		const view = el.ownerDocument?.defaultView;
		if (view && el.isConnected) return view.getComputedStyle(el).display;
	} catch {
		// 忽略
	}
	return '';
}

/**
 * 文本节点规范化：把源码缩进、Tab、换行折叠为单个空格。
 * 语义换行（`<br>` / 块级边界）由遍历器单独写入 `\n`，不在此函数处理。
 */
function normalizeTextNode(text: string): string {
	return text.replace(/\s+/g, ' ');
}

/**
 * 块级元素判断：已挂载元素优先使用 computedStyle，detached 元素回退到标签表。
 * inline / inline-block / contents 不产生块级换行。
 */
function isBlockElement(el: HTMLElement, display: string): boolean {
	if (display) return display !== 'contents' && !display.startsWith('inline');
	return BLOCK_TAGS.has(el.tagName);
}

/**
 * 提取结果收尾格式化：
 * - 水平空白折叠为单空格
 * - 去掉语义换行两侧空白，合并连续换行
 * - 去除首尾空白
 *
 * 源码换行已在 {@link normalizeTextNode} 中转为空格，这里只处理遍历器写入的语义换行。
 */
export function formatExtractedText(raw: string): string {
	return raw
		.replace(/[^\S\n]+/g, ' ')
		.replace(/ *\n */g, '\n')
		.replace(/\n{2,}/g, '\n')
		.trim();
}

/**
 * 结构化 DOM 遍历：提取文本与图片 URL。
 *
 * 替代旧的 `optimizationElementWithImage(...).innerText` 链路：
 * - 不改造 DOM、不读 innerText。
 * - `text` 产出原始 URL 文本（URL 两侧加空格分隔，避免相邻 URL 拼接）。
 * - `images` 额外返回按文档顺序的 URL 数组，供 createImageSuggestion 跳过正则。
 * - 支持 img.src/currentSrc、常见懒加载属性、srcset、data-background 与内联背景图。
 * - 跳过 `display:none` 的元素（模拟 innerText 对非渲染节点的跳过）。
 * - 对 detached 元素（如 zhs 由 JSON HTML 构建的 div）同样适用。
 * - MathJax 公式（mjx-container）线性化为纯文本（见 {@link extractMathJaxText}）。
 */
export interface ExtractTextOptions {
	/** 仅收集满足条件的 img（如 zhs 选项需排除按钮图片） */
	imgFilter?: (img: HTMLImageElement) => boolean;
}

export function extractTextWithImages(
	root: HTMLElement,
	opts?: ExtractTextOptions
): { text: string; images: string[] } {
	const parts: string[] = [];
	const images: string[] = [];
	const resolveImageUrl = (value: string) => {
		const url = value.trim();
		if (!url) return '';
		try {
			return new URL(url, root.ownerDocument?.baseURI).href;
		} catch {
			return url;
		}
	};
	const appendImage = (value: string) => {
		const url = resolveImageUrl(value);
		if (url) {
			parts.push(` ${url} `);
			images.push(url);
		}
	};
	const walk = (node: Node) => {
		if (node.nodeType === Node.TEXT_NODE) {
			parts.push(normalizeTextNode(node.textContent || ''));
			return;
		}
		if (node.nodeType !== Node.ELEMENT_NODE) return;
		const el = node as HTMLElement;
		if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'NOSCRIPT') return;
		if (el.tagName === 'IMG') {
			const img = el as HTMLImageElement;
			if (opts?.imgFilter && !opts.imgFilter(img)) return;
			const srcset = img.getAttribute('srcset')?.split(',')[0].trim().split(/\s+/)[0];
			const url =
				img.currentSrc ||
				img.getAttribute('data-src') ||
				img.getAttribute('data-original') ||
				img.getAttribute('data-lazy-src') ||
				srcset ||
				img.src ||
				'';
			appendImage(url);
			return;
		}
		// MathJax v3 SVG 公式（zhs 等平台公式题的新渲染方式）：线性化为纯文本，不再递归内部 SVG
		if (el.tagName === 'MJX-CONTAINER') {
			const formula = extractMathJaxText(el);
			if (formula) parts.push(` ${formula} `);
			return;
		}
		if (el.tagName === 'BR') {
			parts.push('\n');
			return;
		}

		const backgroundValues = [el.getAttribute('data-background') || '', el.style?.backgroundImage || ''];
		const elementBackgrounds = new Set<string>();
		for (const value of backgroundValues) {
			const matches = Array.from(value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi));
			const urls = matches.length ? matches.map((match) => match[2]) : value && value !== 'none' ? [value] : [];
			for (const url of urls) {
				const resolved = resolveImageUrl(url);
				if (resolved && !elementBackgrounds.has(resolved)) {
					elementBackgrounds.add(resolved);
					appendImage(resolved);
				}
			}
		}

		const display = getElementDisplay(el);
		if (display === 'none') return;

		const block = isBlockElement(el, display);
		if (block) parts.push('\n');
		for (const child of Array.from(el.childNodes)) walk(child);
		if (block) parts.push('\n');
	};
	walk(root);
	return { text: formatExtractedText(parts.join('')), images };
}

/**
 * 搜题阶段生成的缓存身份。
 * 写结果时直接复用，避免平台专用搜题转换与通用 DOM 提取产生不同的题干或选项。
 */
const questionCacheKeys = new WeakMap<WorkContext<any>, { title: string; options: string[]; cacheable: boolean }>();

/** 图片没有任何可用 URL 时，文本可能退化完全相同，不能安全复用或写入缓存。 */
function isQuestionCacheable(elements: any, ctx: WorkContext<any>) {
	const roots = [...(elements.titles ?? []), ...(ctx.elements.options ?? [])].filter(Boolean) as HTMLElement[];
	return roots.every((root) => {
		const images = [
			...(root.tagName === 'IMG' ? [root as HTMLImageElement] : []),
			...Array.from(root.querySelectorAll('img'))
		];
		return images.every(
			(img) =>
				!!(
					img.currentSrc ||
					img.getAttribute('src')?.trim() ||
					img.getAttribute('data-src')?.trim() ||
					img.getAttribute('data-original')?.trim() ||
					img.getAttribute('data-lazy-src')?.trim() ||
					img.getAttribute('srcset')?.trim() ||
					((img.getAttribute('data-latex') || img.getAttribute('data-slatex'))?.trim() ?? false)
				)
		);
	});
}

/**
 * 将 {@link WorkResult} 转换成 {@link SimplifyWorkResult}
 *
 * 仅支持单个结果转换；多个结果请使用 `[].map((r) => simplifyWorkResult(r, ...))`
 *
 * @param titleTransform 标题处理方法：在答题时使用相同的处理方法，可以使答题结果显示的题目与搜题的题目保持一致
 * @param index 题目序号（作为 titleTransform 的第二个参数），默认 0
 */
export function simplifyWorkResult(
	wr: WorkResult<any>,
	titleTransform?: (title: (HTMLElement | null)[], index: number) => string,
	index = 0
): SimplifyWorkResult {
	const question =
		titleTransform?.(wr.ctx?.elements.titles || [], index) ||
		wr.ctx?.elements.titles
			?.map((e) => e?.innerText.trim())
			.filter(Boolean)
			.join('<br>') ||
		'';
	const cacheKey = wr.ctx ? questionCacheKeys.get(wr.ctx) : undefined;
	return {
		requested: wr.requested,
		searching: wr.searching,
		resolved: wr.resolved,
		error: wr.error,
		type: wr.ctx?.type,
		question: cacheKey?.title ?? question,
		options: cacheKey
			? [...cacheKey.options]
			: wr.ctx?.type === 'completion'
			? []
			: wr.ctx?.elements.options
					?.filter(Boolean)
					.map((o) => extractTextWithImages(o!).text.replace(/\s+/g, ' ').trim()) || [],
		finish: wr.result?.finish,
		questionCacheable: cacheKey?.cacheable,
		searchInfos:
			wr.ctx?.searchInfos.map((sr) => ({
				error: sr.error,
				name: sr.name,
				homepage: sr.homepage,
				icon: sr.icon,
				results: sr.results.map((ans) => [ans.question, ans.answer, ans.extra_data || {}]),
				extra: sr.extra,
				url: sr.url
			})) || []
	};
}

/**
 * 动态答题器结果 upsert：检测到题目即在结果面板占位（等待搜索中），
 * 随后每次状态推进（等待答题中→已答题/失败）原地更新。
 * 供动态流程（一题一题加载）的 onQuestionDetected 与 onResultsUpdate 共同调用，
 * 解决全部流程结束后才显示结果、用户对过程无感知的问题。
 */
export function updateDynamicResult(
	current: WorkResult<any>,
	titleTransform?: (title: (HTMLElement | null)[], index: number) => string
) {
	return CommonProject.scripts.workResults.methods.append(simplifyWorkResult(current, titleTransform));
}

/**
 * 从题目中移除指定的冗余词
 */
export function removeRedundantWords(str: string, words: string[]) {
	for (const word of words.map((w) => w.trim())) {
		str = str.replace(word, '');
	}
	return str;
}

let answererWrapperUnsetMessage: MessageElement | undefined;

export const answerWrapperEmptyWarning = cors.defineTopFunction((duration: number) => {
	const setting = h('button', { className: 'base-style-button-secondary' }, '通用-全局设置');
	setting.onclick = () => {
		BackgroundProject.scripts.render.methods.normal();
		BackgroundProject.scripts.render.methods.pin(CommonProject.scripts.settings);
		setTimeout(() => {
			$elements.root?.querySelector<HTMLElement>('[value="点击配置"]')?.click();
		}, 500);
	};

	answererWrapperUnsetMessage?.remove();
	answererWrapperUnsetMessage = $message.warn({
		content: h('span', {}, ['你还没设置题库，无法自动答题，请切换到 ', setting, ' 页面进行配置。']),
		duration: duration
	});
});

export const closeAnswerWrapperEmptyWarning = cors.defineTopFunction(() => {
	console.log(answererWrapperUnsetMessage);
	answererWrapperUnsetMessage?.remove();
	answererWrapperUnsetMessage = undefined;
});

type CommonAnswererTransformResult = { text: string; images?: string[]; cacheOptions?: string[] };

/**
 * 创建通用的 answerer 回调，封装搜题缓存、延迟、env 构建、AI 图片建议等公共逻辑
 * @param options.titleTransform 标题转换函数，接收 (elements, ctx)，返回字符串标题
 * @param options.optionsTransform 选项转换函数（可选），接收 (elements, ctx)，返回选项文本字符串；
 *   默认取 ctx.elements.options 的 innerText 拼接。对象返回值可用 cacheOptions 保留结构化选项边界。
 * @param options.answererWrappers 题库配置
 * @param options.period 搜题间隔（秒），默认 3
 */
export function createCommonAnswerer(options: {
	titleTransform: (elements: any, ctx: WorkContext<any>) => string | CommonAnswererTransformResult;
	optionsTransform?: (elements: any, ctx: WorkContext<any>) => string | CommonAnswererTransformResult;
	answererWrappers: AnswererWrapper[];
	period?: number;
}) {
	const normalize = (v: string | CommonAnswererTransformResult | undefined): CommonAnswererTransformResult => {
		if (v == null) return { text: '' };
		return typeof v === 'string' ? { text: v } : v;
	};
	/** 题目文本中的图片 URL 快速检测（仅用于降级提示，非精确提取；无 /g 标志，test 调用安全） */
	const QUESTION_IMAGE_REGEX = /https?:\/\/[^\s]+?\.(?:png|jpe?g|gif|bmp|webp|svg)/i;
	/** 降级提示仅每次会话提示一次，避免逐题刷屏 */
	let imageOptimizeOffWarned = false;
	let imageConvertFailWarned = false;

	return async (elements: any, ctx: WorkContext<any>): Promise<SearchInformation[]> => {
		const titleResult = normalize(options.titleTransform(elements, ctx));
		const title = titleResult.text;
		if (!title) {
			throw new Error('题目为空，请查看题目是否为空，或者忽略此题');
		}
		const titleImages = titleResult.images;
		const defaultOptionTexts = options.optionsTransform
			? []
			: (ctx.elements.options ?? []).filter(Boolean).map((o: HTMLElement | null) => o!.innerText);
		const optResult = options.optionsTransform
			? normalize(options.optionsTransform(elements, ctx))
			: { text: defaultOptionTexts.join('\n'), cacheOptions: defaultOptionTexts };
		const cacheOptions = optResult.cacheOptions ?? (optResult.text ? optResult.text.split('\n') : []);
		const cacheable = isQuestionCacheable(elements, ctx);
		questionCacheKeys.set(ctx, { title, options: [...cacheOptions], cacheable });

		const searchAnswerer = async () => {
			await $.sleep((options.period ?? 3) * 1000);
			const questionHasImages =
				(titleImages?.length ?? 0) + (optResult.images?.length ?? 0) > 0 ||
				QUESTION_IMAGE_REGEX.test(title) ||
				QUESTION_IMAGE_REGEX.test(optResult.text);
			// 题目含图片但未开启图片题优化：此前为静默降级（原始 URL 发出后大概率搜不到），显式提示用户开启
			if (questionHasImages && !CommonProject.scripts.settings.cfg.imageOptimize && !imageOptimizeOffWarned) {
				imageOptimizeOffWarned = true;
				$message.warn({
					content: '检测到题目包含图片，但未开启「图片题优化」（通用-全局设置-高级设置中开启），图片题将无法搜题。',
					duration: 10
				});
			}
			const { env, imageUrls } = await buildAnswererEnv({
				type: ctx.type,
				title,
				options: optResult.text,
				titleImages,
				optionsImages: optResult.images,
				enableImageOptimize: CommonProject.scripts.settings.cfg.imageOptimize
			});
			// 已开启优化但全部图片转换失败（CORS/防盗链极端情况）：此前静默回退普通题，显式提示
			if (
				questionHasImages &&
				CommonProject.scripts.settings.cfg.imageOptimize &&
				imageUrls.length === 0 &&
				!imageConvertFailWarned
			) {
				imageConvertFailWarned = true;
				$message.warn({
					content: '题目图片下载或转换失败（可能跨域受限），本题将按普通题目搜索，图片题可能无法匹配。',
					duration: 10
				});
			}
			const searchInfos = await defaultAnswerWrapperHandler(options.answererWrappers, env);
			// 将 AI 答案中的 [图片N] 占位符还原为对应图片 URL，使选项匹配可以命中图片选项。
			// imageUrls 与实际上传的 env.images 严格同序（createImageSuggestion 单一数据源，含转换失败过滤）。
			// 覆盖服务端未还原的场景：标题图占位符 / 选项行数不对齐 / 第三方题库。
			if (imageUrls.length) {
				for (const info of searchInfos) {
					for (const res of info.results) {
						if (res.answer && res.answer.includes('[图片')) {
							res.answer = res.answer.replace(/\[图片(\d+)\]/g, (m, n) => imageUrls[Number(n) - 1] ?? m);
						}
					}
				}
			}
			return searchInfos;
		};
		if (!cacheable) {
			return await searchAnswerer();
		}
		return await BackgroundProject.scripts.data.methods.searchAnswerInCaches(title, cacheOptions, searchAnswerer);
	};
}

/** 创建答题预处理信息 */
function workPreCheckMessage(
	options: CommonWorkOptions & {
		start_delay_seconds?: number;
		onrun: (opts: CommonWorkOptions) => void;
		/**
		 * 当没有题库配置时的回调
		 */
		onNoAnswererWrappers?: (opts: CommonWorkOptions) => void;
		/**
		 * 手动关闭时的回调
		 */
		onclose?: (opts: CommonWorkOptions, closedMessage: MessageElement) => void;
	}
) {
	const { onrun, onNoAnswererWrappers, onclose, ...opts } = options;

	if (opts.answererWrappers.length === 0) {
		onNoAnswererWrappers?.(opts);
		return answerWrapperEmptyWarning(0);
	} else {
		options.start_delay_seconds = options.start_delay_seconds ?? 5;
		return $message.info({
			duration: options.start_delay_seconds,
			content: h('span', [
				`将在 ${options.start_delay_seconds} 秒后自动答题，`,
				$ui.preventText({
					name: '点击取消',
					delay: options.start_delay_seconds,
					ondefault: (span) => {
						onrun(opts);
					},
					onprevent(span) {
						const closedMessage = $message.warn({
							content: '已关闭此次的自动答题，请手动开启或者忽略此警告。',
							duration: 0
						});
						if (closedMessage) {
							onclose?.(opts, closedMessage);
						}
					}
				})
			])
		});
	}
}
