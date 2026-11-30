import { splitAnswer, splitAnswerBySpaceSafely, resolvePlainAnswer, getOrderByChar } from '../utils';
import {
	removeRedundant,
	answerNormalizedMatch,
	answerSimilarWithGap,
	normalizeString,
	normalizeStringKeepSign,
	symbolFallback,
	disambiguateBySign,
	disambiguateByPunctuation
} from '../../utils/string';
import { findBestMatch } from 'string-similarity';
import { StringUtils } from '../../../utils/string';

/** 多选题单个题库结果的匹配数据 */
export interface MultipleMatchGroup {
	options: string[];
	answers: string[];
	ratings: number[];
	similarSum: number;
	similarCount: number;
}

/** 多选题匹配结果 */
export interface MultipleResolveResult {
	finish: boolean;
	options?: string[];
	plainOptions?: string[];
	groups?: MultipleMatchGroup[];
}

/**
 * 多选题匹配算法（自适应）
 *
 * 两阶段自动匹配，无需手动选择模式：
 * 1. 归一化匹配（单向 答案⊇选项）— 去除标点/空格差异后，仅当答案包含选项（或相等）才视为命中；
 *    不取"选项包含答案"方向，避免 "TCP" 误选 "TCP/IP协议" 等语义不一致的选项
 * 2. 相似匹配 + 领先度消歧 — 候选选项两两比较，文本相似时只保留匹配度更高的
 * 3. 空格分隔兜底 — 题库答案为 "答案1 答案2 答案3" 这类空格分隔格式且常规分割无法匹配任何选项时，
 *    用带安全校验（语言一致、字数差别不大）的空格分割重新匹配
 * 4. 纯ABCD答案兜底
 *
 * @param resultAnswers  每个题库结果的原始答案字符串列表
 * @param options         选项文本列表
 * @param separators      答案分隔符
 */
