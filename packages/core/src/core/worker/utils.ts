import { QuestionTypes, WorkContext } from './interface';

/** 默认题目类型解析器 */
export function defaultWorkTypeResolver(ctx: WorkContext<any>): QuestionTypes | undefined {
	function count(selector: string) {
		let c = 0;
		for (const option of ctx.elements.options || []) {
			if (option?.querySelector(selector) !== null) {
				c++;
			}
		}
		return c;
	}
	return count('[type="radio"]') === 2
		? 'judgement'
		: count('[type="radio"]') > 2
		? 'single'
		: count('[type="checkbox"]') > 2
		? 'multiple'
		: count('textarea') >= 1
		? 'completion'
		: undefined;
}

/** 判断答案是否为A-Z的文本, 并且字符序号依次递增, 并且 每个字符是否都只出现了一次 */
export function isPlainAnswer(answer: string) {
	answer = answer.trim();
	if (answer.length > 8 || !/[A-Z]/.test(answer)) {
		return false;
	}
	const counter: any = {};
	let min = 0;
	for (let i = 0; i < answer.length; i++) {
		if (answer.charCodeAt(i) < min) {
			return false;
		}
		min = answer.charCodeAt(i);
		counter[min] = (counter[min] || 0) + 1;
	}
	// 判断每个字符是否都只出现了一次
	for (const key in counter) {
		if (counter[key] !== 1) {
			return false;
		}
	}

	return true;
}

/**
 * 获取 ABCD 字符对应的选项序号索引（0-based），例如 A->0 B->1
 *
 * 统一收敛单选/多选纯字母答案兜底中的字母→索引转换逻辑，
 * 替代散落各处的 `charCodeAt(0) - 65` 手写表达式，并对非法字符做显式校验。
 *
 * @param char 单个选项字母
 * @returns 0-based 序号索引；非 A-Z 字符或空串返回 -1
 */
export function getOrderByChar(char: string): number {
	const code = char.length > 0 ? char.charCodeAt(0) : -1;
	return code >= 65 && code <= 90 ? code - 65 : -1;
}

/**
 * 判断是否为纯ABCD多选答案，但是中间存在分隔符
 *
 * 清洗后统一转大写再校验/返回：题库可能返回小写（"abcd"、"d"）或
 * 混合大小写（"Abcd"）的字母答案，isPlainAnswer 的 /[A-Z]/ 校验与
 * 递增唯一性判定只认大写，不规范化会导致纯小写答案兜底不触发（漏答）、
 * 混合大小写部分字母被 getOrderByChar 跳过（部分漏选）。
 *
 * @param answer  答案
 * @returns 去除分隔符并转大写后的纯字母串；校验失败返回 undefined
 */
