/**
 * 超星非预览模式题型隐藏域筛选与 detached 节点 script/style 过滤测试
 * 运行: npx tsx --import ./tests/setup-browser-env.ts tests/cx-non-preview-type.test.ts
 */
import {
	getCxQuestionTypeInputs,
	getQuestionType,
	resolveCxElementQuestionType,
	resolveCxQuestionTypeInput
} from '../packages/scripts/src/projects/cx';
import { extractTextWithImages } from '../packages/scripts/src/utils/work';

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

function makeQuestion(html: string): HTMLElement {
	const div = document.createElement('div');
	div.className = 'questionLi';
	div.innerHTML = html;
	return div;
}

/** 从 .codebuddy/超星非整卷预览.html 裁剪的真实非整卷预览题目结构（隐藏域顺序与干扰项保持原样） */
const REAL_NON_PREVIEW_QUESTION_HTML =
	'<input type="hidden" id="type" name="type" value="0">' +
	'<input type="hidden" name="questionId" value="889719377">' +
	'<input type="hidden" name="type889719377" value="1">' +
	'<input type="hidden" id="typeName889719377" name="typeName889719377" value="多选题">' +
	'<div class="answerBg"><div class="answer_p">选项一</div></div>' +
	'<div class="answerBg"><div class="answer_p">选项二</div></div>';

function resolveOptions(root: HTMLElement, mode: 'work' | 'exam') {
	const inputs = getCxQuestionTypeInputs(root, mode);
	const matched = resolveCxQuestionTypeInput(inputs);
	const type = getQuestionType(parseInt(matched?.value || 'NaN')) || 'unknown';
	if (type === 'completion') return { matched, type, options: '' };
	const optEls = Array.from(root.querySelectorAll<HTMLElement>('.answerBg .answer_p, .textDIV, .eidtDiv'));
	const options = optEls.map((o) => extractTextWithImages(o).text).join('\n');
	return { matched, type, options };
}

console.log('== non-preview exam mode ==');
{
	const editorHtml =
		'<div class="eidtDiv"><div>段落格式</div><div>字体</div><div>字号</div><textarea></textarea></div>';
	const choiceHtml =
		'<div class="answerBg"><div class="answer_p">选项一</div></div><div class="answerBg"><div class="answer_p">选项二</div></div>';

	for (const code of ['2', '4']) {
		const root = makeQuestion(
			`<input type="hidden" name="type" value="0">` +
				`<input type="hidden" name="type_fake" value="0">` +
				`<input type="hidden" name="type12345" value="${code}">` +
				editorHtml
		);
		const res = resolveOptions(root, 'exam');
		assert(
			`exam 非预览干扰项在前时正确识别 code=${code} 为 completion 且清空 options`,
			res.matched?.getAttribute('name') === 'type12345' && res.type === 'completion' && res.options === '',
			JSON.stringify({ name: res.matched?.getAttribute('name'), type: res.type, options: res.options })
		);
	}

	const examCases: Array<[string, string, string]> = [
		['3', 'judgement', '对\n错'],
		['1', 'multiple', '选项一\n选项二'],
		['0', 'single', '选项一\n选项二']
	];
	for (const [code, expectedType, expectedOptions] of examCases) {
		const body =
			code === '3'
				? '<div class="answerBg"><div class="answer_p">对</div></div><div class="answerBg"><div class="answer_p">错</div></div>'
				: choiceHtml;
		const root = makeQuestion(
			`<input type="hidden" name="type" value="0">` + `<input type="hidden" name="type12345" value="${code}">` + body
		);
		const res = resolveOptions(root, 'exam');
		assert(
			`exam 非预览干扰项在前时正确识别 code=${code} 为 ${expectedType} 并保留选项`,
			res.matched?.getAttribute('name') === 'type12345' && res.type === expectedType && res.options === expectedOptions,
			JSON.stringify({ name: res.matched?.getAttribute('name'), type: res.type, options: res.options })
		);
	}
}

console.log('== non-preview work mode ==');
{
	const root = makeQuestion(
		`<input type="hidden" id="answertype" value="0">` +
			`<input type="hidden" id="answertype_fake" value="0">` +
			`<input type="hidden" id="answertype12345" name="answertype" value="2">` +
			'<div class="eidtDiv"><div>段落格式</div><div>字体</div><div>字号</div></div>'
	);
	const res = resolveOptions(root, 'work');
	assert(
		'work 非预览按 id 命中 answertype12345 并清空 options',
		res.matched?.getAttribute('id') === 'answertype12345' && res.type === 'completion' && res.options === '',
		JSON.stringify({ id: res.matched?.getAttribute('id'), type: res.type, options: res.options })
	);
}

console.log('== preview & edge cases ==');
{
	const previewRoot = makeQuestion(
		'<input type="hidden" name="type" value="3">' +
			'<div class="answerBg"><div class="answer_p">对</div></div><div class="answerBg"><div class="answer_p">错</div></div>'
	);
	const res = resolveOptions(previewRoot, 'exam');
	assert(
		'预览模式单个无数字 name="type" 正常回退首项',
		res.type === 'judgement' && res.options === '对\n错',
		JSON.stringify({ type: res.type, options: res.options })
	);
	assert('空数组返回 undefined', resolveCxQuestionTypeInput([]) === undefined);
}

console.log('== real non-preview DOM decoys ==');
{
	const realRoot = makeQuestion(REAL_NON_PREVIEW_QUESTION_HTML);
	const inputs = getCxQuestionTypeInputs(realRoot, 'exam');
	const matched = resolveCxQuestionTypeInput(inputs);
	assert(
		'真实非整卷预览 DOM：命中 type889719377 而非 type/typeName889719377',
		matched?.getAttribute('name') === 'type889719377' && parseInt(matched.value) === 1,
		JSON.stringify({ name: matched?.getAttribute('name'), value: matched?.value })
	);
	const res = resolveOptions(realRoot, 'exam');
	assert(
		'真实非整卷预览 DOM：正确识别为 multiple 并保留选项',
		res.matched?.getAttribute('name') === 'type889719377' &&
			res.type === 'multiple' &&
			res.options === '选项一\n选项二',
		JSON.stringify(res)
	);

	const makeInput = (name: string) => {
		const input = document.createElement('input');
		input.setAttribute('name', name);
		return input;
	};
	const decoyOnly = resolveCxQuestionTypeInput([makeInput('subtype12'), makeInput('typeName889719377')]);
	assert(
		'锚定正则不误匹配 subtype12 / typeName889719377，回退首项',
		decoyOnly?.getAttribute('name') === 'subtype12',
		JSON.stringify({ name: decoyOnly?.getAttribute('name') })
	);
	assert(
		'resolveCxElementQuestionType 对预计算 elements 同样命中真实题型',
		resolveCxElementQuestionType({ type: inputs }) === 'multiple'
	);
}

console.log('== extractTextWithImages detached script/style/noscript ==');
{
	const detached = document.createElement('div');
	detached.innerHTML =
		'<p>题目正文</p>' +
		'<script>window.UEDITOR_CONFIG = {};</script>' +
		'<style>.x{color:red}</style>' +
		'<noscript>请启用脚本</noscript>';
	const extracted = extractTextWithImages(detached);
	assert(
		'detached 节点跳过 script/style/noscript 且保留正文',
		!detached.isConnected && extracted.text === '题目正文',
		JSON.stringify(extracted)
	);
}

console.log(`\n✅ ${passed} 通过   ❌ ${failed} 失败   共 ${passed + failed} 项`);
if (failed > 0) {
	process.exit(1);
}