export function resolveMultiple(
	resultAnswers: string[],
	options: string[],
	separators?: string[]
): MultipleResolveResult {
	const optionStrings = options.map(removeRedundant);

	/**
	 * 使用指定分割器对所有题库答案进行两阶段匹配，返回按匹配度排序的分组
	 */
	const buildSortedGroups = (splitter: (answer: string) => string[]) => {
		const groups: MultipleMatchGroup[] = [];

		for (let i = 0; i < resultAnswers.length; i++) {
			const answers = splitter(resultAnswers[i].trim());

			// 阶段1: 归一化匹配（包含式）
			const normalizedGroup: MultipleMatchGroup = {
				options: [],
				answers: [],
				ratings: [],
				similarSum: 0,
				similarCount: 0
			};
			const normalizedOptions = answerNormalizedMatch(answers, optionStrings);
			for (const opt of normalizedOptions) {
				// answerNormalizedMatch 返回的是 optionStrings（已 removeRedundant）中的字符串，
				// 故在 optionStrings 中定位索引，再映射回原始 options，避免前缀剥离后查找不到
				const idx = optionStrings.indexOf(opt);
				if (idx !== -1) {
					// 严格方向：仅当 答案⊇选项（或归一化相等）时才视为命中，
					// 避免 "TCP" 误选 "TCP/IP协议" 等选项⊇答案的误匹配
					const matchedAns = answers.find((a) => {
						const na = normalizeString(removeRedundant(a));
						const no = normalizeString(removeRedundant(opt));
						return na === no || na.includes(no);
					});
					if (!matchedAns) continue;
					normalizedGroup.options.push(options[idx]);
					normalizedGroup.answers.push(matchedAns);
					// 归一化匹配中，答案与选项完全归一化相等的评分更高
					const na = normalizeString(removeRedundant(matchedAns));
					const no = normalizeString(removeRedundant(opt));
					const rating = na === no ? 1 : 0.8;
					normalizedGroup.ratings.push(rating);
					normalizedGroup.similarSum += rating;
					normalizedGroup.similarCount += 1;
				}
			}
			// 并列命中逐级收窄消歧（与 resolveSingle 同策略）：
			// 1. 符号维度：公式选项仅差正负号（-x 与 x、-2 与 2）时用保留符号的归一化筛选
			// 2. 标点维度：选项仅差标点（如 "AVG(x)平均分" 与 "AVG(x)，平均分"）时用保留标点的归一化筛选
			// 两者均只在能收敛候选时生效，否则保持原候选集合
			if (normalizedGroup.options.length > 1) {
				const strict = disambiguateBySign(answers, normalizedGroup.options);
				const narrowed = strict.length ? strict : disambiguateByPunctuation(answers, normalizedGroup.options);
				if (narrowed.length) {
					const keepIndices = narrowed.map((opt) => normalizedGroup.options.indexOf(opt));
					normalizedGroup.options = narrowed;
					normalizedGroup.answers = keepIndices.map((idx) => normalizedGroup.answers[idx]);
					normalizedGroup.ratings = keepIndices.map((idx) => normalizedGroup.ratings[idx]);
				}
			}
			// 归一化匹配结果也需要消歧（传入 answers 供同分并列仲裁）
			const normalizedDisambiguated = disambiguateSimilarOptions(
				normalizedGroup.options,
				normalizedGroup.ratings,
				answers
			);
			const normalizedKeptIndices = normalizedDisambiguated.map((opt) => normalizedGroup.options.indexOf(opt));
			normalizedGroup.options = normalizedDisambiguated;
			normalizedGroup.answers = normalizedKeptIndices.map((idx) => normalizedGroup.answers[idx]);
			normalizedGroup.ratings = normalizedKeptIndices.map((idx) => normalizedGroup.ratings[idx]);
			normalizedGroup.similarCount = normalizedGroup.options.length;
			normalizedGroup.similarSum = normalizedGroup.ratings.reduce((a, b) => a + b, 0);

			// 相似度匹配
			const ratingGroup: MultipleMatchGroup = {
				options: [],
				answers: [],
				ratings: [],
				similarSum: 0,
				similarCount: 0
			};
			const ratings = answerSimilarWithGap(answers, optionStrings);
			for (let j = 0; j < ratings.length; j++) {
				if (ratings[j].rating > 0.6) {
					ratingGroup.options.push(options[j]);
					ratingGroup.answers.push(ratings[j].target);
					ratingGroup.ratings.push(ratings[j].rating);
					ratingGroup.similarSum += ratings[j].rating;
					ratingGroup.similarCount += 1;
				}
			}

			// 领先度消歧（传入 answers 供同分并列仲裁）
			const disambiguated = disambiguateSimilarOptions(ratingGroup.options, ratingGroup.ratings, answers);
			const keptIndices = disambiguated.map((opt) => ratingGroup.options.indexOf(opt));
			ratingGroup.options = disambiguated;
			ratingGroup.answers = keptIndices.map((idx) => ratingGroup.answers[idx]);
			ratingGroup.ratings = keptIndices.map((idx) => ratingGroup.ratings[idx]);
			ratingGroup.similarCount = ratingGroup.options.length;
			ratingGroup.similarSum = ratingGroup.ratings.reduce((a, b) => a + b, 0);

			// 选匹配度最高的
			const best = [normalizedGroup, ratingGroup].sort(
				(a, b) => b.similarCount * 100 + b.similarSum - a.similarCount * 100 - a.similarSum
			)[0];
			groups[i] = best;
		}

		const sorted = groups
			.filter((g) => g.similarCount !== 0)
			.sort((a, b) => {
				const bsc = b.similarCount * 100;
				const asc = a.similarCount * 100;
				return bsc + b.similarSum - asc - a.similarSum;
			});

		return { sorted, groups };
	};

	// 常规分割匹配
	const normal = buildSortedGroups((answer) => splitAnswer(answer, separators));
	if (normal.sorted[0]) {
		return { finish: true, options: normal.sorted[0].options, groups: normal.sorted };
	}

	// 空格分隔兜底：题库答案为 "答案1 答案2 答案3" 这类空格分隔格式时，
	// 常规分隔符无法切分导致匹配不到任何选项，此时用带安全校验的空格分割重新匹配。
	// splitAnswerBySpaceSafely 会校验分段语言一致、字数差别不大，不满足则退回常规分割结果。
	const fallback = buildSortedGroups((answer) => {
		const normalSplit = splitAnswer(answer, separators);
		if (normalSplit.length > 1) {
			return normalSplit;
		}
		return splitAnswerBySpaceSafely(answer) ?? normalSplit;
	});
	if (fallback.sorted[0]) {
		return { finish: true, options: fallback.sorted[0].options, groups: fallback.sorted };
	}

	// 纯ABCD答案兜底
	const plainOptions: string[] = [];
	for (const answer of resultAnswers) {
		// resolvePlainAnswer 返回去除 , 、 # 等分隔符后的纯字母串，
		// 遍历清洗串而非原始串，避免分隔符参与索引计算
		const plain = resolvePlainAnswer(StringUtils.nowrap(answer, '').trim());
		if (plain) {
			for (const char of plain) {
				const index = getOrderByChar(char);
				if (index !== -1 && options[index] !== undefined) {
					plainOptions.push(options[index]);
				}
			}
		}
	}

	if (plainOptions.length) {
		return { finish: true, plainOptions: [...new Set(plainOptions)] };
	}

	return { finish: false };
}

