/** { list, extra } handler 与实际搜题来源透传测试 */
import { defaultAnswerWrapperHandler } from '../packages/core/src/core/answer-wrapper/answer.wrapper.handler';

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
	console.log('Readonly extra tests passed');
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
