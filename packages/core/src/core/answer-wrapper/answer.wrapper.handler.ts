import { AnswererWrapper, SearchInformation, Result } from './interface';
import { request } from '../utils/request';
import { $ } from '../../utils';

export const AnswerWrapperHandlerConfig = {
	// 超时时间，单位毫秒
	timeout_seconds: 60
};

/**
 *
 * 默认题库配置解析器
 *
 * @example
 *
 * ```js
 *
 * // 假设有一个接口 : https://example.com/search?title=1+2,2+3
 * // 此接口返回 {code: 1, data: { answers: [3 , 5] , title:'1+2' }, msg:'成功'}
 *
 * defaultAnswerWrapperHandler({
 *      titleElements: Array.from(document.querySelector('.title'))
 * },
 * [
 *  // 可以有多个构造器，最终通过 answerPath 一起合并到一个列表并返回
 *  {
 *      url: 'https://example.com/search',
 *      method: 'get',
 *      answerPath: 'data.answers',
 *      data:{
 *          title: 'titleElements[0]' // 1+2,2+3
 *      }
 *  }
 * ]) // [3 , 5]
 *
 *
 * ```
 *
 * @param elements 题目元素
 * @param answererWrappers 题库配置器数组
 * @returns
 */
export async function defaultAnswerWrapperHandler(
	answererWrappers: AnswererWrapper[],
	// 上下文解析环境
	env: {
		title?: string;
		options?: string;
		type?: string;
		/**
		 * 图片题优化：base64 图片数组（顺序对应 [图片1]、[图片2]…）。
		 * 仅在开启图片题优化且题目/选项含图片时由 buildAnswererEnv 注入。
		 */
		images?: string[];
		/**
		 * 图片题优化：原题标题中图片 URL 替换为 [图片N] 占位符后的文本。
		 * 未注入时默认为空字符串。
		 */
		suggestion_title?: string;
		/**
		 * 图片题优化：原选项中图片 URL 替换为 [图片N] 占位符后的文本。
		 * 未注入时默认为空字符串。
		 */
		suggestion_options?: string;
		[x: string]: any;
	}
): Promise<SearchInformation[]> {
	const searchInfos: SearchInformation[] = [];
	const temp: AnswererWrapper[] = JSON.parse(JSON.stringify(answererWrappers));
	if (temp.length === 0) {
		throw new Error('题库配置不能为空，请配置后重新开始自动答题。');
	}

	// 上下文环境字段默认值：防止题库配置中 ${title} / ${options} / ${type} /
	// ${images} / ${suggestion_title} / ${suggestion_options} 等占位符因字段缺失
	// 被替换为 'undefined' 字面量。
	if (env.title === undefined) env.title = '';
	if (env.options === undefined) env.options = '';
	if (env.type === undefined) env.type = 'unknown';
	if (env.images === undefined) env.images = [];
	if (env.suggestion_title === undefined) env.suggestion_title = '';
	if (env.suggestion_options === undefined) env.suggestion_options = '';
	// 多线程请求
	await Promise.all(
		temp.map(async (wrapper) => {
			// 解构数据，并赋初始值
			const {
				name = '未知题库',
				homepage = '#',
				icon,
				method = 'get',
				type = 'fetch',
				contentType = 'json',
				responseType = 'json',
				headers = {},
				data: wrapperData = {},
				handler = 'return (res)=> [JSON.stringify(res), undefined]',
				handler_v2
			} = wrapper;
			// POST 请求若未显式提供 Content-Type，默认按 JSON 提交
			if (method.toLocaleLowerCase() === 'post') {
				if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
					headers['Content-Type'] = 'application/json';
				}
			}
			try {
				// 答案列表
				let results: Result[] = [];
				// 请求数据
				let requestData;
				// 请求地址
				let url: URL;
				if (method.toLocaleLowerCase() === 'get') {
					url = new URL(resolvePlaceHolder(wrapper.url, { encodeURI: true }));
					/**
					 * 如果 data 存在数据并且 method 为 get，则将 data 数据拼接到 url 上，覆盖原有的  url 同名参数
					 * data 参数的优先级高于 url 参数
					 */
					Object.keys(wrapperData).forEach((key) => {
						// searchParams.set 方法会自动编码，所以不需要 encodeURI: true
						url.searchParams.set(key, resolvePlaceHolder(wrapperData[key]));
					});
					// get 的请求数据为空
					requestData = {};
				} else if (method.toLocaleLowerCase() === 'post') {
					url = new URL(wrapper.url);
					// 构造请求数据
					const data: Record<string, string> = Object.create({});
					/** 构造一个请求数据 */
					Object.keys(wrapperData).forEach((key) => {
						// 如果存在字段解析器
						if (typeof (wrapperData as any)[key] === 'object' && Reflect.has((wrapperData as any)[key], 'handler')) {
							// eslint-disable-next-line no-new-func
							const handler = Function(Reflect.get((wrapperData as any)[key], 'handler'))();
							if (typeof handler !== 'function') {
								throw new Error('data 字段解析器必须返回一个函数');
							}
							const result = handler(env);
							Reflect.set(data, key, result);
						} else {
							// 解析data数据
							Reflect.set(data, key, resolvePlaceHolder(wrapperData[key]));
						}
					});

					requestData = data;
				} else {
					throw new Error('不支持的请求方式');
				}

				// 发送请求
				const responseData = await Promise.race([
					request(url.toString(), {
						method,
						// contentType: 历史遗留的命名问题
						responseType: responseType || contentType,
						data: requestData,
						type,
						maxResponseBytes: 1_000_000,
						headers: JSON.parse(JSON.stringify(headers || {}))
					}),
					$.sleep((AnswerWrapperHandlerConfig.timeout_seconds ?? 60) * 1000)
				]);
				if (responseData === undefined) {
					throw new Error('题库请求超时，可能是题库问题，或者请检查网络或者重试。');
				}

				/** 从 handler 获取搜索到的题目和回答 */

				// 双轨协议：新版优先 handler_v2；旧配置或未提供 V2 时回退稳定数组协议。
				// eslint-disable-next-line no-new-func
				const responseHandler = Function(handler_v2 || handler)();
				if (typeof responseHandler !== 'function') {
					throw new Error('handler 响应处理器必须返回一个函数');
				}
				const rawInfo = responseHandler(responseData);
				/** handler 可返回 { list, extra }；extra 仅作为待校验的不可信数据透传 */
				const info = rawInfo && !Array.isArray(rawInfo) && Array.isArray(rawInfo.list) ? rawInfo.list : rawInfo;
				const extra = rawInfo && !Array.isArray(rawInfo) && Array.isArray(rawInfo.list) ? rawInfo.extra : undefined;
				if (info && Array.isArray(info)) {
					/** 如果返回一个二维数组 */
					if (info.every((item: any) => Array.isArray(item))) {
						results = results.concat(
							info.map((item: any) => ({
								question: item[0],
								answer: item[1],
								extra_data: item[2] || {}
							}))
						);
					} else {
						results.push({
							question: info[0],
							answer: info[1],
							extra_data: info[2] || {}
						});
					}
				}

				searchInfos.push({
					url: url.toString(),
					name,
					homepage,
					icon,
					results,
					extra,
					response: responseData,
					data: requestData
				});
			} catch (error) {
				console.error(error);
				searchInfos.push({
					url: wrapper.url,
					name,
					homepage,
					icon,
					results: [],
					response: undefined,
					data: undefined,
					error: (error as any)?.message || '题库连接失败'
				});
			}
		})
	);

	// 替换占位符
	function resolvePlaceHolder(data: any, options?: { encodeURI?: boolean }) {
		if (typeof data === 'string') {
			const matches = data.match(/\${(.*?)}/g) || [];
			matches.forEach((placeHolder) => {
				/** 获取占位符的值 */
				const value: any = env[placeHolder.replace(/\${(.*)}/, '$1')];
				data = data.replace(placeHolder, options?.encodeURI ? encodeURIComponent(value) : value);
			});
		} else if (typeof data === 'object') {
			// 递归替换
			const keys = Object.keys(data);
			for (const key of keys) {
				data[key] = resolvePlaceHolder(data[key], options);
			}
		}
		return data;
	}

	return searchInfos;
}
