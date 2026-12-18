/**
 * 用真实收集的超星视频弹题 HTML 验证 answerVideoQuiz 的选择器与题干提取逻辑（回归测试）
 * 运行: npx tsx --import ./tests/setup-browser-env.ts tests/verify-video-quiz.ts
 */
import { readFileSync } from 'fs';
import { extractTextWithImages } from '../packages/scripts/src/utils/work';

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown) {
	if (cond) {
		console.log('  ✓ ' + name);
	} else {
		failures++;
		console.log('  ✗ ' + name, detail ?? '');
	}
}

const cases: { file: string; expectTitle: string; expectType: string; expectOptions: number }[] = [
	{ file: '判断题.html', expectTitle: '国家安全的主体是国家。', expectType: 'radio', expectOptions: 2 },
	{ file: '多选题.html', expectTitle: '以下属于前景理论的观点（）', expectType: 'checkbox', expectOptions: 4 }
];

for (const c of cases) {
	console.log(`\n===== ${c.file} =====`);
	const html = readFileSync(`A:/VSCode/code/ocsjs/.codebuddy/超星视频题目html收集/${c.file}`, 'utf8');
	document.documentElement.innerHTML = html;
	const doc = document;

	// 选择器链路（与 answerVideoQuiz 一致）
	const submit = doc.querySelector<HTMLElement>('#video .ans-videoquiz #videoquiz-submit');
	check('submit 选择器命中', !!submit);
	const root = submit?.closest<HTMLElement>('.ans-videoquiz');
	check('root 命中', !!root);
	if (!root) continue;

	const options = Array.from(root.querySelectorAll<HTMLLabelElement>('.ans-videoquiz-opt label'));
	const inputs = options.map((o) => o.control);
	check(`选项数量=${c.expectOptions}`, options.length === c.expectOptions, options.length);
	check(
		'label.control 全部命中 input',
		inputs.every((i) => i?.tagName === 'INPUT')
	);
	check(`题型=${c.expectType}`, inputs[0]?.getAttribute('type') === c.expectType, inputs[0]?.getAttribute('type'));

	// 新实现：精确 .tkItem_title 提取
	const titleElement = root.querySelector<HTMLElement>('.tkItem_title');
	check('.tkItem_title 存在', !!titleElement);
	const title = extractTextWithImages(titleElement!);
	check('题干精确匹配', title.text.trim() === c.expectTitle, JSON.stringify(title.text));
	check('题干不含操作区噪声', !/提交中|继续|回答正确|回答错误|回看/.test(title.text), JSON.stringify(title.text));

	// 提交后状态元素（handleVideoQuizResult 依赖）
	for (const id of ['videoquiz-continue', 'spanHas', 'spanNot', 'spanNotBack']) {
		check(`结果状态元素 #${id} 存在`, !!doc.getElementById(id));
	}
}

console.log(`\n==== ${failures === 0 ? '全部通过' : failures + ' 项失败'} ====`);
process.exit(failures === 0 ? 0 : 1);
