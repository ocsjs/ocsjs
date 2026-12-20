/** { list, extra } handler 与实际搜题来源透传测试 */
import { defaultAnswerWrapperHandler } from '../packages/core/src/core/answer-wrapper/answer.wrapper.handler';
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
