import { $ } from '../../utils/common';

/**
 * 发起请求
 * @param url 请求地址
 * @param opts 请求参数
 */
export function request<T extends 'json' | 'text'>(
	url: string,
	opts: {
		type: 'fetch' | 'GM_xmlhttpRequest';
		method?: 'get' | 'post' | 'head';
		responseType?: T;
		headers?: Record<string, string>;
		data?: Record<string, any>;
		/**
		 * 状态探测场景：收到任何 HTTP 状态码都不 reject，
		 * 统一 resolve `{ status: number, responseText: string }`（仅网络错误才 reject）。
		 * 不传时保持原行为（GM 分支仅 200 resolve，fetch 分支不校验状态码）。
		 */
		anyStatus?: boolean;
		/** 请求超时毫秒数；fetch 使用 AbortController，GM 使用原生 timeout。 */
		timeout?: number;
	}
): Promise<T extends 'json' ? any : string> {
	return new Promise((resolve, reject) => {
		try {
			const { responseType = 'json', method = 'get', type = 'fetch', data = {}, headers = {} } = opts || {};
			const env = $.isInBrowser() ? 'browser' : 'node';

			if (type === 'GM_xmlhttpRequest' && env === 'browser') {
				if (typeof GM_xmlhttpRequest !== 'undefined') {
					const contentType = headers['Content-Type'] || headers['content-type'];
					const requestData =
						contentType === 'application/x-www-form-urlencoded'
							? new URLSearchParams(data).toString()
							: Object.keys(data).length
							? JSON.stringify(data)
							: undefined;
					// eslint-disable-next-line no-undef
					GM_xmlhttpRequest({
						url,
						method: method.toUpperCase() as 'GET' | 'HEAD' | 'POST',
						data: requestData,
						headers: Object.keys(headers).length ? headers : undefined,
						responseType: responseType === 'json' ? 'json' : undefined,
						timeout: opts.timeout,
						onload: (response) => {
							if (opts.anyStatus) {
								resolve({
									status: response.status,
									responseText: response.responseText || '',
									finalUrl: response.finalUrl || url
								} as any);
								return;
							}
							if (response.status === 200) {
								if (responseType === 'json') {
									try {
										resolve(JSON.parse(response.responseText));
									} catch (error) {
										reject(error);
									}
								} else {
									resolve(response.responseText || '');
								}
							} else {
								reject(response.responseText);
							}
						},
						onerror: (err) => {
							console.error('GM_xmlhttpRequest error', err);
							reject(err);
						},
						ontimeout: () => reject(new Error('请求超时'))
					});
				} else {
					reject(new Error('GM_xmlhttpRequest is not defined'));
				}
			} else {
				const fet: typeof fetch = env === 'node' ? require('node-fetch').default : fetch;
				const controller = opts.timeout && opts.timeout > 0 ? new AbortController() : undefined;
				let timedOut = false;
				const timer = controller
					? setTimeout(() => {
							timedOut = true;
							controller.abort();
					  }, opts.timeout)
					: undefined;

				fet(url, {
					body: method === 'post' ? JSON.stringify(data) : undefined,
					method,
					headers,
					signal: controller?.signal
				})
					.then(async (response) => {
						if (opts.anyStatus) {
							const text = await response.text();
							resolve({ status: response.status, responseText: text, finalUrl: response.url || url } as any);
							return;
						}
						if (responseType === 'json') {
							resolve(await response.json());
						} else {
							resolve(await response.text());
						}
					})
					.catch((error) => {
						reject(new Error(timedOut ? '请求超时' : error));
					})
					.finally(() => {
						if (timer) clearTimeout(timer);
					});
			}
		} catch (error) {
			reject(error);
		}
	});
}
