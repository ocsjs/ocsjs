/**
 * 超星整卷预览 / 单页逐题答题器拆分后的 elements 收集回归测试
 * 运行: npx tsx --import ./tests/setup-browser-env.ts tests/cx-work-exam-split.test.ts
 */
import { collectWorkOrExamElements, resolveCxElementQuestionType } from '../packages/scripts/src/projects/cx';

let passed = 0;
let failed = 0;

function assert(name: string, cond: boolean, detail?: string) {
	if (cond) {
		passed++;
		console.log('  ✅ ' + name);
	} else {
		failed++;
		console.log('  ❌ ' + name + (detail ? ' | ' + detail : ''));
	}
}

function setQuestions(html: string) {
	document.body.innerHTML = html;
}

console.log('== preview and single-page title selectors ==');
{
	setQuestions(
		'<div class="questionLi">' +
			'<input type="hidden" id="answertype123" value="0">' +
			'<h3>整卷题干</h3>' +
			'<div class="stem_answer"><div class="answerBg"><div class="answer_p">选项一</div></div></div>' +
			'</div>'
	);
	const preview = collectWorkOrExamElements('work', true);
	assert(
		'整卷作业读取 h3 题干并收集选项',
		preview.length === 1 &&
			preview[0].titles?.map((el) => el?.textContent).join('') === '整卷题干' &&
			preview[0].options?.length === 1 &&
			resolveCxElementQuestionType(preview[0]) === 'single'
	);

	setQuestions(
		'<div class="questionLi">' +
			'<input type="hidden" id="type" name="type" value="0">' +
			'<input type="hidden" name="type889719377" value="1">' +
			'<input type="hidden" id="typeName889719377" name="typeName889719377" value="多选题">' +
			'<div class="splitS-left"><div class="mark_name">单页题干</div></div>' +
			'<div class="stem_answer">' +
			'<div class="answerBg"><div class="answer_p">选项一</div></div>' +
			'<div class="answerBg"><div class="answer_p">选项二</div></div>' +
			'</div>' +
			'</div>'
	);
	const singlePage = collectWorkOrExamElements('exam', false);
	assert(
		'单页考试读取 mark_name 题干并命中真实题型',
		singlePage.length === 1 &&
			singlePage[0].titles?.map((el) => el?.textContent).join('') === '单页题干' &&
			singlePage[0].options?.length === 2 &&
			resolveCxElementQuestionType(singlePage[0]) === 'multiple'
	);
}

console.log('== reader and fill element collection ==');
{
	setQuestions(
		'<div class="questionLi">' +
			'<input type="hidden" name="type15" value="15">' +
			'<h3>阅读理解题干</h3>' +
			'<div class="readComprehensionQues">' +
			'<div class="readingItem1" qtype="1">' +
			'<div class="reader_answer_tit">阅读小题</div>' +
			'<div class="stem_answer"><div class="answer_p">选项一</div><div class="answer_p">选项二</div></div>' +
			'</div>' +
			'</div>' +
			'</div>'
	);
	const reader = collectWorkOrExamElements('exam', true);
	assert(
		'reader 拆成小题并复用小题 qtype',
		reader.length === 1 &&
			reader[0].root.className === 'readingItem1' &&
			(reader[0] as any).type[0].value === '1' &&
			reader[0].titles?.some((el) => el?.textContent === '阅读小题') &&
			reader[0].options?.length === 2
	);

	setQuestions(
		'<div class="questionLi">' +
			'<input type="hidden" id="answertype123" value="15">' +
			'<h3>案例分析题</h3>' +
			'<div class="readingItem1" qtype="4">' +
			'<div class="eidtDiv"><textarea id="answer1"></textarea><iframe></iframe></div>' +
			'</div>' +
			'<div class="readingItem2" qtype="2">' +
			'<div class="eidtDiv"><textarea id="answer2"></textarea><iframe></iframe></div>' +
			'<div class="eidtDiv"><textarea id="answer3"></textarea><iframe></iframe></div>' +
			'</div>' +
			'</div>'
	);
	const editors = collectWorkOrExamElements('work', true);
	assert(
		'reader 的 qtype=4 / qtype=2 小题收集各自的编辑器',
		editors.every((el) => resolveCxElementQuestionType(el) === 'completion') &&
			editors.map((el) => el.options?.map((o) => o?.querySelector('textarea')?.id).join()).join('|') ===
				'answer1|answer2,answer3',
		`options=${editors.map((el) => el.options?.length)}`
	);

	setQuestions(
		'<div class="questionLi">' +
			'<input type="hidden" name="type14" value="14">' +
			'<h3>完形填空题干</h3>' +
			'<div class="clozeTextQues">' +
			'<div class="filling_answer"><div class="stem_answer"><div qtype="0">选项一</div><div qtype="0">选项二</div></div></div>' +
			'</div>' +
			'</div>'
	);
	const fill = collectWorkOrExamElements('exam', true);
	assert(
		'fill 将小题并入题干且 options 为空',
		fill.length === 1 &&
			fill[0].options?.length === 0 &&
			fill[0].titles?.length === 2 &&
			fill[0].titles?.[1]?.tagName === 'SPAN' &&
			fill[0].titles?.[1]?.textContent?.includes('(1)') === true,
		JSON.stringify(fill[0]?.titles?.map((el) => el?.textContent))
	);
}

document.body.innerHTML = '';
console.log(`\n✅ ${passed} 通过   ❌ ${failed} 失败   共 ${passed + failed} 项`);
if (failed > 0) {
	process.exit(1);
}
