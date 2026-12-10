/**
 * 极简 Markdown 渲染器。
 *
 * 仅用于渲染项目自身下发的更新日志（CHANGELOG），格式可控，因此只实现常用子集：
 * 标题(#~####)、无序/有序列表、粗体、斜体、行内代码、链接、段落与换行。
 *
 * 安全性设计（替代原 marked + DOMPurify 组合）：
 * 1. 源文本中的 HTML 一律转义，渲染器只生成固定的安全标签（h/p/li/a/code/strong/em/br）
 * 2. 链接协议白名单：仅 http(s)/mailto，其余（如 javascript:）直接丢弃 href
 * 3. 链接统一新窗口打开并禁止携带 opener 引用
 */

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** 仅允许 http/https/mailto 链接，其余协议返回 undefined */
function safeUrl(url: string): string | undefined {
	const trimmed = url.trim();
	if (/^(https?:|mailto:)/i.test(trimmed)) {
		return trimmed;
	}
	return undefined;
}

/** 行内语法：代码 > 链接 > 粗体 > 斜体（输入已转义，输出仍安全） */
function renderInline(text: string): string {
	let out = text;
	// 行内代码（代码内容不再解析其他语法）
	out = out.replace(/`([^`]+)`/g, (_m, code) => `<code>${code}</code>`);
	// 链接 [text](url)（text 已在入口处转义）
	out = out.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, label, url) => {
		const safe = safeUrl(url);
		if (!safe) {
			return label;
		}
		return `<a href="${encodeURI(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
	});
	// 粗体 **text**
	out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
	// 斜体 *text*
	out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
	return out;
}

/**
 * 渲染 markdown 为安全的 HTML
 */
export function markdown(md: string): string {
	const lines = md.split(/\r?\n/);
	const html: string[] = [];
	/** 当前列表上下文：ul / ol / 无 */
	let listType: 'ul' | 'ol' | '' = '';

	const closeList = () => {
		if (listType) {
			html.push(`</${listType}>`);
			listType = '';
		}
	};

	for (const rawLine of lines) {
		const line = rawLine.trimEnd();
		const heading = line.match(/^(#{1,4})\s+(.*)$/);
		const ulItem = line.match(/^[-*]\s+(.*)$/);
		const olItem = line.match(/^\d+\.\s+(.*)$/);

		if (heading) {
			closeList();
			const level = heading[1].length;
			html.push(`<h${level}>${renderInline(escapeHtml(heading[2]))}</h${level}>`);
		} else if (ulItem) {
			if (listType !== 'ul') {
				closeList();
				html.push('<ul>');
				listType = 'ul';
			}
			html.push(`<li>${renderInline(escapeHtml(ulItem[1]))}</li>`);
		} else if (olItem) {
			if (listType !== 'ol') {
				closeList();
				html.push('<ol>');
				listType = 'ol';
			}
			html.push(`<li>${renderInline(escapeHtml(olItem[1]))}</li>`);
		} else if (line === '') {
			closeList();
		} else {
			closeList();
			html.push(`<p>${renderInline(escapeHtml(line))}</p>`);
		}
	}
	closeList();

	return html.join('\n');
}
