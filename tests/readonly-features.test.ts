/** 第二版只读控件 schema、DOM、tooltip 与安全链接测试 */
import { h } from 'easy-us';
import { createReadonlyFeaturesView, validateReadonlyFeatures } from '../packages/scripts/src/utils/extra.features';
import { SearchInfosElement } from '../packages/scripts/src/elements/search.infos';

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

const link = { kind: 'link', url: 'https://example.com/docs' };
const rejected = [
	{ type: 'input', inputType: 'checkbox' },
	{ type: 'select', value: 'a', options: [] },
	{ type: 'button', label: 'request', action: { kind: 'request', url: '/action' } },
	{ type: 'button', label: 'modal', action: { kind: 'modal', content: 'x' } },
	{ type: 'button', label: 'copy', action: { kind: 'copy' } },
	{ type: 'text', text: '<b>x</b>', html: true }
];
assert('全部交互和 HTML 控件被拒绝', validateReadonlyFeatures(rejected, 'search-result').length === 0);

const htmlControls = [
	{ type: 'text', text: 'x', html: true },
	{ type: 'progress', value: 1, html: true },
	{ type: 'alert', level: 'info', text: 'x', html: true },
	{ type: 'button', label: 'x', href: 'https://example.com', html: true },
	{ type: 'divider', html: true },
	{ type: 'row', children: [{ type: 'text', text: 'x' }], html: true }
];
assert(
	'所有控件类型的 html:true 均整条拒绝',
	htmlControls.every((feature) => validateReadonlyFeatures([feature], 'search-result').length === 0)
);
assert(
	'合法控件混入白名单外字段时整条拒绝',
	validateReadonlyFeatures([{ type: 'text', text: 'x', request: { url: 'https://evil.example' } }], 'search-result')
		.length === 0
);
assert(
	'action 混入额外请求字段时整条拒绝',
	validateReadonlyFeatures(
		[{ type: 'button', label: 'x', action: { ...link, headers: { Authorization: 'x' } } }],
		'search-result'
	).length === 0
);
assert(
	'非法 placement 和按钮枚举被拒绝',
	validateReadonlyFeatures([{ type: 'text', text: 'x', placement: ['unknown'] }], 'search-result').length === 0 &&
		validateReadonlyFeatures([{ type: 'button', label: 'x', variant: 'evil', action: link }], 'search-result')
			.length === 0
);

const invalidLinks = ['javascript:alert(1)', 'data:text/html,x', 'file:///tmp/a', '/relative', 'not-a-url'];
assert(
	'危险协议、相对地址和非法 URL 被拒绝',
	invalidLinks.every(
		(url) => validateReadonlyFeatures([{ type: 'button', label: 'x', href: url }], 'search-result').length === 0
	)
);
assert(
	'非法 action 即使存在 href 也不放行',
	validateReadonlyFeatures(
		[{ type: 'button', label: 'x', href: 'https://example.com', action: { kind: 'copy' } }],
		'search-result'
	).length === 0
);

const defaults = validateReadonlyFeatures([{ type: 'button', label: '默认', action: link }], 'search-result')[0] as any;
assert(
	'按钮默认 secondary/small/square',
	defaults.variant === 'secondary' && defaults.size === 'small' && defaults.shape === 'square'
);
const primary = validateReadonlyFeatures(
	[{ type: 'button', label: '主要', variant: 'primary', size: 'large', shape: 'round', action: link }],
	'search-result'
)[0] as any;
assert(
	'primary/large/round 被保留',
	primary.variant === 'primary' && primary.size === 'large' && primary.shape === 'round'
);

const warnings: string[] = [];
const valid = validateReadonlyFeatures(
	[
		{ type: 'text', text: '文本', tooltip: 'text tip' },
		{ type: 'progress', value: 1, tooltip: 'progress tip' },
		{ type: 'alert', level: 'info', text: '提示', tooltip: 'alert tip' },
		{ type: 'button', label: '链接', action: link, tooltip: 'button tip' },
		{ type: 'divider', text: '分组标题', tooltip: 'divider tip' },
		{ type: 'row', children: [{ type: 'text', text: '子项' }], tooltip: 'row tip' }
	],
	'answerer-list',
	(reason) => warnings.push(reason)
);
assert('六种只读控件全部通过', valid.length === 6, JSON.stringify(warnings));
assert(
	'全部控件 tooltip 均保留',
	valid.every((feature) => !!feature.tooltip)
);
assert('divider 保留居中文本', valid[4].type === 'divider' && valid[4].text === '分组标题');

const configView = createReadonlyFeaturesView({ placement: 'answerer-list' });
configView.update(valid);
document.body.append(configView.body);
assert('配置弹窗根元素使用 gui-extra-boddy', configView.body.classList.contains('gui-extra-boddy'));
assert(
	'配置弹窗子控件统一使用 gui-extra 前缀',
	!!configView.body.querySelector('.gui-extra-row') &&
		!!configView.body.querySelector('.gui-extra-btn') &&
		!!configView.body.querySelector('.gui-extra-divider-text')
);
assert('配置弹窗不包含 search-extra 类名', !configView.body.querySelector('[class*="search-extra-"]'));
configView.body.remove();

