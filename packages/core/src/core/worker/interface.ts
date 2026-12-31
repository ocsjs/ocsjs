import { SearchInformation } from '../answer-wrapper/interface';

export type ElementResolver<R> = (root: HTMLElement | Document) => R;
export type RawElements = Record<
	string | symbol,
	string | ElementResolver<(HTMLElement | null)[]> | ElementResolver<HTMLElement | null>[]
> & {
	/** 题目元素选择器（复数，允许多个题干片段） */
	titles?: string | ElementResolver<(HTMLElement | null)[]> | ElementResolver<HTMLElement | null>[];
	/** 题目选项的元素选择器 */
	options?: string | ElementResolver<(HTMLElement | null)[]> | ElementResolver<HTMLElement | null>[];
};

export type SearchedElements<E, T> = Record<keyof E, T> & {
	/** 题目元素选择器（复数，允许多个题干片段） */
	titles?: T extends Array<infer ArrayType> ? (ArrayType | null)[] : T;
	/** 题目选项的元素选择器 */
	options?: T extends Array<infer ArrayType> ? (ArrayType | null)[] : T;
	/**
	 * 预计算元素集模式下随元素集传入的题目根元素。
	 * 常规模式下由 WorkOptions.root 提供，此处为 undefined。
	 */
	root?: T extends Array<infer ArrayType> ? ArrayType : T;
};

/**
 * 预计算元素集（深度自定义元素搜集 API）：
 * 调用方在 `new OCSWorker` 之前自行完成元素搜集，将每题所需的全部结果
 * 直接放进元素集对象（含题目根元素 root），答题器不再从 root 下二次搜索。
 *
 * @example
 * ```ts
 * const elements = roots.map((root) => ({
 *   root,
 *   titles: [root.querySelector('.title')!],
 *   options: Array.from(root.querySelectorAll('.option')),
 *   // 任意自定义字段都会原样进入 ctx.elements
 * }));
 * new OCSWorker({ elements, answerer, work });
 * ```
 */
export type PrecomputedElements<E extends RawElements = RawElements> = {
	/** 该题的根元素，替代 WorkOptions.root */
	root: HTMLElement;
	/** 题干元素（对齐 querySelector：允许 null，答题器会自动过滤） */
	titles?: (HTMLElement | null)[];
	/** 选项元素（对齐 querySelector：允许 null，答题器会自动过滤） */
	options?: (HTMLElement | null)[];
} & {
	/** 任意自定义搜集结果，原样进入 ctx.elements */
	[K in Exclude<keyof E, 'root' | 'titles' | 'options'>]?: E[K] | any;
};

/** 题目类型 */
export type QuestionTypes = 'single' | 'multiple' | 'completion' | 'judgement' | undefined;

export type AnswerMatchMode = 'exact' | 'similar';

/** 答题器上下文 */
export interface WorkContext<E> {
	root: HTMLElement;
	elements: SearchedElements<E, HTMLElement[]>;
	searchInfos: SearchInformation[];
	type: QuestionTypes;
	/** 答案分隔符 */
	answerSeparators?: string[];
}

/** 答案题目处理器结果 */
export interface ResolverResult {
	[x: string]: any;
	finish: boolean;
}

/** 答题结果 */
export interface WorkResult<E extends RawElements> {
	/** 查题完毕 */
	requested: boolean;
	/** 正在搜题中（查题线程已启动但尚未返回，供结果面板显示等待动画） */
	searching?: boolean;
	/** 答题完毕 */
	resolved: boolean;
	result?: ResolverResult;
	error?: string;
	ctx?: WorkContext<E>;
}

/**
 * 简化的答题结果 一般用于存储到本地
 *
 * 为什么不直接用 {@link WorkResult} ，因为对象里太多嵌套对象，一旦结果超过10个以上，可能导致 I/O 变慢，并且页面卡顿。
 */
