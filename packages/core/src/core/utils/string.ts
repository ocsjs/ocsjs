import { findBestMatch, Rating } from 'string-similarity';

/**
 * 删除特殊字符, 并且全部转小写，只保留英文，数字，中文
 * @param str
 * @returns
 */
export function clearString(str: string, ...exclude: string[]) {
	exclude.push(...['①②③④⑤⑥⑦⑧⑨']);
	return str
		.trim()
		.toLocaleLowerCase()
		.replace(RegExp(`[^\\u2E80-\\u9FFFA-Za-z0-9${exclude.join('')}]*`, 'g'), '');
}

/**
 * 纯符号内容回退形式：折叠空白、小写、全角转半角，**保留全部符号**。
 *
 * 当字符串不含任何英数中字符时（如 JSP 标签选项 `<%= %>`），归一化结果为空串
 * 会导致所有此类选项无法区分、永远无法匹配；调用方在归一化结果为空时
 * 应使用本形式（基于**原始串**，避免预剥离删除 `<` `!` 等判别符号后发生碰撞）。
 */
export function symbolFallback(str: string): string {
	return str
		.trim()
		.toLocaleLowerCase()
		.replace(/\s/g, '')
		.replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/**
 * 归一化字符串：去除标点、空格、全角转半角后再 clearString
 * 用于精确匹配前预处理，忽略空白和标点差异
 *
 * 纯符号内容（如 `<%= %>`）：预剥离会删除 `<` `!` 等判别符号，
 * 必须在**原始串**上用 {@link symbolFallback} 回退（保留全部符号），
 * 否则 `<%%>` 与 `<%!%>` 等选项会碰撞为同一 `%`，产生误选。
 */
export function normalizeString(str: string): string {
	return (
		clearString(
			str
				.replace(/[，。！？；：""''、（）【】《》\s]/g, '') // 去除中文标点和空白
				.replace(/[,.\-!?;:'"()[\]<>]/g, '') // 去除英文标点
				.replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) // 全角→半角
				.replace(/％/g, '%')
		) || symbolFallback(str)
	);
}

/**
 * 归一化精确匹配模式
 * 对答案和选项进行归一化处理后精确比对
 * 解决"多一个标点符号就匹配不上"的问题
 *
 * 方向说明（与 resolveMultiple 保持一致）：仅取"答案⊇选项"或相等，不取"选项⊇答案"，
 * 避免 "TCP" 误选 "TCP/IP协议"、"相对论" 误选 "爱因斯坦的相对论" 等语义不一致的选项。
 */
export function answerNormalizedMatch(answers: string[], options: string[]): string[] {
	const _answers = answers.map(removeRedundant).map(normalizeString);
	const _options = options.map(removeRedundant).map(normalizeString);

	return _answers.length !== 0
		? _options
				.map((opt, i) => {
					let level = 0;
					if (opt) {
						for (const ans of _answers) {
							if (ans === opt) {
								level = 2;
								break;
							} else if (ans.includes(opt)) {
								level = 1;
							}
						}
					}
					return { opt, original: options[i], level };
				})
				.filter(({ level }) => level > 0)
				.sort((a, b) => b.level - a.level)
				.map(({ original }) => original)
		: [];
}

/**
 * 答案相似度匹配 , 返回相似度对象列表 Array<{@link Rating}>
 *
 * 相似度计算算法 : https://www.npmjs.com/package/string-similarity
 *
 * @param answers 答案列表
 * @param options 选项列表
 *
 *
 * @example
 *
 * ```js
 *
 * answerSimilar( ['3'], ['1+2','3','4','错误的选项'] ) // [0, 1, 0, 0]
 *
 * answerSimilar( ['hello world','console.log("hello world")'], ['console.log("hello world")','hello world','1','错误的选项'] ) // [1, 1, 0, 0]
 *
 * ```
 *
 */
export function answerSimilar(answers: string[], options: string[]): Rating[] {
	// 归一化为空（纯符号内容如 `<%= %>`）时回退 symbolFallback（保留全部符号，基于原始串）
	const _answers = answers.map(removeRedundant).map((a) => clearString(a) || symbolFallback(a));
	const _options = options.map(removeRedundant).map((o) => clearString(o) || symbolFallback(o));

	const similar =
		_answers.length !== 0
			? _options.map((option) => {
					if (option.trim() === '') {
						return { rating: 0, target: '' };
					}
					return findBestMatch(option, _answers).bestMatch;
			  })
			: _options.map(() => ({ rating: 0, target: '' }));

	return similar;
}

/**
 * 保留正负号的 {@link clearString}（`-`、`−`、`+` 不参与剔除）。
 * 普通 clearString 会丢弃符号，公式/数值选项只差正负号时（-x 与 x、-2 与 2）将无法区分。
 */
export function clearStringKeepSign(str: string) {
	return clearString(str, '\\-', '\\+', '−');
}

/**
 * 保留符号的归一化：同 {@link normalizeString}，但保留正负号（各类横线统一为 `-`）。
 */
export function normalizeStringKeepSign(str: string): string {
	return clearStringKeepSign(
		str
			.replace(/[−–—]/g, '-') // 各类横线统一为 ASCII 负号
			.replace(/[，。！？；：""''、（）【】《》\s]/g, '')
			.replace(/[,.\-!?;:'"()[\]<>]/g, (m) => (m === '-' ? m : ''))
			.replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
			.replace(/％/g, '%')
	);
}

/**
 * 符号敏感并列消歧。
 *
 * 典型场景：公式选项仅差正负号（-x 与 x、-2 与 2），常规归一化（clearString 丢弃符号）
 * 后完全相同，匹配阶段产生并列命中，直接取第一个会选错符号。
 * 这里用保留正负号的归一化做严格匹配，仅在能收敛候选数量时返回筛选结果，
 * 否则返回空数组（调用方保持原兜底逻辑）。
 */
export function disambiguateBySign(answers: string[], options: string[]): string[] {
	if (options.length <= 1) return options;
	const _answers = answers.map((a) => normalizeStringKeepSign(removeRedundant(a)));
	const strict = options.filter((opt) => {
		const no = normalizeStringKeepSign(removeRedundant(opt));
		return _answers.some((na) => na === no);
	});
	return strict.length > 0 && strict.length < options.length ? strict : [];
}

/**
 * 标点敏感并列消歧。
 *
 * 典型场景：两个选项仅差标点（如 `AVG（入学成绩）平均分` 与 `AVG（入学成绩），平均分`），
 * 常规归一化（normalizeString 剥离全部标点）后完全相同，产生并列命中，
 * 直接取第一个会选到与答案标点不一致的选项。
 * 这里用保留全部标点的严格归一化（{@link symbolFallback}：仅折叠空白、小写、全角转半角）
 * 做精确比对，仅在能收敛候选数量时返回筛选结果，否则返回空数组（调用方保持原兜底逻辑）。
 */
export function disambiguateByPunctuation(answers: string[], options: string[]): string[] {
	if (options.length <= 1) return options;
	const _answers = answers.map((a) => symbolFallback(removeRedundant(a)));
	const strict = options.filter((opt) => {
		const no = symbolFallback(removeRedundant(opt));
		return _answers.some((na) => na === no);
	});
	return strict.length > 0 && strict.length < options.length ? strict : [];
}

/** 带领先度的相似度评分 */
export interface MatchRating extends Rating {
	/** 最高分选项与次高分选项的相似度差距（领先度），仅最高分选项有值，其余为 0 */
	gap: number;
}

/**
 * 带领先度消歧的相似度匹配
 * 返回每个选项的相似度 + 与次优选项的领先度
 * 用于解决"相似选项全选"的问题
 */
export function answerSimilarWithGap(answers: string[], options: string[]): MatchRating[] {
	// 同 answerSimilar：纯符号内容回退 symbolFallback
	const _answers = answers.map(removeRedundant).map((a) => clearString(a) || symbolFallback(a));
	const _options = options.map(removeRedundant).map((o) => clearString(o) || symbolFallback(o));

	if (_answers.length === 0) {
		return _options.map(() => ({ rating: 0, target: '', gap: 0 }));
	}

	const ratings = _options.map((option) => {
		if (option.trim() === '') {
			return { rating: 0, target: '' };
		}
		return findBestMatch(option, _answers).bestMatch;
	});

	// 计算领先度：最高分与次高分之间的差异
	const sortedRatings = [...ratings].sort((a, b) => b.rating - a.rating);
	const maxRating = sortedRatings[0]?.rating ?? 0;
	let secondRating = 0;
	// 找到与最高分不同的次高分（可能多个选项同分，需要找到真正不同的那个）
	for (let i = 1; i < sortedRatings.length; i++) {
		if (sortedRatings[i].rating < maxRating) {
			secondRating = sortedRatings[i].rating;
			break;
		}
	}

	return ratings.map((r) => ({
		...r,
		gap: r.rating === maxRating ? maxRating - secondRating : 0
	}));
}

/**
 * 	精准匹配模式，返回符合的选项字符串列表
 * @param answers	答案列表
 * @param options	选项列表
 */
export function answerExactMatch(answers: string[], options: string[]): string[] {
	const _answers = answers.map(removeRedundant);
	const _options = options.map(removeRedundant);

	const result =
		_answers.length !== 0
			? _options.filter((option) => {
					return _answers.find((answer) => answer.trim() === option.trim());
			  })
			: [];

	return result;
}

/**
 * 轻量 LaTeX 线性化：把题库答案/题目选项中的 LaTeX 公式转为纯文本，
 * 与 extractMathJaxText（MathJax SVG 线性化，见 scripts 侧 work.ts）的产出风格对齐，
 * 使 `\frac{6}{7}` 与 `(6)/(7)` 经 clearString 归一化后完全一致。
 *
 * 只处理包含反斜杠命令的字符串，纯文本原样返回（零副作用）。
 */
export function linearizeLatex(str: string): string {
	if (!str.includes('\\')) {
		return str;
	}
	let s = str;
	// \frac{a}{b} → (a)/(b)（\dfrac/\tfrac 同；循环处理嵌套分数）
	let prev = '';
	while (prev !== s) {
		prev = s;
		s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
	}
	return (
		s
			.replace(/\\sqrt\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, '√[$1]($2)')
			.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
			.replace(/\\times|\\cdot/g, '*')
			.replace(/\\div/g, '/')
			.replace(/\\(left|right|displaystyle|limits)\b ?/g, '')
			// \, \; \! \  等间距命令
			.replace(/\\[,;!\s]/g, '')
			.replace(/\\(?:mathrm|mathbf|mathit|mathbb|mathcal|boldsymbol|text|operatorname)\s*\{([^{}]*)\}/g, '$1')
			// 其余命令去反斜杠：\sin→sin、\alpha→alpha、\infty→infty
			.replace(/\\([A-Za-z]+)/g, '$1')
			// 上/下标与分组花括号对归一化无意义，全部去除
			.replace(/[{}]/g, '')
	);
}

/**
 * 删除题目选项中开头的冗余字符串
 *
 * 两条规则依次执行：
 * 1. `A.` / `A、` / `A)` 等带分隔符的选项标签：字母 + 分隔符 + 内容
 * 2. `A选项` / `C男女平等` 等字母直接紧跟中文的标签：字母 + 中文内容
 *    （仅当字母后紧跟中文时剥离，故 "TCP协议"、"CPU" 等字母串不被误删）
 *
 * 前置 LaTeX 线性化：含公式的答案/选项先转纯文本再剥离标签，
 * 保证 `\frac{6}{7}` 与 `(6)/(7)` 归一化一致。
 */
export function removeRedundant(str: string) {
	return (
		linearizeLatex(str?.trim() || '')
			.replace(/^[A-Z]{1}[^A-Za-z0-9⺀-鿿]+([A-Za-z0-9⺀-鿿]+)/, '$1')
			// 标签后跟随纯符号内容（如 "A. <%= %>"、裸字母+换行 "A\n <%@ %>"）：
			// 规则1 的捕获组要求英数中字符而失败，标签残留会污染归一化
			// （四个选项归一化为 a/b/c/d 互相区分但与答案永远不匹配），此处补剥离。
			// 前瞻要求标签后必须是符号（非英数中），"A man"、"B 2" 等内容不受影响
			.replace(/^[A-Z]{1}[.、)）:：\s]+(?=[^A-Za-z0-9⺀-鿿])/, '')
			.replace(/^[A-Z]{1}([⺀-鿿][A-Za-z0-9⺀-鿿]*)/, '$1') || ''
	);
}
