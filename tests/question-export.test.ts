// pnpm exec tsx --import ./tests/setup-browser-env.ts --test tests/question-export.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommonProject, type WorkResult } from '../packages/scripts/src';
import { simplifyWorkResult } from '../packages/scripts/src/utils/work';
import { collectQuestions, formatQuestions } from '../packages/scripts/src/utils/question-export';

function result(enabled: boolean, type: 'single' | 'completion' = 'single') {
	const root = document.createElement('div');
	root.innerHTML = `<p>看图作答<img src="https://img.example/q"></p>
		<div>甲<br>乙</div><div><img src="https://img.example/o.png"><img src="https://img.example/q"></div>`;
	const work: WorkResult<{}> = {
		requested: true,
		resolved: true,
		ctx: {
			root,
			type,
			elements: { title: [root.querySelector('p')!], options: Array.from(root.querySelectorAll('div')) },
			searchInfos: [
				{
					name: '模拟题库',
					homepage: 'https://private.example/',
					error: 'private error',
					results: ['甲', '甲', '  ', '乙'].map((answer) => ({
						question: '相似题',
						answer,
						extra_data: { token: 'private' }
					}))
				}
			]
		}
	};
	const settings = CommonProject.scripts.settings;
	settings.cfg.enableQuestionExport = enabled;
	return simplifyWorkResult(work, () => '看图<br>作答');
}

test('默认关闭，未开启时不采集选项也不导出历史结果', () => {
	assert.equal(CommonProject.scripts.settings.configs.enableQuestionExport.defaultValue, false);
	const item = result(false);
	assert.equal('exportData' in item, false);
	assert.deepEqual(collectQuestions([item]), []);
	assert.deepEqual(item.searchInfos, result(true).searchInfos);
});

test('JSON 保留选项顺序和图片地址，候选答案去重且不包含题库元数据', () => {
	const item = result(true);
	item.exportData!.platform = '超星学习通';
	const output = formatQuestions(collectQuestions([item]), 'json');
	assert.deepEqual(JSON.parse(output), [
		{
			question: '看图\n作答',
			type: 'single',
			options: ['甲\n乙', 'https://img.example/o.png  https://img.example/q'],
			answers: ['甲', '乙'],
			platform: '超星学习通',
			images: ['https://img.example/q', 'https://img.example/o.png']
		}
	]);
});

test('保留没有答案的题目，忽略空占位和填空题输入内容', () => {
	const item = result(true, 'completion');
	item.searchInfos = [];
	const questions = collectQuestions([{ ...item, exportData: undefined, question: '' }, item]);
	assert.equal(questions.length, 1);
	assert.deepEqual(questions[0].answers, []);
	assert.deepEqual(questions[0].options, []);
});

test('CSV 包含 UTF-8 BOM，正确转义逗号、引号、换行和公式前缀', () => {
	const item = result(true);
	item.question = ' =2+3,"题目"\n第二行';
	item.exportData!.options = ['@abc', '乙'];
	item.searchInfos[0].results = [['', '-1', {}]];
	const output = formatQuestions(collectQuestions([item]), 'csv');
	assert.ok(output.startsWith('\uFEFF"题干"'));
	assert.ok(output.includes(`\r\n"' =2+3,""题目""\n第二行","single","'@abc\n乙","'-1"`));
	assert.equal(JSON.parse(formatQuestions(collectQuestions([item]), 'json'))[0].question, item.question);
});
