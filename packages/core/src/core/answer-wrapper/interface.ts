/** 题目答案 */
export interface Result {
	question: string;
	answer: string;
	extra_data?: object;
}

/** 题库查询信息 */
export interface SearchInformation {
	results: Result[];
	name: string;
	url?: string;
	/** 主页 */
	homepage?: string;
	/** 题库图标：emoji/短文本或 HTTP/HTTPS 图片地址 */
	icon?: string;
	/** 请求响应内容 */
	response?: any;
	/** 请求发起内容 */
	data?: any;
	/** 错误数据 */
	error?: string;
	/** 题库级附加数据（由 handler 以 { list, extra } 形式返回） */
	// eslint-disable-next-line no-use-before-define
	extra?: SearchInformationExtra;
}

/** 功能区渲染位置 */
export type ExtraFeaturePlacement = 'search-result' | 'answerer-list';

/** 只读控件动作：仅允许安全外部链接 */
export type ExtraFeatureAction = {
	kind: 'link';
	url: string;
};

/** 第二版只读控件（渲染前经固定白名单 schema 校验） */
export type SearchExtraFeature =
	| {
			type: 'text';
			label?: string;
			text: string;
			color?: string;
			tooltip?: string;
			placement?: ExtraFeaturePlacement[];
	  }
	| {
			type: 'progress';
			value: number;
			/** 最大值，默认 100 */
			max?: number;
			color?: string;
			width?: number;
			tooltip?: string;
			placement?: ExtraFeaturePlacement[];
	  }
	| {
			type: 'alert';
			level: 'success' | 'info' | 'warn' | 'error';
			text: string;
			tooltip?: string;
			placement?: ExtraFeaturePlacement[];
	  }
	| {
			type: 'button';
			label: string;
			icon?: string;
			tooltip?: string;
			color?: string;
			/** primary 主色填充，secondary 灰色填充（默认），outline 描边，text 文本 */
			variant?: 'primary' | 'outline' | 'text' | 'secondary';
			size?: 'mini' | 'small' | 'medium' | 'large';
			shape?: 'square' | 'circle' | 'round';
			disabled?: boolean;
			/** 原生安全链接；与 action 同时提供时 href 优先 */
			href?: string;
			width?: number;
			action?: ExtraFeatureAction;
			placement?: ExtraFeaturePlacement[];
	  }
	| {
			type: 'divider';
			/** 显示在间隔线中间的可选文本（≤200 字符） */
			text?: string;
			tooltip?: string;
			placement?: ExtraFeaturePlacement[];
	  }
	| {
			type: 'row';
			justify?: 'flex-start' | 'center' | 'flex-end' | 'space-between';
			gap?: number;
			tooltip?: string;
			children: Exclude<SearchExtraFeature, { type: 'row' | 'divider' }>[];
			placement?: ExtraFeaturePlacement[];
	  };

/** 题库级附加数据 */
export interface SearchInformationExtra {
	/** 只读控件区 */
	features?: SearchExtraFeature[];
	/** 预留扩展 */
	[key: string]: unknown;
}

/**
 * 题库配置器
 */
export interface AnswererWrapper {
	/** 答题器请求路径 */
	url: string;
	/** 题库名字 */
	name: string;
	/** 题库网址 */
	homepage?: string;
	/** 题库图标：emoji/短文本（≤8 字符）或 HTTP/HTTPS 图片 URL，统一显示为 16×16 */
	icon?: string;
	/** 请求数据 */
	data?: Record<string, any>;
	/** 请求方法 */
	method: 'post' | 'get';
	/**
	 * 定义 handler 中的参数类型
	 * @deprecated 该字段已废弃，使用 responseType 替代
	 */
	contentType?: 'json' | 'text';
	/** 定义 handler 中的参数类型 */
	responseType?: 'json' | 'text';
	/** 请求模式 */
	type: 'fetch' | 'GM_xmlhttpRequest';
	/** 附带请求头 */
	headers: Record<string, string>;
	/**
	 * 此选项是个字符串， 使用 [Function(string)](https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Reference/Global_Objects/Function) 构造方法进行解析生成方法
	 *
	 * 方法传入一个参数 : 请求获取到的文本 ，可以使用 contentType 定义文本类型
	 *
	 * 对返回的数据进行自定义解析
	 *
	 * 并且返回一个数组 : `[题目, 答案]`
	 *
	 * 或者二维数据 : `[[题目1, 答案1],[题目2, 答案2], ...`
	 *
	 * 或者对象形式 : `{ list: [[题目1, 答案1], ...], extra: { features: [...] } }`，
	 * extra 为题库级只读附加数据
	 *
	 * 如果搜不到则返回 undefined
	 *
	 * @example
	 *
	 * ```js
	 * {
	 *      handler: `return (res)=> res.code === 0 ? undefined : [res.question, undefined]`
	 * }
	 * ```
	 *
	 */
	handler: string;
	/**
	 * 可选的响应解析协议 V2，支持 { list, extra }。
	 * 新版 Core 优先使用；旧版忽略此字段并继续使用 handler 数组协议。
	 */
	handler_v2?: string;
	/** 只读控件 GUI 地址；必须为与 url 同源的 HTTP/HTTPS 绝对地址，支持上下文占位符 */
	gui?: string;
}
