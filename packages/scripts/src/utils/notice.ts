import { $store, h } from 'easy-us';
import { request } from '@ocsjs/core';
import { $modalq } from './modal-queue';
import { parseJsonc } from './json';
import { sanitizeHtml } from './html';

/**
 * 在线通知（按界面弹窗）
 *
 * 背景：网课平台界面更新频繁，元素变动可能直接导致脚本失效。
 * 本模块从线上拉取极简格式的通知数据（[{ matches, message }]，matches 为 URL 正则数组，缺省/空数组 = 全局），
 * 命中当前界面时通过 $modalq 低优先级弹窗展示，方便开发人员按界面下发不同的实时通知。
 *
 * 不再提示：用 $store 的 tab 级存储（setTab/getTab）记录已展示的 message——
 * 同一标签页刷新不重复弹，关闭标签页再打开重新弹。不做跨会话持久化，线上删除条目即彻底消失。
 *
 * 方案文档：.codebuddy/plans/page-notice-plan.md
 */

export interface Notice {
	/** URL 匹配规则列表（字符串正则），任一命中即展示；缺省或空数组 = 全局所有页面 */
	matches?: string[];
	/** 消息文本，弹窗正文直接展示 */
	message: string;
}

export const NOTICE_URL = 'https://cdn.ocsjs.com/api/ocs-notices.json';

/** tab 存储 key 前缀 */
const SHOWN_KEY_PREFIX = 'background.notice.shown.';

/** message 的简单散列（不依赖可能被页面污染的 API），用于 tab 存储 key */
function hashKey(message: string): string {
	let hash = 0;
	for (let i = 0; i < message.length; i++) {
		hash = (hash * 31 + message.charCodeAt(i)) >>> 0;
	}
	return SHOWN_KEY_PREFIX + hash.toString(36);
}

/** 拉取线上通知，超时/失败/非法数据返回 null 并 console.warn，绝不抛错阻断页面 */
export async function fetchNotices(timeout = 5000): Promise<Notice[] | null> {
	try {
		// 按文本拉取并手动解析：线上文件允许写注释，需先剥离注释再 JSON.parse
		const text = await Promise.race<string>([
			request(NOTICE_URL + '?t=' + Date.now(), {
				type: 'GM_xmlhttpRequest',
				responseType: 'text',
				method: 'get'
			}),
			// eslint 规则 promise/param-names 要求参数名为 resolve/reject（resolve 未使用但位于已用参数之前，不触发 unused 报错）
			new Promise((resolve, reject) => setTimeout(() => reject(new Error('timeout')), timeout))
		]);
		const data = parseJsonc(text);
		if (Array.isArray(data) === false) {
			console.warn('[OCS][notice] 通知数据格式非法（应为数组），已忽略：', data);
			return null;
		}
		return (data as Notice[]).filter((n) => n && typeof n.message === 'string' && n.message.length > 0);
	} catch (err) {
		console.warn('[OCS][notice] 拉取通知失败：', err);
		return null;
	}
}

/** 按当前 URL 过滤命中通知（matches 缺省/空数组视为全局命中，非法正则逐条跳过） */
export function matchNotices(notices: Notice[], url: string): Notice[] {
	return notices.filter((n) => {
		const matches = n.matches;
		// Array.isArray 的否定形式无法收窄 undefined，分开判断
		if (!Array.isArray(matches)) {
			return true;
		}
		if (matches.length === 0) {
			return true;
		}
		return matches.some((m) => {
			try {
				return new RegExp(m).test(url);
			} catch (err) {
				console.warn('[OCS][notice] 非法匹配规则已跳过：', m, err);
				return false;
			}
		});
	});
}

/**
 * 展示命中通知（$modalq，priority=1）。
 * 展示前用 tab 存储过滤已展示过的 message；弹出后 setTab 记录，实现"刷新不重复、关页重开重新弹"。
 */
export async function showNotices(notices: Notice[]): Promise<void> {
	if (notices.length === 0) {
		return;
	}

	/** 过滤本标签页已展示过的通知 */
	const unshown: Notice[] = [];
	for (const n of notices) {
		try {
			const shown = await $store.getTab(hashKey(n.message));
			if (shown !== n.message) {
				unshown.push(n);
			}
		} catch (err) {
			// tab 存储读取失败时照常展示，宁多弹不漏弹
			unshown.push(n);
		}
	}
	if (unshown.length === 0) {
		return;
	}

	$modalq.alert(
		{
			title: '📢 通知',
			width: 480,
			// 禁止点击遮罩关闭，必须手动确认已读
			maskCloseable: false,
			// 每条消息用 ul > li 区分；message 支持简单 HTML 白名单标签（b/a/p/br/img/video 等），
			// 经 sanitizeHtml 消毒后写入 innerHTML，防注入
			content: h(
				'ul',
				{ style: { margin: '0px', paddingLeft: '20px' } },
				unshown.map((n) => {
					const li = h('li', {
						style: { marginBottom: '8px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }
					});
					li.innerHTML = sanitizeHtml(n.message);
					// 视频/图片默认铺满弹窗宽度且限制在弹窗区域内（max-width 100%、高度自适应），防止溢出
					for (const media of Array.from(li.querySelectorAll<HTMLVideoElement | HTMLImageElement>('video, img'))) {
						media.style.maxWidth = '100%';
						media.style.width = '100%';
						media.style.height = 'auto';
						media.style.display = 'block';
						if (media instanceof HTMLVideoElement) {
							// 线上配置不强制写 controls，此处统一补上保证可控制播放
							media.setAttribute('controls', '');
						}
					}
					return li;
				})
			)
		},
		{ id: 'online-notice', priority: 1, maxDuration: 60 }
	);

	/** 弹出后记录 tab 存储（notify:false 避免触发跨 frame 监听） */
	for (const n of unshown) {
		try {
			await $store.setTab(hashKey(n.message), n.message, { notify: false });
		} catch (err) {
			// 记录失败仅影响重复展示，忽略
		}
	}
}
