/**
 * 超星作业/考试连线题标题与第二组图片提取测试
 * 运行: npx tsx --import ./tests/setup-browser-env.ts tests/cx-line.test.ts
 */
import { deepStrictEqual, strictEqual } from 'node:assert';
import {
	getCxLineSecondGroupImages,
	getWorkOrExamTitles,
	resolveCxLineAnswer
} from '../packages/scripts/src/projects/cx';

function createLineQuestion(width: string, previewMode: boolean, group1: string, group2: string): HTMLElement {
	const root = document.createElement('div');
	root.className = 'padBom50 questionLi fontLabel singleQuesId';
	root.setAttribute('typename', '连线题');
	const stem = previewMode
		? '<h3 class="mark_name colorDeep fontLabel workTextWrap">20.<span class="colorShallow">(连线题)</span><p>请将以下诗句的中英文进行匹配【托物言志】</p></h3>'
		: '<div class="splitS-left"><h3 class="mark_name">请将以下诗句的中英文进行匹配</h3></div>';
	root.innerHTML = `
		${stem}
		<div class="clear"></div>
		<input type="hidden" id="answertype123" name="answertype123" value="11">
		<input type="hidden" id="answer123" name="answer123" value="[null]">
		<div class="stem_answer fs14 padleft20">
			<div class="padBom20 clearfix">
				<div class="line_wid_${width} fl">${group1}</div>
				<div class="line_wid_${width} fr">${group2}</div>
			</div>
			<p class="team_tit">Answer：</p>
			<div class="line_answer" data="123">
				<div class="line_answer_ct" index="1">
					<span class="line_option fl">1</span>
					<span class="line_center fl"></span>
					<strong class="selectBox fl"><ul class="options"><li data="A">A</li></ul></strong>
					<div class="clear"></div>
				</div>
			</div>
		</div>`;
	return root;
}

const textGroup1 = `
	<p class="team_tit">Group 1：</p>
	<div class="lineCt workTextWrap"><span class="fl span30">1.</span><div class="fl wid350"><p>大雪压青松，青松挺且直。</p></div></div>`;
const textGroup2 = `
	<p class="team_tit">Group 2：</p>
	<div class="lineCt workTextWrap"><span class="fl span30">A.</span><div class="fl wid350"><p>Heavy snow weighs on green pines.</p></div></div>`;

for (const width of ['half', '400', '300']) {
	for (const previewMode of [true, false]) {
		const textRoot = createLineQuestion(width, previewMode, textGroup1, textGroup2);
		const imageRoot = createLineQuestion(
			width,
			previewMode,
			'<img src="https://example.com/left.png">',
			'<img src="https://example.com/a.png"><img src="https://example.com/b.png">'
		);
		const textTitles = getWorkOrExamTitles(textRoot, previewMode);
		const imageTitles = getWorkOrExamTitles(imageRoot, previewMode);
		const stemClass = previewMode ? 'mark_name colorDeep fontLabel workTextWrap' : 'mark_name';
		for (const titles of [textTitles, imageTitles]) {
			deepStrictEqual(
				titles.map((el) => el.className),
				[stemClass, `line_wid_${width} fl`, `line_wid_${width} fr`]
			);
		}
		deepStrictEqual(getCxLineSecondGroupImages(textRoot), []);
		strictEqual(resolveCxLineAnswer(textTitles, [], '1-D'), 'D');

		const images = getCxLineSecondGroupImages(imageRoot);
		deepStrictEqual(images, ['https://example.com/a.png', 'https://example.com/b.png']);
		strictEqual(resolveCxLineAnswer(imageTitles, images, '1-[图片1]'), undefined);
		strictEqual(resolveCxLineAnswer(imageTitles, images, '1-[图片3]'), 'B');
		console.log(`  PASS 连线题文本和纯图片 line_wid_${width} previewMode=${previewMode}`);
	}
}

const singleMode = createLineQuestion('400', false, textGroup1, textGroup2);
singleMode.insertAdjacentHTML('afterbegin', '<h3 class="mark_name">其他标题</h3>');
deepStrictEqual(
	getWorkOrExamTitles(singleMode, false).map((el) => el.className),
	['mark_name', 'line_wid_400 fl', 'line_wid_400 fr']
);
console.log('  PASS 单题模式仅提取 .splitS-left .mark_name');

const preview = document.createElement('div');
preview.innerHTML = `
	<h3 class="mark_name">单选题</h3>
	<div><img src="https://example.com/banner.png"></div>
	<p><img src="https://example.com/icon.png"></p>
	<p>补充说明</p>`;
deepStrictEqual(
	getWorkOrExamTitles(preview, true).map((el) => el.textContent),
	['单选题', '补充说明']
);
console.log('  PASS 预览模式忽略题干外的装饰图片');
