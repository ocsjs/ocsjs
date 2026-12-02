/**
 * JSON 工具：JSONC（带注释 JSON）解析支持。
 *
 * 线上配置文件（ocs-notices.json / ocs-version.json 等）允许开发人员写注释，
 * 客户端按文本拉取后先剥离注释再 JSON.parse。
 */

/**
 * 剥离 JSON 文本中的注释（// 行注释、/* 块注释），字符串字面量内的 // 或 /* 不受影响。
 */
export function stripJsonComments(text: string): string {
	let result = '';
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inString) {
			result += ch;
			if (ch === '\\' && i + 1 < text.length) {
				result += text[++i];
			} else if (ch === '"') {
				inString = false;
			}
		} else if (ch === '"') {
			inString = true;
			result += ch;
		} else if (ch === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\n') {
				i++;
			}
			result += '\n';
			i--;
		} else if (ch === '/' && text[i + 1] === '*') {
			i += 2;
			while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
				i++;
			}
			i++;
		} else {
			result += ch;
		}
	}
	return result;
}

/** 解析允许注释的 JSON 文本（JSONC），解析失败时抛出原始 SyntaxError */
export function parseJsonc<T = any>(text: string): T {
	return JSON.parse(stripJsonComments(text));
}
