/**
 * 已批阅作业题目导出：从学习通 /work/view 页面直接抓取题目与正确答案。
 *
 * 只读取页面上已经显示的 DOM（学习通在已批阅页会把题干、选项、我的答案、
 * 正确答案、答案解析都明文渲染出来），不发起任何网络请求、不读取题库配置、
 * 不修改答题策略。仅在用户主动点击「导出」按钮时执行解析与下载。
 */

export interface GradedQuestion {
	/** 题目 id（来自 .questionLi 的 data 属性） */
	id: string;
	/** 题号 */
	number: number;
	/** 归一化题型，便于导入复习工具 */
	type: 'single' | 'multiple' | 'true_false' | 'completion' | 'other';
	/** 原始题型文案，如「单选题」 */
	typeLabel: string;
	/** 题干 */
	stem: string;
	/** 选项文本，如 ["A. 对", "B. 错"] */
	options: string[];
	/** 正确答案 */
	answer: string;
	/** 我的答案 */
	myAnswer: string;
	/** 答案解析 */
	analysis: string;
	/** 知识点标签 */
	knowledge: string[];
	/** 分值文本，如「2.5分」 */
	score: string;
	/** 题干中的图片链接 */
	images: string[];
}

const TYPE_MAP: Record<string, GradedQuestion['type']> = {
	判断题: 'true_false',
	单选题: 'single',
	多选题: 'multiple',
	填空题: 'completion',
	简答题: 'completion',
	问答题: 'completion'
};

/** 归一化空白：去不可断空格、压缩连续空白，保留换行用于多空答案。 */
function cleanText(el: Element | null | undefined): string {
	if (!el) return '';
	return (el.textContent || '')
		.replace(/\u00a0/g, ' ')
		.replace(/[ \t]+/g, ' ')
		.trim();
}

/** 从 .mark_name 里取出题型标签，如「判断题」。 */
function extractTypeLabel(nameEl: Element | null): string {
	if (!nameEl) return '';
	const shallow = nameEl.querySelector('.colorShallow');
	if (shallow) {
		const m = cleanText(shallow).match(/[（(]([^）)]+)[）)]/);
		if (m) return m[1].trim();
	}
	const m = (nameEl.textContent || '').match(/[（(]\s*(判断题|单选题|多选题|填空题|简答题|问答题)\s*[）)]/);
	return m ? m[1] : '';
}

/** 答案文本归一化：去掉 (1)(2) 空号、压缩空白，保留「；」分隔的多答案。 */
function normalizeAnswer(raw: string): string {
	return raw
		.replace(/\(\d+\)/g, '')
		.replace(/\u00a0/g, ' ')
		.replace(/[ \t]+/g, ' ')
		.replace(/\n\s*\n+/g, '\n')
		.trim();
}