/**
 * 领先度消歧：候选选项两两比较文本相似度，如果非常相似则只保留与答案匹配度更高的
 * 解决多选题"一字之差的选项全选"问题
 *
 * 示例：
 *   选项A "计算机网络" rating=1.0，选项B "计算机网络原理" rating=0.8
 *   二者文本相似度 > 0.6 → 只保留 rating 更高的 A
 *
 * 评分完全相等时（如 PIEIER1 与 PIEIFR1 均为答案中的独立寄存器名，文本相似度天然偏高），
 * 传入 answers 时用答案侧证据逐级仲裁（符号→标点）；仍无法区分才保留两者。
 * 不传 answers 时同分一律保留（调用方无答案侧证据可用）。
 */
export function disambiguateSimilarOptions(
	options: string[],
	ratings: number[],
	answers?: string[],
	threshold = 0.6
): string[] {
	if (options.length <= 1) return options;

	const normalized = options.map((o) => normalizeString(removeRedundant(o)));
	const eliminated = new Set<number>();

	for (let i = 0; i < options.length; i++) {
		if (eliminated.has(i)) continue;
		for (let j = i + 1; j < options.length; j++) {
			if (eliminated.has(j)) continue;
			const pairwise = findBestMatch(normalized[i], [normalized[j]]).bestMatch.rating;
			if (pairwise > threshold) {
				// 评分完全相等：任意淘汰会丢失正确答案，先用答案侧证据仲裁
				if (ratings[i] === ratings[j]) {
					const loser = answers ? arbitrateTie(answers, options[i], options[j]) : -1;
					if (loser === -1) {
						// 无法区分（两者均为答案中的独立内容），多选保留两者
						continue;
					} else if (loser === 1) {
						eliminated.add(j);
						continue;
					} else {
						eliminated.add(i);
						break;
					}
				}
				if (ratings[i] > ratings[j]) {
					eliminated.add(j);
				} else {
					eliminated.add(i);
					break;
				}
			}
		}
	}

	return options.filter((_, i) => !eliminated.has(i));
}

/**
 * 同分并列仲裁：用答案侧证据区分两个评分相同的选项。
 *
 * 逐级比对（同 resolveSingle 的消歧阶梯）：
 * 1. 符号维度（保留正负号归一化）：区分 "-x" 与 "x" 这类仅差符号的并列
 * 2. 标点维度（保留全部标点的 symbolFallback）：区分仅差标点的并列
 *
 * 任一层级下恰有一个选项与某答案片段严格相等时，淘汰另一个；
 * 两层都无法区分（都命中或都不命中，如两个寄存器名均为答案中的独立内容）返回 -1，调用方保留两者。
 *
 * @returns 应淘汰一方的索引（0 = 前者，1 = 后者），无法区分返回 -1
 */
function arbitrateTie(answers: string[], optA: string, optB: string): number {
	const evidences = [
		(s: string) => normalizeStringKeepSign(removeRedundant(s)),
		(s: string) => symbolFallback(removeRedundant(s))
	];
	for (const ev of evidences) {
		const hitA = answers.some((a) => ev(a) === ev(optA));
		const hitB = answers.some((a) => ev(a) === ev(optB));
		if (hitA !== hitB) {
			return hitA ? 1 : 0;
		}
	}
	return -1;
}
