// pnpm exec tsx --import ./tests/setup-browser-env.ts --test tests/cx-study.test.ts
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { $gm, $message, $modal } from 'easy-us';
import { $, BackgroundProject, CommonProject, CXProject } from '../packages/scripts/src';
import { study } from '../packages/scripts/src/projects/cx';

function fixture(t: TestContext, counts: string[], mode: 'job' | 'next' | 'manually' = 'job') {
	const messages: string[] = [];
	const jumps: number[] = [];
	const record = ({ content }: { content: string }) => messages.push(content);
	for (const key of ['info', 'success', 'warn'] as const) t.mock.method($message, key, record);
	t.mock.method($modal, 'alert', record);
	t.mock.method(CommonProject.scripts.settings.methods, 'notificationBySetting', () => {});
	t.mock.method(globalThis, 'setTimeout', (callback: () => void) => callback());
	t.mock.method($, 'sleep', async (ms: number) => {
		if (ms === 5000) onCheck?.();
	});
	let onCheck: (() => void) | undefined;
	BackgroundProject.scripts.console.cfg.logs = [];
	const opts = CXProject.scripts.study.cfg;
	opts.mode = mode;
	opts.backToFirstWhenFinish = false;

	document.body.innerHTML =
		counts
			.map(
				(n, i) => `
		<div class="posCatalog_select ${i === 0 ? 'posCatalog_active' : ''}">
			<span class="posCatalog_name" onclick="getTeacherAjax('c','k','${i}')"></span>
			<input class="jobUnfinishCount" value="${n}">
		</div>`
			)
			.join('') + '<input id="curCourseId"><input id="curChapterId"><input id="curClazzId">';
	document.querySelectorAll<HTMLElement>('.posCatalog_name').forEach((el, i) => {
		el.onclick = () => jumps.push(i);
		el.parentElement!.scrollIntoView = () => {};
	});
	Object.assign(window, { PCount: { next: () => jumps.push(1) } });
	Object.assign($gm.unsafeWindow, { document, attachments: [] });
	return {
		messages,
		jumps,
		run: (beforeCheck?: () => void) => {
			onCheck = beforeCheck;
			return study(opts);
		}
	};
}

for (const mode of ['job', 'next'] as const) {
	test(`${mode} 模式下章节仍有未完成任务，不报完成、不跳过`, async (t) => {
		const { messages, jumps, run } = fixture(t, ['1', '1'], mode);
		await run();
		assert.deepEqual(jumps, []);
		assert.match(messages.join(), /暂停自动跳转/);
		assert.doesNotMatch(messages.join(), /已完成/);
	});
}

test('目录缺失时，未识别的讨论任务也会暂停跳转', async (t) => {
	const { messages, jumps, run } = fixture(t, [], 'next');
	$gm.unsafeWindow.attachments = [{ job: true, jobid: 1, property: { mid: 'discussion' } }];
	const frame = document.createElement('iframe');
	frame.setAttribute('data', '{"jobid":1}');
	document.body.append(frame);
	await run();
	assert.deepEqual(jumps, []);
	assert.match(messages.join(), /讨论/);
});

test('章节尚有其他小节时可以继续下一节', async (t) => {
	const { jumps, run } = fixture(t, ['1'], 'next');
	document.body.insertAdjacentHTML('beforeend', '<ul class="prev_ul"><li class="active"></li><li></li></ul>');
	await run();
	assert.deepEqual(jumps, [1]);
});

test('当前章节完成时跳到后续未完成章节', async (t) => {
	const { jumps, run } = fixture(t, ['0', '0', '1']);
	await run();
	assert.deepEqual(jumps, [2]);
});

test('等待期间进度更新为零时，使用最新计数', async (t) => {
	const { jumps, run } = fixture(t, ['1', '1']);
	await run(() => {
		document.querySelector<HTMLInputElement>('.jobUnfinishCount')!.value = '0';
	});
	assert.deepEqual(jumps, [1]);
});

test('手动模式不报告完成也不跳转', async (t) => {
	const { messages, jumps, run } = fixture(t, ['1'], 'manually');
	await run();
	assert.deepEqual(jumps, []);
	assert.doesNotMatch(messages.join(), /已完成/);
});

test('目录计数无效时不能报告全部完成', async (t) => {
	const { messages, run } = fixture(t, ['0?']);
	await run();
	assert.doesNotMatch(messages.join(), /已完成/);
});

test('全部章节计数为零时仍报告完成', async (t) => {
	const { messages, run } = fixture(t, ['0']);
	await run();
	assert.match(messages.join(), /全部任务点已完成/);
});
