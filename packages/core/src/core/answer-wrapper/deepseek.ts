import { AnswererWrapper } from './interface';

/** DeepSeek 答题器的名称，用于在题库列表中识别由 DeepSeek 配置自动生成的题库 */
export const DEEPSEEK_ANSWERER_NAME = 'DeepSeek';

/** DeepSeek 默认接口地址（OpenAI 兼容格式） */
export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';

/** 可选的 DeepSeek 模型（id 为接口 model 参数） */
export const DEEPSEEK_MODELS = [
	{ id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', description: '速度快、价格低，推荐用于答题' },
	{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: '推理更强但更慢、更贵，建议同时调大题库超时时间' }
];

/** DeepSeek 默认模型：V4.1 Flash */
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';

/**
 * 系统提示词：约束模型只输出可被答案匹配算法直接解析的答案文本。
 * - 选择题输出选项内容（不带 A/B/C 前缀），多选用 # 分隔
 * - 判断题只输出 正确 / 错误
 * - 填空题多个空用 # 分隔
 */
export const DEEPSEEK_SYSTEM_PROMPT = [
	'你是一个严谨的答题助手，请根据题目给出正确答案。',
	'只输出答案本身，禁止输出解释、分析、题号、选项字母、标点包裹或任何多余内容。',
	'输出规则：',
	'1. 单选题：只输出正确选项的完整内容（不要带 A. B. 等字母前缀）。',
	'2. 多选题：输出所有正确选项的完整内容（不要带字母前缀），多个选项之间用 # 分隔。',
	'3. 判断题：只输出「正确」或「错误」。',
	'4. 填空题：按空的顺序输出答案，多个空之间用 # 分隔。',
	'5. 简答题或其他题型：直接输出简洁的答案文本。'
].join('\n');

/** 题型 → 中文名，用于提示词 */
const TYPE_NAMES: Record<string, string> = {
	single: '单选题',
	multiple: '多选题',
	judgement: '判断题',
	completion: '填空题'
};

export interface DeepSeekAnswererOptions {
	apiKey: string;
	/** 模型名称，默认 deepseek-flash */
	model?: string;
	/** 接口地址，默认 https://api.deepseek.com */
	baseUrl?: string;
}

/**
 * 根据 DeepSeek 配置生成一个题库配置（AnswererWrapper），
 * 复用现有的题库请求、超时、答案匹配流程。
 *
 * 题目信息通过 data.messages 的字段解析器从答题上下文 env 中读取，
 * 不使用 ${} 占位符替换，避免题目中出现特殊字符时被误替换。
 */
export function createDeepSeekAnswererWrapper(options: DeepSeekAnswererOptions): AnswererWrapper {
	const apiKey = options.apiKey.trim();
	const model = (options.model || '').trim() || DEEPSEEK_DEFAULT_MODEL;
	const baseUrl = ((options.baseUrl || '').trim() || DEEPSEEK_DEFAULT_BASE_URL).replace(/\/+$/, '');

	const messagesHandler = `return (env) => {
	const typeNames = ${JSON.stringify(TYPE_NAMES)};
	const typeName = typeNames[env.type] || '未知题型（请根据题目和选项自行判断）';
	const title = env.title || '';
	const options = env.options || '';
	const lines = ['题型：' + typeName, '题目：' + title];
	if (options) lines.push('选项：\\n' + options);
	return [
		{ role: 'system', content: ${JSON.stringify(DEEPSEEK_SYSTEM_PROMPT)} },
		{ role: 'user', content: lines.join('\\n') }
	];
}`;

	const responseHandler = `return (res) => {
	const content = res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content;
	if (!content) return undefined;
	const answer = String(content).replace(/^答案[:：]\\s*/, '').trim();
	return answer ? ['', answer] : undefined;
}`;

	return {
		name: DEEPSEEK_ANSWERER_NAME,
		homepage: 'https://platform.deepseek.com',
		url: baseUrl + '/chat/completions',
		method: 'post',
		type: 'GM_xmlhttpRequest',
		responseType: 'json',
		headers: {
			'Content-Type': 'application/json',
			Authorization: 'Bearer ' + apiKey
		},
		data: {
			model,
			stream: false,
			temperature: 0,
			messages: { handler: messagesHandler }
		},
		handler: responseHandler
	};
}
