import { SimplifyWorkResult, splitAnswer, $, QuestionTypes } from '@ocsjs/core';
import { $ui, h, $message } from 'easy-us';
import { createQuestionTitleExtra } from '../utils';
import { createAccordionCard, createAnswererIcon } from '../utils/ui';
import { createReadonlyFeaturesView } from '../utils/extra.features';
import { parseSafeHttpUrl } from '../utils/url';

/**
 * 图片链接正则
 * 含 query string 与 fragment，避免 URL 被截断（如带 ?response-content-disposition=... 的鉴权链接）
 * 排除空白/引号/</CJK，避免跨越标签或吞掉相邻中文
 * 忽略大小写，适配平台返回大写扩展名的链接（如 .PNG）
 * 第二个分支适配雨课堂图片题：qn-sc0.yuketang.cn/ue_i/ 无扩展名图片链接
 */
/** 雨课堂图片题：qn-sc0.yuketang.cn/ue_i/ 无扩展名图片链接 */
const YKT_IMG_LINK_RE = /https?:\/\/[^"'<\s]*?\.yuketang\.cn\/ue_i\/[\w/-]+/gi;
const IMG_LINK_RE = new RegExp(
	/https?:\/\/[^"'<\s一-鿿]+?\.(?:png|jpe?g|gif|bmp|webp|svg)(?:\?[^\s"'<>一-鿿]*)?(?:#[^\s"'<>一-鿿]*)?/.source +
		'|' +
		YKT_IMG_LINK_RE.source,
	'gi'
);

/**
 * 判断是否有图片链接，如果有则使用 <img> 标签包裹，但如果已经被 <img> 包裹则不处理
 */
const transformImgLinkOfQuestion = (question: string) => {
	const toImg = (text: string) => text.replace(IMG_LINK_RE, (img) => `<img src="${img}" />`);

	// 纯文本（无 img 标签）直接替换链接：
	// 走 DOM 序列化会把 & 转义成 &amp;（其中的分号会被答案分隔符 ';' 误切碎 img 标签），
	// 且会额外引入 <head>/<body> 包裹标签
	if (!/<img[\s>]/i.test(question)) {
		return toImg(question);
	}

	// 防止题目中包含 img 标签元素，所以先统一把 img 标签替换成链接
	const dom = new DOMParser().parseFromString(question, 'text/html');
	for (const img of Array.from(dom.querySelectorAll('img'))) {
		img.replaceWith(img.src);
	}
	// 最后将所有图片链接替换成 img 标签
	return toImg(dom.documentElement.innerHTML);
};

/**
 * 移除特殊字符、空格、换行，用于判断题库返回的题目是否和原题完全匹配
 *
 * 图片题的题干就是图片 URL，同一张图在不同场景下可能返回 http 或 https 协议，
 * 但属于同一道题、应折叠去重，因此先统一抹平协议前缀再剔除非字母数字字符。
 */
