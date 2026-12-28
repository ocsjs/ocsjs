/** 双轨 handler、{ list, extra } 与实际搜题来源透传测试 */
import { defaultAnswerWrapperHandler } from '../packages/core/src/core/answer-wrapper/answer.wrapper.handler';
import { AnswerWrapperParser } from '../packages/core/src/core/answer-wrapper/answer.wrapper.parser';
import type { AnswererWrapper } from '../packages/core/src/core/answer-wrapper/interface';
import { request } from '../packages/core/src/core/utils/request';

async function main() {
	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({
			status: 200,
			responseText: JSON.stringify({ question: '题目', answer: '答案' }),
			finalUrl: options.url
		});
	};
	const infos = await defaultAnswerWrapperHandler(
		[
			{
				name: '测试题库',
				url: 'https://api.example.com/query',
				icon: 'https://api.example.com/icon.png',
				method: 'post',
				type: 'GM_xmlhttpRequest',
				headers: {},
				data: { title: '${title}' },
				handler: 'return (res)=>({list:[res.question,res.answer],extra:{features:[{type:"text",text:"只读"}]}})'
			}
		],
		{ title: '题目', options: '', type: 'single' }
	);
	if (infos.length !== 1 || infos[0].results[0]?.answer !== '答案') throw new Error('答案解析失败');
	if (infos[0].extra?.features?.[0]?.type !== 'text') throw new Error('extra 未透传');
	if (infos[0].url !== 'https://api.example.com/query') throw new Error('题库来源 URL 未透传');
	if (infos[0].icon !== 'https://api.example.com/icon.png') throw new Error('题库图标未透传');

	const dualResponse = {
		question: '双轨题',
		legacyAnswer: '旧版答案',
		answer: 'V2答案',
		extra: { features: [{ type: 'text', text: 'V2只读控件' }] }
	};
	const dualWrappers: AnswererWrapper[] = [
		{
			name: '双轨题库',
			url: 'https://api.example.com/query',
			method: 'post',
			type: 'GM_xmlhttpRequest',
			headers: {},
			data: {},
			handler: 'return (res)=>[res.question,res.legacyAnswer]',
			handler_v2: 'return (res)=>({list:[res.question,res.answer],extra:res.extra})'
		}
	];
	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({ status: 200, responseText: JSON.stringify(dualResponse), finalUrl: options.url });
	};
	const dualInfos = await defaultAnswerWrapperHandler(dualWrappers, { title: '双轨题', options: '', type: 'single' });
	if (dualInfos[0].results[0]?.answer !== 'V2答案') throw new Error('新版 Core 未优先使用 handler_v2');
	if (dualInfos[0].extra?.features?.[0]?.text !== 'V2只读控件') throw new Error('handler_v2 extra 未透传');

	const fallbackWrappers = dualWrappers.map((item) => ({ ...item, handler_v2: undefined }));
	const fallbackInfos = await defaultAnswerWrapperHandler(fallbackWrappers, {
		title: '双轨题',
		options: '',
		type: 'single'
	});
	if (fallbackInfos[0].results[0]?.answer !== '旧版答案') throw new Error('缺少 handler_v2 时未回退旧协议');
	if (fallbackInfos[0].extra !== undefined) throw new Error('旧数组协议不应产生题库级 extra');

	const legacyRaw = Function(dualWrappers[0].handler)()(dualResponse);
	if (!Array.isArray(legacyRaw) || legacyRaw[1] !== '旧版答案')
		throw new Error('旧版 Core 使用的 handler 必须保持数组协议');
	const parsedDual = AnswerWrapperParser.fromObject(JSON.parse(JSON.stringify(dualWrappers)));
	if (parsedDual[0].handler_v2 !== dualWrappers[0].handler_v2) throw new Error('配置解析器未保留 handler_v2');
	const invalidDual = JSON.parse(JSON.stringify(dualWrappers));
	invalidDual[0].handler_v2 = 2;
	let invalidRejected = false;
	try {
		AnswerWrapperParser.fromObject(invalidDual);
	} catch {
		invalidRejected = true;
	}
	if (!invalidRejected) throw new Error('非字符串 handler_v2 未被拒绝');

	(globalThis as any).GM_xmlhttpRequest = (options: any) => {
		options.onload({
			status: 200,
			responseText: JSON.stringify({ question: '题目', answer: '答案', padding: 'x'.repeat(1_000_000) }),
			finalUrl: options.url
		});
	};
	const oversized = await defaultAnswerWrapperHandler(
		[
			{
				name: '超大响应题库',
				url: 'https://api.example.com/query',
				method: 'post',
				type: 'GM_xmlhttpRequest',
				headers: {},
				data: {},
				handler: 'return (res)=>[res.question,res.answer]'
			}
		],
		{ title: '题目', options: '', type: 'single' }
	);
	if (!oversized[0].error?.includes('大小限制')) throw new Error('超大搜题响应未被拒绝');

	const originalFetch = globalThis.fetch;
	let cancelled = false;
	let sent = false;
	try {
		(globalThis as any).fetch = async () => ({
			headers: { get: () => null },
			body: {
				getReader: () => ({
					read: async () => {
						if (sent) return { done: true };
						sent = true;
						return { done: false, value: new TextEncoder().encode('hello') };
					},
					cancel: async () => {
						cancelled = true;
					},
					releaseLock: () => undefined
				})
			}
		});
		let rejected = false;
		try {
			await request('https://api.example.com/query', { type: 'fetch', responseType: 'text', maxResponseBytes: 4 });
		} catch {
			rejected = true;
		}
		if (!rejected || !cancelled) throw new Error('fetch 超限后未拒绝并取消读取');
	} finally {
		(globalThis as any).fetch = originalFetch;
	}
	console.log('Readonly extra tests passed');
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
