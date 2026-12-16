import type { SimplifyWorkResult } from '@ocsjs/core';

/** 仅导出已开启导出时采集的题目，不包含题库配置、错误信息和原始响应。 */
export function collectQuestions(results: SimplifyWorkResult[]) {
	return results.flatMap(({ question, type, searchInfos, exportData }) => {
		if (!exportData || (!question.trim() && !exportData.images.length)) return [];
		const answers = searchInfos.flatMap((info) =>
			info.results.map(([, answer]) => (typeof answer === 'string' ? answer.trim() : '')).filter(Boolean)
		);
		return [
			{
				question: question.replace(/<br\s*\/?\s*>/gi, '\n'),
				type,
				options: exportData.options,
				answers: Array.from(new Set(answers)),
				platform: exportData.platform,
				images: exportData.images
			}
		];
	});
}

type Questions = ReturnType<typeof collectQuestions>;
type Format = 'json' | 'csv';

function csvCell(value: string) {
	// 引号负责处理逗号、双引号和换行，前置单引号避免表格软件执行公式。
	const text = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/.test(value) ? "'" + value : value;
	return '"' + text.replace(/"/g, '""') + '"';
}

export function formatQuestions(questions: Questions, format: Format) {
	if (format === 'json') return JSON.stringify(questions, null, 2);
	const rows = [
		['题干', '题型', '选项', '候选答案', '来源平台', '图片链接'],
		...questions.map(({ question, type, options, answers, platform, images }) => [
			question,
			type || '',
			options.join('\n'),
			answers.join('\n'),
			platform,
			images.join('\n')
		])
	];
	return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** 只在用户点击时创建本地文件。 */
export function downloadQuestions(questions: Questions, format: Format) {
	const type = format === 'json' ? 'application/json' : 'text/csv';
	const blob = new Blob([formatQuestions(questions, format)], { type: type + ';charset=utf-8' });
	const link = document.createElement('a');
	const url = URL.createObjectURL(blob);
	try {
		link.href = url;
		link.download = `ocs-questions-${Date.now()}.${format}`;
		link.click();
	} finally {
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}