const normalizeQuestion = (question: string) => question.replace(/https?:\/\//gi, '//').replace(/[^\p{L}\p{N}]/gu, '');

/**
 * 搜索结果元素
 */
export class SearchInfosElement extends HTMLElement {
	/** 搜索结果 [题目，答案] */
	infos: SimplifyWorkResult['searchInfos'] = [];
	/** 当前的题目 */
	question: string = '';
	/** 当前的选项 */
	options: string[] = [];

	type: QuestionTypes;

	/** 打开题库配置弹窗；未注入时不显示设置按钮 */
	onOpenAnswererSettings?: (info: SimplifyWorkResult['searchInfos'][number]) => void;

	connectedCallback() {
		const question = transformImgLinkOfQuestion(this.question || '无');

		const type_text = {
			single: '单选题',
			multiple: '多选题',
			judgement: '判断题',
			completion: '填空题',
			// 以下是超星特殊类型
			line: '连线题',
			fill: '完形填空题',
			reader: '阅读理解题',
			common_options: '共用选项题',
			sort: '排序题'
		};
		const type_label = this.type ? Reflect.get(type_text, this.type) : '';

		this.append(
			h(
				'div',
				[
					$ui.tooltip(
						h('div', { className: 'title-content', title: ['选项：', ...this.options].join('\n') }, [
							...question
								.split('\n')
								.map((l) => l.trim())
								.filter(Boolean)
								.map((l) => h('div', { innerHTML: l }))
						])
					),
					// 题型标签放到操作行内"复制"按钮左侧，避免独占一行高度
					createQuestionTitleExtra(
						this.question,
						this.options,
						...(type_label ? [h('span', { className: 'search-result-question-type' }, type_label)] : [])
					)
				],
				(div) => {
					div.className = 'search-info-title';
				}
			)
		);

		this.append(
			...this.infos.map((info) => {
				// 题库主页仅允许安全 HTTP/HTTPS 链接
				const homepage = parseSafeHttpUrl(info.homepage)?.toString();
				const homeLink = $ui.tooltip(
					h(
						homepage ? 'a' : 'span',
						{
							className: 'search-info-answerer',
							...(homepage ? { href: homepage, target: '_blank', rel: 'noopener noreferrer' } : {}),
							title: homepage ? '点击前往题库官网' : '题库官网地址无效或未配置'
						},
						[createAnswererIcon(info.icon, 'search-info-answerer-icon'), h('span', info.name)]
					)
				);
				homeLink.onclick = (e) => e.stopPropagation();
				const featureView = createReadonlyFeaturesView({ placement: 'search-result' });
				featureView.update(info.extra?.features ?? []);

				// 口风琴式下拉卡片：点击头部整行展开/收起搜索结果（组件见 utils/ui.ts，默认展开）
				return createAccordionCard({
					className: 'search-info-details',
					expanded: true,
					header: [
						homeLink,
						...(info.error ? [] : [h('span', { className: 'text-secondary' }, ` 共 ${info.results.length} 个结果`)])
					],
					headerTrailing: [
						$ui.tooltip(
							h(
								'span',
								{
									title: '点击复制答案',
									onclick(ev) {
										navigator.clipboard.writeText(info.results.map((r) => r[1]).join('\n'));
										ev.preventDefault();
										ev.stopPropagation();
										$message.success('复制成功');
									}
								},
								'📋'
							)
						),
						...(this.onOpenAnswererSettings
							? [
									$ui.tooltip(
										h(
											'span',
											{
												className: 'search-info-settings',
												title: '打开题库配置',
												onclick: (event) => {
													event.preventDefault();
													event.stopPropagation();
													this.onOpenAnswererSettings?.(info);
												}
											},
											'⚙️'
										)
									)
							  ]
							: [])
					],
					body: (info.error
						? /** 显示错误信息 */
						  [h('span', { className: 'error' }, [info.error || '网络错误或者未知错误'])]
						: /** 只读控件位于答案结果上方 */
						  [featureView.body]
					).concat([
						...info.results.map((ans) => {
							const title = transformImgLinkOfQuestion(ans[0] || this.question || '无');
							// 先按答案分隔符拆分原始答案，再逐段转换图片：
							// 反之若先转换，img 标签的 src 中 & 被转义为 &amp;，其分号会被 splitAnswer 的 ';' 分隔符误切
							const answer = splitAnswer(ans[1] || '无').map((a) => transformImgLinkOfQuestion(a));
							/** 返回的题目和原题完全匹配时，不再重复显示题目 */
							const isSameQuestion = normalizeQuestion(ans[0] || '') === normalizeQuestion(this.question || '');
							const extra_data = JSON.parse(JSON.stringify(ans[2] || {}));

							if (extra_data.ai) {
								extra_data.tags = extra_data.tags || [];
								extra_data.tags.push({
									text: 'AI',
									title: '此答案由 AI 生成，仅供参考',
									color: 'blue'
								});
							}

							if (extra_data.cache) {
								extra_data.tags = extra_data.tags || [];
								extra_data.tags.push({
									text: '题库缓存',
									title:
										'此答案来自本地缓存，由在线题库搜索后保存在本地。\n- 清空缓存：请前往通用-全局设置-题库缓存功能-管理缓存\n- 关闭缓存：请前往通用-全局设置-题库缓存功能',
									color: 'gray'
								});
							}

							return h('div', { className: 'search-result' }, [
								/** 题目（和原题完全匹配时不显示，避免重复） */
								...(isSameQuestion ? [] : [h('div', { className: 'question' }, [h('span', { innerHTML: title })])]),
								/** 答案 */
								h('div', { className: 'answer' }, [
									h('span', '答案：'),
									...(extra_data.tags
										? extra_data.tags.map((tag: { text: string; title: string; color: string }) =>
												$ui.tooltip(
													h('span', {
														className: 'search-result-answer-tag ' + tag.color,
														innerHTML: tag.text,
														title: tag.title,
														dataset: { title: tag.title }
													})
												)
										  )
										: []),
									...answer.map((a) => h('code', { innerHTML: a }))
								])
							]);
						})
					])
				});
			})
		);

		$.onresize(this, (sr) => {
			sr.style.maxHeight = window.innerHeight / 2 + 'px';
		});
	}
}
