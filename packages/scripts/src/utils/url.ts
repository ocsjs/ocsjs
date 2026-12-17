/** 解析安全的绝对 HTTP/HTTPS URL；无效、凭据内嵌或危险协议一律拒绝。 */
export function parseSafeHttpUrl(raw: unknown): URL | undefined {
	if (typeof raw !== 'string') return undefined;
	const value = raw.trim();
	const hasControlCharacters = Array.from(value).some((char) => {
		const code = char.charCodeAt(0);
		return code <= 0x1f || code === 0x7f;
	});
	if (!value || value.length > 2048 || hasControlCharacters) return undefined;
	try {
		const url = new URL(value);
		if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return undefined;
		return url;
	} catch {
		return undefined;
	}
}