export function resolvePlainAnswer(answer: string) {
	const resolve = answer
		.trim()
		.replace(/[,，.。．、 #]/g, '')
		.trim()
		.toUpperCase();
	if (isPlainAnswer(resolve)) {
		return resolve;
	}
}

/**
 * 检测答案是否为一段程序代码
 *
 * 程序题的题库答案是一段代码，其中的 `;` `|` `；` 是代码语法（语句终止符、按位或运算符），
 * 而非答案分隔符。本函数通过代码关键字、运算符、语句终止符等特征综合判定，
 * 命中则在 {@link splitAnswer} 中取消 `;` `|` `；` 作为分隔符，避免代码被错误拆分。
 *
 * 仅当答案中存在 `;` `|` `；` 时才需要判定（否则无需取消任何分隔符），以此降低误判。
 *
 * @param answer 答案文本
 */
export function isProgramAnswer(answer: string): boolean {
	const code = (answer ?? '').trim();
	if (!code) return false;
	// 不含 ; | ； 时无需取消分隔符，直接返回
	if (!/[;|；]/.test(code)) return false;

	let score = 0;

	// 强特征：单独命中即可判定为程序
	const strong: RegExp[] = [
		/#include\s*[<"]/,
		/#define\s+\w/,
		/#!\//,
		/\b(?:int|void|float|double|char|long|short)\s+main\s*\(/,
		/\bfunction\s+\w+\s*\(/,
		/\bdef\s+\w+\s*\(/,
		/\bpublic\s+(?:class|static|void|int|float|double|String|final)\b/,
		/\bprivate\s+(?:class|static|void|int|float|double|String|final)\b/,
		/\bprotected\s+(?:class|static|void|int|float|double|String|final)\b/,
		/\bprintf\s*\(/,
		/\bscanf\s*\(/,
		/\bcout\s*<</,
		/\bcin\s*>>/,
		/System\.out\./,
		/console\.log\s*\(/,
		/\bpackage\s+[\w.]+\s*;/,
		/\bimport\s+[\w.*]+\s*;/,
		/\bclass\s+\w+\s*\{/,
		/\bstruct\s+\w+\s*\{/
	];
	for (const re of strong) if (re.test(code)) score += 2;

	// 中等特征
	const medium: RegExp[] = [
		/=>/,
		/->/,
		/::/,
		/\+\+/,
		/--/,
		/[+\-*/%]=/,
		/\bnew\s+\w+\s*\(/,
		/\bfor\s*\(/,
		/\bwhile\s*\(/,
		/\bif\s*\(/,
		/\bswitch\s*\(/,
		/\btypedef\s+/,
		/\b(?:int|float|double|char|void|bool|boolean|long|short|String|auto|const|let|var)\s+\w+/,
		/\bsizeof\s*\(/,
		/\bmalloc\s*\(/,
		/\bfree\s*\(/,
		/\bcout\b/,
		/\bcin\b/
	];
	for (const re of medium) if (re.test(code)) score += 1;

	// 结构特征：花括号块
	if (/\{/.test(code) && /\}/.test(code)) score += 1;
	// 语句终止符 ; 至少 1 个
	if (/;/.test(code)) score += 1;

	return score >= 2;
}

/** 分割答案 */
export function splitAnswer(answer: string, separators = ['===', '#', '---', '###', '|', ';', '；']) {
	answer = answer.trim();
	if (answer.length === 0) {
		return [];
	}
	separators = separators.length === 0 ? ['===', '#', '---', '###', '|', ';', '；'] : separators;
	separators = separators.filter((el) => el.trim().length > 0);

	// 程序题答案：; | ； 是代码语法而非答案分隔符，检测到程序时取消这些分隔符
	if (isProgramAnswer(answer)) {
		separators = separators.filter((el) => el !== ';' && el !== '|' && el !== '；');
	}

	try {
		// 如果是 json 格式的多选答案
		const json = JSON.parse(answer);
		if (Array.isArray(json)) {
			return json
				.map(String)
				.map((el) => el.trim())
				.filter((el) => el.length > 0);
		}
	} catch {
		for (const sep of separators) {
			if (answer.split(sep).length > 1) {
				return answer
					.split(sep)
					.map((el) => el.trim())
					.filter((el) => el.length > 0);
			}
		}
	}

	return [answer];
}

/**
 * 空格分隔兜底分割
 *
 * 仅用于处理"题库返回答案使用空格分隔多个答案"的异常格式（如 `答案1 答案2 答案3`）。
 * 为防止误分割正常答案（如英文句子、短语），仅在以下条件全部满足时才进行分割：
 *
 * 1. 分割结果数量在 2 ~ 10 之间；
 * 2. 所有分段语言一致：全部包含中文，或全部为纯英文/数字内容，不允许分段中英混杂、
 *    也不允许部分分段为中文而另一部分为英文；
 * 3. 各分段字数差别不大：最长分段长度不超过最短分段的 maxLengthRatio 倍。
 *
 * @param answer          答案文本
 * @param maxLengthRatio  分段长度允许的最大倍数差，默认 3
 * @returns 满足条件时返回分割结果，否则返回 undefined（表示不适用空格兜底）
 */
export function splitAnswerBySpaceSafely(answer: string, maxLengthRatio = 3): string[] | undefined {
	const parts = answer
		.trim()
		.split(/\s+/)
		.filter((p) => p.length > 0);
	if (parts.length < 2 || parts.length > 10) {
		return undefined;
	}

	// 语言一致性校验
	let chineseCount = 0;
	for (const part of parts) {
		const hasChinese = /[一-龥]/.test(part);
		const hasEnglish = /[a-zA-Z]/.test(part);
		// 单个分段中英混杂，大概率是一个短语/句子而非独立答案
		if (hasChinese && hasEnglish) {
			return undefined;
		}
		if (hasChinese) {
			chineseCount++;
		}
	}
	// 部分分段为中文、部分为英文/符号，语言不一致
	if (chineseCount !== 0 && chineseCount !== parts.length) {
		return undefined;
	}

	// 字数差别校验：最长分段不超过最短分段的 maxLengthRatio 倍
	let min = Infinity;
	let max = 0;
	for (const part of parts) {
		min = Math.min(min, part.length);
		max = Math.max(max, part.length);
	}
	if (max > min * maxLengthRatio) {
		return undefined;
	}

	return parts;
}

/**
 * 编号列表答案拆分：将 `1. xxx 2. yyy 3. zzz` 这类答案拆成多个填空答案。
 *
 * 同时兼容极端格式：
 * - 编号后无句点、仅空格分隔，例如 `1 vitamins 2 calories ...`
 * - 顿号编号且下一项直接紧跟上一项内容，例如 `1、全面领导制度2、人民代表大会制度`
 *
 * 适用条件（避免误拆正常句子）：
 * - 至少两个编号项；
 * - 编号从 0 或 1 开始且严格递增；
 * - 每项内容非空。
 *
 * 支持中英文常见前缀与全角句点，例如：
 * `AI. 1. check 2. A couple of 3. definitely`
 * `答案：1．第一空 2．第二空`
 * `1 vitamins 2 calories 3 cardio`
 * `1、第一空2、第二空`
 *
 * @returns 拆分后的答案数组；不满足条件时返回 undefined
 */
export function splitAnswerByNumberedList(answer: string): string[] | undefined {
	const text = answer.trim();
	if (!text) return undefined;

	interface Marker {
		num: number;
		numberStart: number;
		contentStart: number;
	}
	const markers: Marker[] = [];

	// 句点/空格形式：`1. xxx`、`1 xxx`，前缀必须是段首、空白或常见分隔符；
	// 句点存在时其后必须是空白或中文字符（`1. 第一空`、`1．第一空` 均可），
	// 排除 `1.2`（小数）与 `1.a`（字母子项）这类非列表编号
	const dotOrSpaceRe = /(^|[\s：:，,;；(（])(\d+)(?:[.．](?:\s+|(?=[一-鿿＀-￯]))|\s+)/g;
	// 顿号形式：`1、xxx`，顿号本身是强分隔符，前缀允许任意字符（`制度2、` 可命中），
	// 但不能紧跟数字或句点（排除 `12、` 拆出 `2、`、`1.2、` 这类干扰）
	const dunhaoRe = /(^|[^\d.])(\d+)、\s*/g;

	for (const re of [dotOrSpaceRe, dunhaoRe]) {
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) {
			markers.push({
				num: Number(match[2]),
				numberStart: match.index + match[1].length,
				contentStart: match.index + match[0].length
			});
		}
	}
	// 两种形式各自独立匹配，需按出现位置合并排序
	markers.sort((a, b) => a.numberStart - b.numberStart);
	if (markers.length < 2) return undefined;

	const first = markers[0].num;
	if (first !== 0 && first !== 1) return undefined;
	for (let i = 1; i < markers.length; i++) {
		if (markers[i].num !== first + i) return undefined;
	}

	const result: string[] = [];
	for (let i = 0; i < markers.length; i++) {
		const end = i + 1 < markers.length ? markers[i + 1].numberStart : text.length;
		const item = text.slice(markers[i].contentStart, end).trim();
		if (!item) return undefined;
		result.push(item);
	}
	return result;
}