/** 从题干节点中提取图片链接（img 的 src / data-src）。 */
function extractImages(stemEl: Element | null): string[] {
	if (!stemEl) return [];
	const imgs = Array.from(stemEl.querySelectorAll('img'));
	const protocol =
		location.protocol && /^https?:$/.test(location.protocol.replace(':', '')) ? location.protocol : 'https:';
	const urls = imgs
		.map((img) => img.getAttribute('src') || img.getAttribute('data-src') || '')
		.map((u) => (u.startsWith('//') ? protocol + u : u))
		.filter((u) => /^https?:\/\//.test(u));
	return Array.from(new Set(urls));
}

/**
 * 解析单个 .questionLi 题目容器。
 * 结构来自学习通已批阅作业页：.mark_name / .qtContent / .mark_letter li /
 * .stuAnswerContent / .rightAnswerContent / .qtAnalysis / .knowledgeList a / .totalScore
 */
export function parseQuestion(li: Element, index: number): GradedQuestion {
	const nameEl = li.querySelector('.mark_name');
	const typeLabel = extractTypeLabel(nameEl);
	const stem = cleanText(li.querySelector('.qtContent')) || cleanText(nameEl);
	const options = Array.from(li.querySelectorAll('.mark_letter li'))
		.map((el) => cleanText(el))
		.filter(Boolean);
	const answer = normalizeAnswer(cleanText(li.querySelector('.rightAnswerContent')));
	const myAnswer = normalizeAnswer(cleanText(li.querySelector('.stuAnswerContent')));
	const analysis = cleanText(li.querySelector('.qtAnalysis'));
	const knowledge = Array.from(li.querySelectorAll('.knowledgeList a'))
		.map((el) => cleanText(el))
		.filter(Boolean);
	const score = cleanText(li.querySelector('.totalScore'));
	const id = li.getAttribute('data') || (li.id || '').replace(/^question/, '') || String(index + 1);

	return {
		id,
		number: index + 1,
		type: TYPE_MAP[typeLabel] || 'other',
		typeLabel: typeLabel || '未知',
		stem,
		options,
		answer,
		myAnswer,
		analysis,
		knowledge,
		score,
		images: extractImages(li.querySelector('.qtContent'))
	};
}

/** 解析页面上全部已批阅题目。 */
export function collectGradedQuestions(root: Document | Element = document): GradedQuestion[] {
	const lis = Array.from(root.querySelectorAll('.questionLi'));
	return lis.map((li, i) => parseQuestion(li, i)).filter((q) => q.stem || q.answer);
}

type Format = 'json' | 'csv';

/** CSV 单元格转义：逗号/引号/换行；公式前缀加单引号防止表格软件执行。 */
function csvCell(value: string): string {
	const text = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/.test(value) ? "'" + value : value;
	return '"' + text.replace(/"/g, '""') + '"';
}

/** 格式化为 JSON 或带 BOM 的 CSV。字段对齐复习工具导入。 */
export function formatGradedQuestions(questions: GradedQuestion[], format: Format): string {
	if (format === 'json') return JSON.stringify(questions, null, 2);
	const rows: string[][] = [
		['题号', '题目ID', '题型', '题干', '选项', '正确答案', '我的答案', '答案解析', '知识点', '分值', '图片链接'],
		...questions.map((q) => [
			String(q.number),
			q.id,
			q.typeLabel,
			q.stem,
			q.options.join('\n'),
			q.answer,
			q.myAnswer,
			q.analysis,
			q.knowledge.join('、'),
			q.score,
			q.images.join('\n')
		])
	];
	return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** 仅在用户点击导出按钮时创建本地文件。 */
export function downloadGradedQuestions(questions: GradedQuestion[], format: Format): void {
	const mime = format === 'json' ? 'application/json' : 'text/csv';
	const blob = new Blob([formatGradedQuestions(questions, format)], { type: mime + ';charset=utf-8' });
	const link = document.createElement('a');
	const url = URL.createObjectURL(blob);
	try {
		link.href = url;
		link.download = `ocs-graded-questions-${Date.now()}.${format}`;
		link.click();
	} finally {
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}

/** 在已批阅作业页挂载「导出题目」悬浮按钮。仅应在 /work/view 页面调用。 */
export function mountGradedExportButton(): void {
	const ROOT_ID = '__ocs_graded_export_root';
	if (document.getElementById(ROOT_ID)) return;

	const root = document.createElement('div');
	root.id = ROOT_ID;
	root.style.cssText =
		'position:fixed;right:16px;bottom:16px;z-index:2147483647;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;';

	const panel = document.createElement('div');
	panel.style.cssText =
		'display:none;position:absolute;right:0;bottom:48px;width:250px;background:#fff;border:1px solid #e0e4ee;border-radius:12px;' +
		'box-shadow:0 6px 24px rgba(0,0,0,.18);padding:14px;color:#1f2430;font-size:13px;';

	const fab = document.createElement('button');
	fab.textContent = '📥 导出已批阅题目';
	fab.style.cssText =
		'background:#4f46e5;color:#fff;border:none;border-radius:22px;padding:10px 16px;font-size:13px;cursor:pointer;' +
		'box-shadow:0 3px 12px rgba(79,70,229,.4);';

	panel.innerHTML =
		'<div style="font-weight:600;margin-bottom:8px;">已批阅作业题目导出</div>' +
		'<div id="__ocs_graded_info" style="color:#6d7688;margin-bottom:12px;line-height:1.6;"></div>' +
		'<div style="display:flex;gap:8px;">' +
		'<button id="__ocs_graded_json" style="flex:1;background:#4f46e5;color:#fff;border:none;border-radius:8px;padding:8px;cursor:pointer;">导出 JSON</button>' +
		'<button id="__ocs_graded_csv" style="flex:1;background:#eef1ff;color:#4f46e5;border:none;border-radius:8px;padding:8px;cursor:pointer;">导出 CSV</button>' +
		'</div>' +
		'<div style="color:#98a0b3;font-size:11px;margin-top:10px;line-height:1.5;">仅读取本页已显示的题目与答案，不联网、不改答题。</div>';

	root.appendChild(panel);
	root.appendChild(fab);
	document.body.appendChild(root);

	let questions: GradedQuestion[] | null = null;
	const info = panel.querySelector('#__ocs_graded_info') as HTMLElement;

	fab.addEventListener('click', () => {
		panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
		if (panel.style.display === 'block' && !questions) {
			questions = collectGradedQuestions();
			const byType = questions.reduce<Record<string, number>>((acc, q) => {
				acc[q.typeLabel] = (acc[q.typeLabel] || 0) + 1;
				return acc;
			}, {});
			const summary = Object.entries(byType)
				.map(([t, n]) => `${t} ${n}`)
				.join('、');
			info.innerHTML = `共解析 <b style="color:#4f46e5;">${questions.length}</b> 道题<br>${summary || '未识别到题目'}`;
		}
	});

	(panel.querySelector('#__ocs_graded_json') as HTMLElement).addEventListener('click', () => {
		if (questions?.length) downloadGradedQuestions(questions, 'json');
	});
	(panel.querySelector('#__ocs_graded_csv') as HTMLElement).addEventListener('click', () => {
		if (questions?.length) downloadGradedQuestions(questions, 'csv');
	});
}