export interface SimplifyWorkResult {
	/** 动态答题场景自定义的显示序号（0 基）；未设置时由结果面板按数组位置编号 */
	displayIndex?: number;
	/** 题目 */
	question: string;
	/** 选项 */
	options: string[];
	/** 题目类型 */
	type: QuestionTypes;
	/** 答题错误信息 */
	error?: string;
	/** 是否完成 */
	finish?: boolean;
	/** 是否允许写入题库缓存；图片缺少任何可用 URL 时为 false，避免空图片身份碰撞。 */
	questionCacheable?: boolean;
	/** 正在等待 查题 线程处理 */
	requested: boolean;
	/** 正在搜题中（供结果面板显示等待动画） */
	searching?: boolean;
	/** 正在等待 答题 线程处理 */
	resolved: boolean;
	/** 查题信息 */
	searchInfos: {
		/** 题目名 */
		name: SearchInformation['name'];
		/** 题库链接 */
		homepage?: SearchInformation['homepage'];
		/** 题库图标 */
		icon?: SearchInformation['icon'];
		/** 题库搜索错误信息 */
		error?: string;
		/** 搜索结果 [题目，答案，额外数据] */
		results: [string, string, object][];
		/** 题库级只读附加数据 */
		extra?: SearchInformation['extra'];
		/** 实际题库接口地址 */
		url?: string;
	}[];
}

/** 答案题目处理器 */
export type QuestionResolver<E> = (
	/** 查题信息 */
	searchInfos: SearchInformation[],
	/** 选项 */
	options: HTMLElement[],
	handler: (
		type: QuestionTypes,
		answer: string,
		option: HTMLElement,
		ctx: WorkContext<SearchedElements<E, HTMLElement[]>>
	) => void | Promise<void>
) => Promise<ResolverResult>;

/**
 * 使用默认工作器
 *
 * 需要自定义 handler
 */
export interface DefaultWork<E extends RawElements> {
	/** 工作器的题目类型 */
	type?: QuestionTypes | { (ctx: WorkContext<E>): QuestionTypes };
	/**
	 * 选项文本提供器：替代默认 `o.innerText`。
	 * 图片题等场景下 innerText 无法获取 img 的 URL，需由调用方通过 DOM 遍历提供。
	 * 不传则回退到 `o.innerText`。
	 */
	optionText?: (el: HTMLElement, i: number) => string;
	/**
     * 处理器， 每个题目的处理器， 实例可看默认的 zhs `作业脚本` 写法 : https://github.com/ocsjs/ocsjs/blob/3.0/packages/scripts/src/browser/zhs/work.ts
     *
     *
     * @param type 题目类型
     * @param answer 根据 查题器 解析出来的正确答案，
     * @param element 目标选项的dom对象
     *
     * @example
     *
     * ```js
    {
        elements:{
            // 必须提供 options 元素选择器，代表题目的子选项
            options: '.subject .option'
        },
        work: {
            // 自定义处理器例子：
            handler(type, answer, option, ctx) {
                // 如果是选择题，则获取目标按钮，并点击
                if (type === "judgement" || type === "single" || type === "multiple") {
                    if (!option.querySelector("input")?.checked) {
                        option.click();
                    }
                }
                // 如果是填空题，则获取 textarea 元素并输入答案
                else if (type === "completion") {
                    const text = option.querySelector("textarea");
                    if (text) {
                        text.value = answer;
                    }
                }
            },
        },
    }
     * ```
     *
     */
	handler: (
		type: QuestionTypes,
		answer: string,
		option: HTMLElement,
		ctx: WorkContext<SearchedElements<E, HTMLElement[]>>
	) => void;
}
/**
 * 自定义工作器
 *
 * 如果默认工作器不满足需求，可以自定义
 *
 * ```js
 *
 * {
 *      elements:{
 *          inputs: 'input',
 *      },
 *      // 简单例子
 *      work({ root, elements, searchResults}){
 *          for(const input of elements.inputs){
 *              if(searchResults.map(res=>res.answers.map(ans=>ans.answer)).includes(input.value)){
 *                  input.click()
 *                  return true
 *              }
 *          }
 *          return false
 *      }
 *
 * }
 *
 * ```
 *
 */
export type CustomWork<E extends RawElements> = (ctx: WorkContext<E>) => Promise<ResolverResult>;

/**  查题器的类型  */

export type AnswererType<E> = (
	elements: SearchedElements<E, HTMLElement[]>,
	ctx: WorkContext<SearchedElements<E, HTMLElement[]>>
) => SearchInformation[] | Promise<SearchInformation[]>;

/**
 * 元素观察器配置：root 元素从界面消失时自动关闭答题器
 */