assert(
	'tooltip 超过 200 字符时整条拒绝',
	validateReadonlyFeatures([{ type: 'text', text: 'x', tooltip: 'x'.repeat(201) }], 'search-result').length === 0
);
assert(
	'非有限进度被拒绝',
	validateReadonlyFeatures([{ type: 'progress', value: Infinity }], 'search-result').length === 0
);
assert(
	'嵌套 row 在统一校验中被拒绝',
	validateReadonlyFeatures(
		[{ type: 'row', children: [{ type: 'row', children: [{ type: 'text', text: 'x' }] }] }],
		'search-result'
	).length === 0
);
const nestedWarnings: string[] = [];
validateReadonlyFeatures(
	[{ type: 'row', children: [{ type: 'text', text: '合法子项' }, { type: 'divider' }] }],
	'search-result',
	(reason) => nestedWarnings.push(reason)
);
assert('row 中非法子项会产生可见警告', nestedWarnings.length > 0);

const topWarnings: string[] = [];
validateReadonlyFeatures(
	Array.from({ length: 11 }, () => ({ type: 'text', text: 'x' })),
	'search-result',
	(reason) => topWarnings.push(reason)
);
assert(
	'顶层超过 10 项产生警告',
	topWarnings.some((reason) => reason.includes('最多'))
);

const totalWarnings: string[] = [];
const rows = Array.from({ length: 6 }, () => ({
	type: 'row',
	children: Array.from({ length: 10 }, () => ({ type: 'text', text: 'x' }))
}));
const budgetResult = validateReadonlyFeatures(rows, 'search-result', (reason) => totalWarnings.push(reason));
const total = budgetResult.reduce(
	(count, feature) => count + (feature.type === 'row' ? feature.children.length : 0),
	budgetResult.length
);
assert('row 与 children 共享 50 节点总预算', total === 50, String(total));
assert(
	'总节点超限产生警告',
	totalWarnings.some((reason) => reason.includes('50'))
);

const view = createReadonlyFeaturesView({ placement: 'search-result' });
document.body.append(view.body);
view.update([
	{ type: 'text', text: '<img id="readonly-xss" src=x>', tooltip: '<img src=x onerror=alert(1)>' },
	{ type: 'button', label: '默认链接', action: link },
	{ type: 'button', label: '主要链接', variant: 'primary', action: link },
	{
		type: 'button',
		label: 'href 优先',
		href: 'https://example.com/href',
		action: { kind: 'link', url: 'https://example.com/action' }
	}
]);
assert('文本不进入 HTML 渲染路径', !document.querySelector('#readonly-xss'));
const tooltipTarget = view.body.children[0] as HTMLElement;
assert('tooltip 通过 data-title 安全转义', !!tooltipTarget.dataset.title?.includes('&lt;img'));
const defaultLink = view.body.children[1] as HTMLAnchorElement;
assert(
	'默认链接使用 secondary/small/square',
	defaultLink.classList.contains('secondary') &&
		defaultLink.classList.contains('small') &&
		defaultLink.classList.contains('square')
);
assert('链接使用安全新窗口属性', defaultLink.target === '_blank' && defaultLink.rel === 'noopener noreferrer');
assert('primary 外观类生效', (view.body.children[2] as HTMLElement).classList.contains('primary'));
assert(
	'href 与 action.link 统一为原生锚点且 href 优先',
	(view.body.children[3] as HTMLAnchorElement).href === 'https://example.com/href'
);

view.update([{ type: 'divider', text: '<img id="divider-xss" src=x>' }]);
assert(
	'divider 使用带文本的居中布局',
	view.body.querySelector('.search-extra-divider.with-text .search-extra-divider-text') !== null
);
assert('divider 文本不进入 HTML 渲染路径', !view.body.querySelector('#divider-xss'));

view.update([{ type: 'button', label: '禁用', disabled: true, href: 'https://example.com/disabled' }]);
const disabledLink = view.body.querySelector('a')!;
const event = new MouseEvent('click', { cancelable: true });
disabledLink.onclick!(event);
assert(
	'disabled 链接阻止导航并设置无障碍状态',
	event.defaultPrevented && disabledLink.getAttribute('aria-disabled') === 'true' && disabledLink.tabIndex === -1
);

view.update(rejected);
assert(
	'恶意交互输入不产生 input/select 或可执行控件',
	!view.body.querySelector('input,select') && !view.body.querySelector('a,button')
);
assert('非法当前协议显示通用校验警告', view.body.querySelector('.search-extra-warnings') !== null);
view.body.remove();

