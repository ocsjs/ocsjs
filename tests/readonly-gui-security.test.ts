/** 第二版只读 GUI 网络安全与题库启停生命周期测试 */
import { $gm, $modal } from 'easy-us';
import { fetchAnswererGui } from '../packages/scripts/src/utils/extra.features';
import { createAnswererWrapperList } from '../packages/scripts/src/utils/ui';
import type { AnswererWrapper } from '../packages/core/src/core/answer-wrapper/interface';

let passed = 0;
let failed = 0;
function assert(name: string, condition: boolean, detail?: string) {
	if (condition) {
		passed++;
		console.log('  PASS ' + name);
	} else {
		failed++;
		console.log('  FAIL ' + name + (detail ? ' | ' + detail : ''));
	}
}
async function rejects(name: string, promise: Promise<unknown>) {
	try {
		await promise;
		assert(name, false);
	} catch {
		assert(name, true);
	}
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const item: AnswererWrapper = {
	name: '测试题库',
	url: 'https://api.example.com/query',
	gui: 'https://api.example.com/gui.json',
	homepage: 'https://api.example.com',
	icon: 'https://api.example.com/icon.png',
	method: 'get',
	type: 'GM_xmlhttpRequest',
	headers: {
		Authorization: 'secret',
		Cookie: 'session=secret',
		'X-Auth': 'x-auth-secret',
		JWT: 'jwt-secret',
		Session: 'session-secret',
		Accept: 'application/json'
	},
	data: {}
};

async function main() {
	let requests: any[] = [];
	(globalThis as any).GM_xmlhttpRequest = (options: any) => requests.push(options);

	await rejects('跨源 GUI 在请求前拒绝', fetchAnswererGui({ ...item, gui: 'https://evil.example.com/gui.json' }));
	assert('跨源 GUI request 调用次数为 0', requests.length === 0);
	await rejects('非法 GUI 协议被拒绝', fetchAnswererGui({ ...item, gui: 'javascript:alert(1)' }));
	assert('非法 GUI 协议 request 调用次数为 0', requests.length === 0);

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		requests.push(options);
		options.onload({
			status: 200,
			responseText: JSON.stringify({ features: [{ type: 'text', text: '只读' }] }),
			finalUrl: options.url
		});
	};
	const data = await fetchAnswererGui(item);
	assert('同源 GUI 正常返回', data.url === item.gui && Array.isArray(data.features));
	const validRequest = requests.at(-1);
	assert('GUI 使用 15 秒原生超时', validRequest.timeout === 15_000);
	assert(
		'GUI 不复制敏感 headers',
		validRequest.headers.Authorization === undefined && validRequest.headers.Cookie === undefined
	);
	assert(
		'GUI 仅使用固定安全 Accept',
		validRequest.headers.Accept === 'application/json' && Object.keys(validRequest.headers).length === 1
	);
	assert(
		'X-Auth/JWT/Session 均不会进入 GUI 请求',
		['X-Auth', 'JWT', 'Session'].every((key) => validRequest.headers[key] === undefined)
	);

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({
			status: 200,
			responseText: '{"features":[]}',
			finalUrl: 'https://api.example.com/redirected/final-gui'
		});
	};
	const redirected = await fetchAnswererGui(item);
	assert('同源重定向后返回最终 URL', redirected.url === 'https://api.example.com/redirected/final-gui');

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 200, responseText: '{"features":[]}', finalUrl: 'https://evil.example.com/gui.json' });
	};
	await rejects('finalUrl 跨源响应被拒绝', fetchAnswererGui(item));

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 500, responseText: '{"features":[]}', finalUrl: options.url });
	};
	await rejects('非 2xx GUI 响应被拒绝', fetchAnswererGui(item));

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 200, responseText: 'not-json', finalUrl: options.url });
	};
	await rejects('非法 JSON 被拒绝', fetchAnswererGui(item));

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 200, responseText: '{}', finalUrl: options.url });
	};
	await rejects('缺少 features 数组被拒绝', fetchAnswererGui(item));

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 200, responseText: '{"features":[],"actions":[]}', finalUrl: options.url });
	};
	await rejects('响应级 actions 被拒绝', fetchAnswererGui(item));

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({
			status: 200,
			responseText: JSON.stringify({ features: [], padding: '界'.repeat(400_000) }),
			finalUrl: options.url
		});
	};
	await rejects('按 UTF-8 字节执行 1MB 限制', fetchAnswererGui(item));

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 200, responseText: 'x'.repeat(1_000_001), finalUrl: options.url });
	};
	await rejects('超过 1MB 的 GUI 响应被拒绝', fetchAnswererGui(item));

	const originalIsInGMContext = $gm.isInGMContext;
	($gm as any).isInGMContext = () => false;
	let disabled = true;
	let pending: any;
	requests = [];
	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		requests.push(options);
		pending = options;
	};
	const handlers = {
		isDisabled: () => disabled,
		onToggle: (_name: string, value: boolean) => {
			disabled = value;
		}
	};
	const card = createAnswererWrapperList(
		[
			{
				...item,
				headers: { Authorization: 'secret', 'X-Auth': 'x-secret', JWT: 'jwt-secret', Session: 'session-secret' },
				homepage: 'javascript:alert(1)'
			}
		],
		handlers
	)[0];
	document.body.append(card);
	assert('初始 disabled 不请求 GUI', requests.length === 0);
	assert('配置 GUI 的卡片默认展开', card.classList.contains('expanded'));
	assert('卡片内容默认展示只读 GUI 区域', !!card.querySelector('.aw-gui-section'));
	assert('题库详情抽离为独立信息按钮', !!card.querySelector('.aw-gui-action') && !card.querySelector('.aw-card-rows'));
	const cardIcon = card.querySelector<HTMLImageElement>('.aw-card-icon-img');
	assert(
		'题库卡片图片图标限制为 16×16',
		cardIcon?.getAttribute('width') === '16' && cardIcon.getAttribute('height') === '16'
	);
	cardIcon!.dispatchEvent(new window.Event('error'));
	assert(
		'卡片图片加载失败时回退 emoji',
		!card.querySelector('.aw-card-icon-img') &&
			(card.querySelector('.aw-card-icon') as HTMLElement)?.textContent === '🏠'
	);
	const refresh = card.querySelector<HTMLButtonElement>('.aw-gui-refresh')!;
	const checkbox = card.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
	assert('disabled 时刷新按钮不可用', refresh.disabled);

	checkbox.checked = true;
	checkbox.onclick!(new MouseEvent('click', { cancelable: true }));
	assert('启用题库后发起一次 GUI 请求', requests.length === 1);
	assert('刷新按钮进入加载状态', refresh.disabled && refresh.innerText === '加载中…');
	checkbox.checked = false;
	checkbox.onclick!(new MouseEvent('click', { cancelable: true }));
	assert('停用后保持一次请求且刷新被禁用', requests.length === 1 && refresh.disabled);
	refresh.onclick!(new MouseEvent('click', { cancelable: true }));
	assert('disabled 手动刷新不会绕过零请求限制', requests.length === 1);
	pending.onload({
		status: 200,
		responseText: JSON.stringify({ features: [{ type: 'text', text: '不应显示' }] }),
		finalUrl: pending.url
	});
	await tick();
	await tick();
	assert('停用后旧响应不能恢复控件', !card.querySelector('.search-extra-text'));
	assert(
		'停用状态提示保留',
		(card.querySelector('.aw-gui-status') as HTMLElement).innerText.includes('启用后加载控件')
	);
	assert('homepage 危险协议不生成链接', !card.querySelector('a.aw-card-home'));
	const originalAlert = $modal.alert;
	let infoContent: HTMLElement | undefined;
	($modal as any).alert = (options: any) => {
		infoContent = options.content;
	};
	const infoButton = card.querySelectorAll<HTMLButtonElement>('.aw-gui-action')[1];
	infoButton.onclick!(new MouseEvent('click', { cancelable: true }));
	assert(
		'题库信息弹窗敏感 headers 默认脱敏',
		!!infoContent && !infoContent.innerHTML.includes('secret') && infoContent.innerHTML.includes('***')
	);
	assert(
		'X-Auth/JWT/Session 保留键名但隐藏原值',
		!!infoContent &&
			['Authorization', 'X-Auth', 'JWT', 'Session'].every((key) => infoContent!.innerHTML.includes(key)) &&
			!infoContent.innerHTML.includes('jwt-secret') &&
			!infoContent.innerHTML.includes('session-secret')
	);
	($modal as any).alert = originalAlert;

	($gm as any).isInGMContext = originalIsInGMContext;
	card.remove();
	console.log(`\n${passed} passed, ${failed} failed`);
	if (failed) process.exit(1);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