export interface RootObserverOptions {
	/** 是否启用（默认 false，不传配置则完全不启用，向后兼容） */
	enabled?: boolean;
	/** 检测间隔（毫秒），默认 1000 */
	checkIntervalMs?: number;
	/**
	 * root 元素持续消失多少毫秒后判定为丢失（默认 3000）。
	 * 必须大于框架重渲染/正常切题的元素重建时间，防止瞬时脱离误判。
	 */
	lostTimeoutMs?: number;
	/** 判定丢失时的回调（在关闭答题器之前触发，可用于自定义提示） */
	onRootLost?: () => void;
}

/**
 * 答题器参数
 */
export interface WorkOptions<E extends RawElements> {
	/**
	 * 父元素（常规模式必填）。
	 * 使用预计算元素集模式（elements 为数组）时可省略，改由每项的 root 提供。
	 */
	root?: string | HTMLElement[];
	/**
	 * dom元素解析器，可以在 WorkContext.elements 中使用解析后的元素。
	 *
	 * 传入对象（常规模式）：由答题器在运行时从 root 下按选择器/解析函数搜集。
	 * 传入数组（预计算元素集模式）：数组中每一项对应一道题，包含 root 及全部所需元素；
	 * 调用方需在 new OCSWorker 之前自行完成深度自定义搜集，答题器直接消费，不再二次搜索。
	 */
	elements: E | PrecomputedElements<E>[];
	/** 查题器 */
	answerer: AnswererType<E>;
	/** 工作器 */
	work: DefaultWork<E> | CustomWork<E>;
	/** 多线程数量（个） */
	thread?: number;
	/** 分隔符 */
	answerSeparators?: string[];
	/**
	 * 元素观察器：root 元素从界面消失（如 location.hash 跳转、SPA 页面切换，
	 * 但脚本沙盒未重置、答题程序仍在运行）时，自动触发 close 关闭答题并弹出警告。
	 */
	rootObserver?: RootObserverOptions;
	/** 当元素被搜索到 */
	onElementSearched?: (elements: SearchedElements<E, HTMLElement[]>, root: HTMLElement) => void | Promise<void>;
	/**
	 * 题目检测到（加入待答队列）时的回调，早于搜题与 onResultsUpdate。
	 * 可用于在结果面板中提前展示占位（"等待搜索中"状态），
	 * 解决动态答题器（一题一题加载）全部流程结束后才显示结果、用户无感知的问题。
	 */
	onQuestionDetected?: (currentResult: WorkResult<E>, res: WorkResult<E>[]) => void | Promise<void>;
	/**
	 * 元素准备完毕、即将开始答题时回调（仅一次，此时全部为 未搜题/未答题 的初始状态）。
	 * 供结果面板一次性初始化全部题目列表（如 fillAll），
	 * 与 onResultsUpdate（搜题/答题过程中逐题多次触发）相互独立。
	 */
	onResultsInit?: (currentResult: WorkResult<E>, currentIndex: number, res: WorkResult<E>[]) => void | Promise<void>;
	/** 监听搜题结果 */
	onAnswerSearched?: (
		searchInfo: SearchInformation,
		currentResult: WorkResult<E>,
		currentIndex: number
	) => void | Promise<void>;
	/** 监听答题结果 */
	onResultsUpdate?: (currentResult: WorkResult<E>, currentIndex: number, res: WorkResult<E>[]) => void | Promise<void>;
}

export interface CustomWorkOptions {
	period: number;
	questions: () =>
		| { text: string; options: string[]; type: QuestionTypes }[]
		| Promise<{ text: string; options: string[]; type: QuestionTypes }[]>;
	answerer: (question: string) => SearchInformation[] | Promise<SearchInformation[]>;
	resolver: (searchInfos: SearchInformation[]) => ResolverResult | Promise<ResolverResult>;

	/** 监听答题结果 */
	onResultsUpdate?: (
		currentResult: SimplifyWorkResult,
		currentIndex: number,
		res: SimplifyWorkResult[]
	) => void | Promise<void>;
}

export type WorkUploadType = 'save' | 'nomove' | 'force' | number;

export type WorkerEvents = {
	/** 答题开始 */
	start: () => void;
	/** 答题结果 */
	done: () => void;
	/** 关闭答题 */
	close: () => void;
	/** 暂停答题 */
	stop: () => void;
	/** 继续答题 */
	continuate: () => void;
};
