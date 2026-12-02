import DOMPurify from 'dompurify';

/**
 * HTML 白名单消毒工具。
 *
 * 用于线上下发的消息文本（如 ocs-notices.json 的 message）：
 * 只允许简单的展示标签与属性，其余一律剥离（含 script/style/iframe、on* 事件属性），
 * href/src 由 DOMPurify 内置 URL 校验拦截 javascript: 等危险协议。
 */

/** 允许的标签（简单展示用途） */
const ALLOWED_TAGS = ['b', 'strong', 'i', 'em', 'a', 'p', 'br', 'img', 'video', 'source', 'span', 'code'];

/** 允许的属性（全局 on* 事件属性不在列，天然被剥离） */
const ALLOWED_ATTR = ['href', 'target', 'src', 'alt', 'title', 'controls', 'width', 'height', 'poster', 'type'];

/** 按白名单消毒 HTML 字符串，返回安全 innerHTML */
export function sanitizeHtml(html: string): string {
	return DOMPurify.sanitize(html, { ALLOWED_TAGS, ALLOWED_ATTR }) as string;
}