let settingsOpened = 0;
const searchInfos = h(SearchInfosElement, {
	infos: [{ name: '题库', results: [], homepage: 'https://example.com', icon: 'https://example.com/icon.png' }],
	question: '题目',
	options: [],
	type: 'single',
	onOpenAnswererSettings: () => settingsOpened++
});
document.body.append(searchInfos);
// 旧 browser-env 不会自动触发自定义元素生命周期，显式执行挂载逻辑。
SearchInfosElement.prototype.connectedCallback.call(searchInfos);
const settingsButton = searchInfos.querySelector<HTMLElement>('.search-info-settings');
assert('无 extra 的普通搜索不显示协议警告', !searchInfos.querySelector('.search-extra-warnings'));
assert('搜索结果卡片显示题库设置快捷入口', !!settingsButton);
settingsButton!.onclick!(new MouseEvent('click', { cancelable: true }));
assert('设置按钮调用注入的配置弹窗入口', settingsOpened === 1);
const searchIcon = searchInfos.querySelector<HTMLImageElement>('.search-info-answerer-icon-img');
assert(
	'搜索结果图片图标限制为 16×16',
	searchIcon?.getAttribute('width') === '16' && searchIcon.getAttribute('height') === '16'
);
searchIcon!.dispatchEvent(new window.Event('error'));
assert(
	'搜索图片加载失败时回退 emoji',
	!searchInfos.querySelector('.search-info-answerer-icon-img') &&
		(searchInfos.querySelector('.search-info-answerer-icon') as HTMLElement)?.textContent === '🏠'
);
searchInfos.remove();

// 使用 OCS 本地协议 fixture，避免测试依赖服务端仓库的目录结构和生成器实现。
const serverListFixture = [
	{ type: 'divider', text: '题库信息' },
	{ type: 'text', text: 'AI 设置：已开启' },
	{ type: 'text', text: '模型：doubao-seed-2-0-lite' },
	{
		type: 'button',
		label: '修改AI设置',
		action: { kind: 'link', url: 'https://example.com/user/dashboard' }
	},
	{
		type: 'button',
		label: '个人中心',
		action: { kind: 'link', url: 'https://example.com/user' }
	}
];
const serverListValidated = validateReadonlyFeatures(serverListFixture, 'answerer-list');
assert('本地题库列表协议 fixture 通过只读合约', serverListValidated.length === serverListFixture.length);
assert(
	'AI 设置协议只包含文本和安全链接',
	JSON.stringify(serverListFixture).includes('已开启') &&
		JSON.stringify(serverListFixture).includes('修改AI设置') &&
		!JSON.stringify(serverListFixture).includes('"input"') &&
		!JSON.stringify(serverListFixture).includes('"select"')
);
const recordId = '12345678-abcd-4abc-9abc-1234567890ab';
const serverSearchFixture = [
	{
		type: 'row',
		gap: 12,
		children: [
			{ type: 'text', label: '题库剩余积分：', text: '12,345' },
			{
				type: 'button',
				label: '点击充值',
				action: { kind: 'link', url: 'https://example.com/shop' }
			},
			{
				type: 'button',
				label: '个人中心',
				action: { kind: 'link', url: 'https://example.com/user' }
			},
			{
				type: 'button',
				label: '错题反馈',
				action: {
					kind: 'link',
					url: `https://example.com/user/question-feedback?record_id=${encodeURIComponent(recordId)}`
				}
			}
		]
	}
];
const serverSearchValidated = validateReadonlyFeatures(serverSearchFixture, 'search-result');
assert('本地搜题协议 fixture 通过只读合约', serverSearchValidated.length === serverSearchFixture.length);
assert(
	'反馈链接携带记录 ID 且不包含 token',
	JSON.stringify(serverSearchFixture).includes(encodeURIComponent(recordId)) &&
		!JSON.stringify(serverSearchFixture).includes('token')
);

const originalFetch = globalThis.fetch;
const originalGm = (globalThis as any).GM_xmlhttpRequest;
let businessRequests = 0;
try {
	(globalThis as any).fetch = () => {
		businessRequests++;
		return Promise.reject(new Error('测试禁止业务请求'));
	};
	(globalThis as any).GM_xmlhttpRequest = () => {
		businessRequests++;
	};
	view.update([
		...rejected,
		{ type: 'row', children: rejected },
		{ type: 'button', label: '旧请求', action: { kind: 'request', url: 'https://example.com/action' } }
	]);
	const clickable = view.body.querySelectorAll<HTMLElement>('a,button,input,select,[role="button"]');
	clickable.forEach((element) => element.dispatchEvent(new MouseEvent('click', { cancelable: true })));
	assert('旧响应及 row 内恶意控件点击后业务请求为 0', businessRequests === 0);
	assert('旧响应及 row 内恶意控件不产生交互 DOM', clickable.length === 0);
} finally {
	(globalThis as any).fetch = originalFetch;
	(globalThis as any).GM_xmlhttpRequest = originalGm;
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
