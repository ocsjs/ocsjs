/**
 * 超星非预览模式题型隐藏域筛选与 detached 节点 script/style 过滤测试
 * 运行: npx tsx --import ./tests/setup-browser-env.ts tests/cx-non-preview-type.test.ts
 */
import { resolveCxQuestionTypeInput } from '../packages/scripts/src/projects/cx';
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

const codeToType: Record<number, string | undefined> = {
	0: 'single',
	1: 'multiple',
	2: 'completion',
	3: 'judgement',
	4: 'completion',
	5: 'completion',
	6: 'completion',
	7: 'completion',
	8: 'completion',
	9: 'completion',
	10: 'completion'
};

function resolveOptions(root: HTMLElement, mode: 'work' | 'exam') {
	const inputs = Array.from(
		root.querySelectorAll<HTMLInputElement>(mode === 'exam' ? 'input[name^="type"]' : 'input[id^="answertype"]')
	);
	const matched = resolveCxQuestionTypeInput(inputs);
	const type = (matched ? codeToType[parseInt(matched.value)] : undefined) || 'unknown';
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
