import {
	SimplifyWorkResult,
	WorkerEvents,
	WorkResult,
	defaultAnswerWrapperHandler,
	AnswererWrapper,
	SearchInformation,
	WorkContext,
	$
} from '@ocsjs/core';
import { $ui, $message, MessageElement, Script, h, CommonEventEmitter, cors, $elements } from 'easy-us';
import { CommonEvents, CommonProject } from '../projects/common';
import { $console, BackgroundProject } from '../projects/background';
import { CommonWorkOptions, WorkTask } from '.';
import { createIframeControlSession } from './iframe-control-bar';
import {
	buildAnswererEnv,
	createAnswererWrappersSignature,
	createImageSuggestion,
	imageToBase64,
	ImageSuggestionResult,
	isAnswererWrappersSupportImageOptimize
} from './answerer-env';

// 重新导出，保持对外 API 不变（common.ts / exploration.ts 等仍从本文件导入）
export {
	buildAnswererEnv,
	createAnswererWrappersSignature,
	createImageSuggestion,
	imageToBase64,
	isAnswererWrappersSupportImageOptimize
};
export type { ImageSuggestionResult };
// extractTextWithImages / ExtractTextOptions 已在下方直接 export

/** commonWork 单次调用的可变状态（render 处理器通过绑定引用读取，重复调用时替换引用避免串台） */
interface CommonWorkState {
	worker: CommonEventEmitter<WorkerEvents> | undefined;
	/** 是否已经按下了开始按钮 */
	startBtnPressed: boolean;
	/** 是否题库配置检查失败 */
	checkFailed: boolean;
	/** 是否正在运行 */
	running: boolean;
	/** 当前控制面板元素（start 后为 [暂停|重新答题] 运行态面板） */
	controlPanel: HTMLElement | null;
	/** 是否暂停中（提升到 state：面板重建后按钮状态与 worker 实际状态保持一致） */
	paused: boolean;
	/** 嵌入脚本面板的搜索结果区域（复用避免 createWorkResultsPanel 监听器累积） */
	resultPanel: HTMLElement | null;
}

/**
 * 各脚本的 render 处理器绑定。
 * 每个脚本仅注册一次处理器；重复调用 commonWork 时仅替换执行内容引用，
 * 避免处理器无限叠加、旧闭包持有失效状态互相覆盖面板。
 */
const commonWorkRenderBindings = new WeakMap<Script, { current: () => void }>();

/** 为脚本注册一次性的 render 处理器；已注册过时更新其执行内容 */
function bindCommonWorkRender(script: Script, render: () => void) {
	const binding = commonWorkRenderBindings.get(script);
	if (binding) {
		binding.current = render;
		return;
	}
	const created = { current: render };
	commonWorkRenderBindings.set(script, created);
	script.on('render', () => created.current());
}

/**
 * 通用作业考试工具方法
 * 子 iframe 中无法操作 top 层元素，可直接传递 script: undefined
 */
export function commonWork(options: {
	mount_script?: Script;
	/**
	 * 子 iframe 操控面板：开启后，若当前运行于子 iframe 中（self !== top），
	 * worker 创建后会在顶层窗口的 $elements.root 中渲染操控条（暂停/继续 + 重新答题），
	 * 共享顶层样式；按钮指令经 cors 跨窗口回传子帧执行（见 utils/iframe-control-bar.ts）。
	 */
	iframe_control?: boolean;
	start_delay_seconds?: number;
	/** 整卷传题目节点，逐题页面传答题卡，均按试卷顺序排列。 */
	questions?: string | (() => HTMLElement[]);
	workerProvider: (opts: WorkTask) => CommonEventEmitter<WorkerEvents> | undefined;
	beforeRunning?: (task: WorkTask) => void | Promise<void>;
	onWorkerCreated?: (worker: CommonEventEmitter<WorkerEvents>) => void | Promise<void>;
}) {
	// 置顶当前脚本
	if (options.mount_script) BackgroundProject.scripts.render.methods.pin(options.mount_script);

	// worker 工作状态统一通过 CommonEvents.emitWorkerStateChange 广播：
	// 结果面板按钮显隐与搜题气泡均以该事件为唯一数据源

	CommonProject.scripts.settings.on('answerer-wrapper-change', async (curr, prev) => {
		$console.log('answerer-wrapper-change curr.length', curr.length);
		if (curr.length > 0) {
			state.checkFailed = false;
			state.startBtnPressed = false;
			await closeAnswerWrapperEmptyWarning();
			start();
		}
	});
	const workOptions = CommonProject.scripts.settings.methods.getWorkOptions();

	/** 本次调用的可变状态（实例隔离，不与其它 commonWork 调用共享） */
	const state: CommonWorkState = {
		worker: undefined,
		startBtnPressed: false,
		checkFailed: false,
		running: false,
		controlPanel: null,
		paused: false,
		resultPanel: null
	};

	/** 暂停状态访问器（顶层控制面板与子 iframe 操控会话共享） */
	const pausedAccessor = {
		get value() {
			return state.paused;
		},
		set value(v) {
			state.paused = v;
		}
	};

	const position = h('input', {
		type: 'number',
		min: '1',
		step: '1',
		value: '1',
		title: '输入起始题号，或点击下方题号选择',
		style: { width: '64px', textAlign: 'center' }
	});
	position.setAttribute('aria-label', '起始题号');
	const cancelCountdown = () => {
		state.startBtnPressed = true;
		if (checkMessage instanceof MessageElement) checkMessage.remove();
	};
	position.onfocus = cancelCountdown;
	const startHere = $ui.button('从此题开始');
	startHere.onclick = () => {
		cancelCountdown();
		start(Number(position.value), 'jump');
	};
	/**
	 * 子 iframe 操控会话：封装子帧侧全部逻辑（顶层操控条渲染/指令监听/暂停提示/按钮状态同步）。
	 * 未开启 iframe_control 或不在子帧时为 undefined，生命周期中可选调用即可，
	 * 无需在各处重复判断 iframe_control && self !== top
	 */
	const iframeControl = createIframeControlSession({
		startAt: (number) => start(number, 'jump'),
		enabled: options.iframe_control,
		workerProvider: () => state.worker,
		paused: pausedAccessor
	});

	/** 显示答题控制按钮 */
	const createWorkControlPanel = () => {
		const { controlBtn, restartBtn, startBtn } = createWorkerControl({
			workerProvider: () => state.worker,
			paused: pausedAccessor,
			onStart: async () => {
				cancelCountdown();
				await closeAnswerWrapperEmptyWarning();
				start(Number(position.value));
			},
			onRestart: () => start(1, 'restart')
		});

		startBtn.style.flex = '1';
		startBtn.style.padding = '4px';
		restartBtn.style.flex = '1';
		restartBtn.style.padding = '4px';
		controlBtn.style.flex = '1';
		controlBtn.style.padding = '4px';

		const container = h(
			'div',
			{ className: 'work-control-panel' },
			state.running ? [controlBtn, restartBtn] : [startBtn]
		);

		state.controlPanel = container;

		return { container, startBtn, restartBtn, controlBtn };
	};

	/** 渲染面板内容（render 事件与 start() 共用，保证两处内容一致） */
	const renderPanelBody = () => {
		const gotoSettingsBtn = $ui.button('👉 前往设置题库配置', {
			className: 'base-style-button',
			style: { flex: '1', padding: '4px' }
		});
		gotoSettingsBtn.onclick = () => {
			BackgroundProject.scripts.render.methods.pin(CommonProject.scripts.settings);
		};

		// 搜索结果区域复用：仅当被框架重建（detached）后才新建，
		// 避免 createWorkResultsPanel 每次调用都累积一组 config/store 监听器
		if (!state.resultPanel?.isConnected) {
			state.resultPanel = CommonProject.scripts.workResults.methods.createWorkResultsPanel(undefined, (number) => {
				position.value = String(number);
				if (!state.running && options.questions) cancelCountdown();
			});
		}

		options.mount_script?.panel?.body?.replaceChildren(
			h(
				'div',
				{ style: { marginTop: '12px' } },

				state.checkFailed
					? [h('hr'), h('div', { style: { display: 'flex' } }, [gotoSettingsBtn])]
					: [
							h('hr'),
							// 控制面板始终渲染：未开始时为"开始答题"按钮；
							// start() 后复用 state.controlPanel（暂停 | 重新答题），re-render 不会丢失
							state.controlPanel || createWorkControlPanel().container,
							...(options.questions
								? [
										h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' } }, [
											'起始题号',
											position,
											startHere
										])
								  ]
								: []),
							state.resultPanel
					  ]
			)
		);
	};

	// 控制区域与搜索结果区域只嵌入当前（学校）脚本面板；
	// CommonProject 的"搜索结果"脚本面板保持其自身 onrender 的纯结果区，不显示控制按钮，
	// 也避免同一个 DOM 元素被两个面板互相"偷走"导致状态不同步
	if (options.mount_script) bindCommonWorkRender(options.mount_script, renderPanelBody);

	let checkMessage: MessageElement | Promise<void> | undefined;
	if (iframeControl) {
		// 子 iframe 操控模式：$message 经 cors 转发到顶层时无法执行交互回调（取消/倒计时结束），
		// 不能使用交互式预检；但自动答题必须触发，简化为直接校验题库配置 + 延迟自动开始
		if (workOptions.answererWrappers.length === 0) {
			state.checkFailed = true;
			answerWrapperEmptyWarning(0);
		} else {
			const delay = options.start_delay_seconds ?? 5;
			$message.info(`将在 ${delay} 秒后自动答题`);
			setTimeout(() => {
				// 与 workPreCheckMessage 的 onrun 语义一致：已通过其他方式开始时跳过
				if (state.startBtnPressed === false) {
					start();
				}
			}, delay * 1000);
		}
	} else {
		/**
		 * 检查题库是否配置，并询问是否开始答题
		 */
		checkMessage = workPreCheckMessage({
			onrun: () => state.startBtnPressed === false && start(),
			onclose: (_, closedMsg) => (checkMessage = closedMsg),
			onNoAnswererWrappers: () => {
				state.checkFailed = true;
			},
			...workOptions,
			start_delay_seconds: options.start_delay_seconds
		});
	}

	const results: SimplifyWorkResult[] = [];
	let starting = false;
	const start = async (number = 1, action: 'start' | 'jump' | 'restart' = 'start') => {
		if (starting || (state.running && action === 'start')) return;
		if (state.checkFailed) return answerWrapperEmptyWarning(0);
		const questions =
			typeof options.questions === 'string'
				? Array.from(document.querySelectorAll<HTMLElement>(options.questions))
				: options.questions?.() ?? [];
		if (!Number.isSafeInteger(number) || number < 1 || (options.questions && !questions[number - 1])) {
			$message.warn(
				questions.length ? '请输入 1 到 ' + questions.length + ' 之间的整数题号。' : '未找到可跳转的题目。'
			);
			return;
		}
		starting = true;
		try {
			if (action !== 'start') {
				state.worker?.emit('close');
				state.paused = false;
				state.running = false;
			}
			position.value = String(number);
			const task = {
				...CommonProject.scripts.settings.methods.getWorkOptions(),
				startIndex: number - 1,
				questions: questions.slice(number - 1)
			};
			await options.beforeRunning?.(task);
			if (options.questions) {
				if (action === 'restart') results.length = 0;
				CommonProject.scripts.workResults.methods.prepareQuestions(results, questions.length);
			}
			state.worker = options.workerProvider(task);
			state.running = !!state.worker;
		} finally {
			starting = false;
		}

		if (state.worker) {
			options.onWorkerCreated?.(state.worker);
		}

		const { controlBtn } = createWorkControlPanel();
		// 更新面板为运行态（与 render 事件共用同一渲染逻辑）
		renderPanelBody();

		// 子 iframe 操控会话：worker 创建后激活（渲染操控条到顶层 $elements.root）
		iframeControl?.activate();

		if (state.worker) {
			const emitState = CommonEvents.emitWorkerStateChange;
			emitState('start');
			state.worker.on('stop', () => emitState('stop'));
			// 恢复答题视为重新开始工作（isWorkerWorking=true，气泡重新显示）
			state.worker.on('continuate', () => emitState('start'));
			state.worker.once('close', () => {
				state.running = false;
				emitState('close');
				iframeControl?.dispose();
			});
			const currentWorker = state.worker;
			state.worker.once('done', () => {
				if (state.worker !== currentWorker) return;
				state.running = false;
				state.controlPanel = null;
				state.paused = false;
				controlBtn.disabled = true;
				emitState('done');
				iframeControl?.finish();
			});
		}
	};
	if (options.mount_script?.panel) renderPanelBody();
}

/**
 * 动态答题器提示（一题一题动态作答的作业/考试）：
 * 常驻提示用户在答题过程中不要手动切换题目，防止答题与搜索结果错乱；
 * worker 完成（done）或被关闭（close）时自动移除。
 */
export function dynamicWorkTips(worker: CommonEventEmitter<WorkerEvents>) {
	const msg = $message.warn({
		content: '⚠️ 正在逐题自动答题，过程中请勿手动切换题目，防止答题与搜索结果错乱。',
		duration: 0
	});
	worker.once('done', () => msg?.remove());
	worker.once('close', () => msg?.remove());
}

/**
 * 答题控制
 */
export function createWorkerControl(options: {
	workerProvider: () => CommonEventEmitter<WorkerEvents> | undefined;
	onStart: () => void;
	onRestart: () => void;
	/** 暂停状态（外部托管）：面板重建后按钮状态与 worker 实际状态保持一致；不传则为内部状态 */
	paused?: { value: boolean };
}) {
	let stopMessage: MessageElement | undefined;
	options.workerProvider()?.once('close', () => stopMessage?.remove());
	const paused = options.paused ?? { value: false };
	const startBtn = $ui.button('▶️开始答题');
	const restartBtn = $ui.button('🔃重新答题');
	const controlBtn = $ui.button(paused.value ? '▶️继续' : '⏸暂停');

	startBtn.onclick = () => {
		options.onStart();
	};
	restartBtn.onclick = () => {
		// 重新答题时，清除暂停提示并重置暂停状态（新 worker 从非暂停开始）
		stopMessage?.remove();
		paused.value = false;
		options.onRestart();
	};
	controlBtn.onclick = () => {
		paused.value = !paused.value;
		const worker = options.workerProvider();
		worker?.emit?.(paused.value ? 'stop' : 'continuate');
		controlBtn.value = paused.value ? '▶️继续' : '⏸️暂停';
		if (paused.value) {
			stopMessage = $message.warn({ duration: 0, content: '暂停中...' });
		} else {
			stopMessage?.remove();
		}
	};

	return { startBtn, restartBtn, controlBtn };
}

/**
 * 结构化 DOM 遍历：提取文本与图片 URL。
 *
 * 替代旧的 `optimizationElementWithImage(...).innerText` 链路：
 * - 不改造 DOM、不读 innerText、不用正则。
 * - `text` 产出原始 URL 文本（URL 两侧加空格分隔，避免相邻 URL 拼接）。
 * - `images` 额外返回按文档顺序的 URL 数组，供 createImageSuggestion 跳过正则。
 * - 跳过 `display:none` 的元素（模拟 innerText 对非渲染节点的跳过）。
 * - 对 detached 元素（如 zhs 由 JSON HTML 构建的 div）同样适用。
 */
export interface ExtractTextOptions {
	/** 仅收集满足条件的 img（如 zhs 选项需排除按钮图片） */
	imgFilter?: (img: HTMLImageElement) => boolean;
}
export function extractTextWithImages(
	root: HTMLElement,
	opts?: ExtractTextOptions
): { text: string; images: string[] } {
	const parts: string[] = [];
	const images: string[] = [];
	const walk = (node: Node) => {
		if (node.nodeType === Node.TEXT_NODE) {
			parts.push(node.textContent || '');
			return;
		}
		if (node.nodeType !== Node.ELEMENT_NODE) return;
		const el = node as HTMLElement;
		if (el.tagName === 'IMG') {
			const img = el as HTMLImageElement;
			if (opts?.imgFilter && !opts.imgFilter(img)) return;
			const url = img.src;
			if (url) {
				parts.push(` ${url} `);
				images.push(url);
			}
			return;
		}
		if (el.tagName === 'BR') {
			parts.push('\n');
			return;
		}
		// 跳过 display:none（仅对已挂载元素；detached 元素 getComputedStyle 返回空，不跳过）
		try {
			const view = el.ownerDocument?.defaultView;
			if (view && el.isConnected && view.getComputedStyle(el).display === 'none') return;
		} catch {
			// 忽略
		}
		for (const child of Array.from(el.childNodes)) walk(child);
	};
	walk(root);
	return { text: parts.join(''), images };
}

/**
 * 将 {@link WorkResult} 转换成 {@link SimplifyWorkResult}
 *
 * 仅支持单个结果转换；多个结果请使用 `[].map((r) => simplifyWorkResult(r, ...))`
 *
 * @param titleTransform 标题处理方法：在答题时使用相同的处理方法，可以使答题结果显示的题目与搜题的题目保持一致
 * @param index 题目序号（作为 titleTransform 的第二个参数），默认 0
 */
export function simplifyWorkResult(
	wr: WorkResult<any>,
	titleTransform?: (title: (HTMLElement | undefined)[], index: number) => string,
	index = 0
): SimplifyWorkResult {
	const question =
		titleTransform?.(wr.ctx?.elements.title || [], index) ||
		wr.ctx?.elements.title
			?.map((e) => e?.innerText.trim())
			.filter(Boolean)
			.join('<br>') ||
		'';
	return {
		requested: wr.requested,
		searching: wr.searching,
		resolved: wr.resolved,
		error: wr.error,
		type: wr.ctx?.type,
		question,
		finish: wr.result?.finish,
		searchInfos:
			wr.ctx?.searchInfos.map((sr) => ({
				error: sr.error,
				name: sr.name,
				homepage: sr.homepage,
				results: sr.results.map((ans) => [ans.question, ans.answer, ans.extra_data || {}])
			})) || []
	};
}

/**
 * 动态答题器结果 upsert：检测到题目即在结果面板占位（等待搜索中），
 * 随后每次状态推进（等待答题中→已答题/失败）原地更新。
 * 供动态流程（一题一题加载）的 onQuestionDetected 与 onResultsUpdate 共同调用，
 * 解决全部流程结束后才显示结果、用户对过程无感知的问题。
 */
export function updateDynamicResult(
	current: WorkResult<any>,
	titleTransform?: (title: (HTMLElement | undefined)[], index: number) => string,
	questionNumber?: number
) {
	return CommonProject.scripts.workResults.methods.append({
		...simplifyWorkResult(current, titleTransform),
		questionNumber
	});
}

/** 逐题加载时同一题会多次更新。按结果对象记住原题号，避免相同题干互相覆盖。 */
export function dynamicResultHandlers(
	startIndex: number,
	titleTransform: (title: (HTMLElement | undefined)[], index: number) => string,
	getNumber?: () => number | undefined
) {
	const numbers = new WeakMap<WorkResult<any>, number>();
	let lastNumber = startIndex;
	const update = (current: WorkResult<any>) => {
		let number = numbers.get(current);
		if (number === undefined) {
			number = getNumber?.() ?? lastNumber + 1;
			numbers.set(current, number);
			lastNumber = number;
		}
		return updateDynamicResult(current, titleTransform, number);
	};
	return { onQuestionDetected: update, onResultsUpdate: update };
}

/**
 * 从题目中移除指定的冗余词
 */
export function removeRedundantWords(str: string, words: string[]) {
	for (const word of words.map((w) => w.trim())) {
		str = str.replace(word, '');
	}
	return str;
}

let answererWrapperUnsetMessage: MessageElement | undefined;

export const answerWrapperEmptyWarning = cors.defineTopFunction((duration: number) => {
	const setting = h('button', { className: 'base-style-button-secondary' }, '通用-全局设置');
	setting.onclick = () => {
		BackgroundProject.scripts.render.methods.pin(CommonProject.scripts.settings);
		setTimeout(() => {
			$elements.root?.querySelector<HTMLElement>('[value="点击配置"]')?.click();
		}, 500);
	};

	answererWrapperUnsetMessage?.remove();
	answererWrapperUnsetMessage = $message.warn({
		content: h('span', {}, ['你还没设置题库，无法自动答题，请切换到 ', setting, ' 页面进行配置。']),
		duration: duration
	});
});

export const closeAnswerWrapperEmptyWarning = cors.defineTopFunction(() => {
	console.log(answererWrapperUnsetMessage);
	answererWrapperUnsetMessage?.remove();
	answererWrapperUnsetMessage = undefined;
});

/**
 * 创建通用的 answerer 回调，封装搜题缓存、延迟、env 构建、AI 图片建议等公共逻辑
 * @param options.titleTransform 标题转换函数，接收 (elements, ctx)，返回字符串标题
 * @param options.optionsTransform 选项转换函数（可选），接收 (elements, ctx)，返回选项文本字符串；
 *   默认取 ctx.elements.options 的 innerText 拼接
 * @param options.answererWrappers 题库配置
 * @param options.period 搜题间隔（秒），默认 3
 */
export function createCommonAnswerer(options: {
	titleTransform: (elements: any, ctx: WorkContext<any>) => string | { text: string; images?: string[] };
	optionsTransform?: (elements: any, ctx: WorkContext<any>) => string | { text: string; images?: string[] };
	answererWrappers: AnswererWrapper[];
	period?: number;
}) {
	const normalize = (
		v: string | { text: string; images?: string[] } | undefined
	): { text: string; images?: string[] } => {
		if (v == null) return { text: '' };
		return typeof v === 'string' ? { text: v } : v;
	};
	/** 题目文本中的图片 URL 快速检测（仅用于降级提示，非精确提取；无 /g 标志，test 调用安全） */
	const QUESTION_IMAGE_REGEX = /https?:\/\/[^\s]+?\.(?:png|jpe?g|gif|bmp|webp|svg)/i;
	/** 降级提示仅每次会话提示一次，避免逐题刷屏 */
	let imageOptimizeOffWarned = false;
	let imageConvertFailWarned = false;

	return async (elements: any, ctx: WorkContext<any>): Promise<SearchInformation[]> => {
		const titleResult = normalize(options.titleTransform(elements, ctx));
		const title = titleResult.text;
		if (!title) {
			throw new Error('题目为空，请查看题目是否为空，或者忽略此题');
		}
		const titleImages = titleResult.images;

		return await BackgroundProject.scripts.data.methods.searchAnswerInCaches(title, async () => {
			await $.sleep((options.period ?? 3) * 1000);
			const optResult = normalize(
				options.optionsTransform
					? options.optionsTransform(elements, ctx)
					: (ctx.elements.options ?? [])
							.filter(Boolean)
							.map((o: HTMLElement | undefined) => o!.innerText)
							.join('\n')
			);
			const questionHasImages =
				(titleImages?.length ?? 0) + (optResult.images?.length ?? 0) > 0 ||
				QUESTION_IMAGE_REGEX.test(title) ||
				QUESTION_IMAGE_REGEX.test(optResult.text);
			// 题目含图片但未开启图片题优化：此前为静默降级（原始 URL 发出后大概率搜不到），显式提示用户开启
			if (questionHasImages && !CommonProject.scripts.settings.cfg.imageOptimize && !imageOptimizeOffWarned) {
				imageOptimizeOffWarned = true;
				$message.warn({
					content: '检测到题目包含图片，但未开启「图片题优化」（通用-全局设置-高级设置中开启），图片题将无法搜题。',
					duration: 10
				});
			}
			const { env, imageUrls } = await buildAnswererEnv({
				type: ctx.type,
				title,
				options: optResult.text,
				titleImages,
				optionsImages: optResult.images,
				enableImageOptimize: CommonProject.scripts.settings.cfg.imageOptimize
			});
			// 已开启优化但全部图片转换失败（CORS/防盗链极端情况）：此前静默回退普通题，显式提示
			if (
				questionHasImages &&
				CommonProject.scripts.settings.cfg.imageOptimize &&
				imageUrls.length === 0 &&
				!imageConvertFailWarned
			) {
				imageConvertFailWarned = true;
				$message.warn({
					content: '题目图片下载或转换失败（可能跨域受限），本题将按普通题目搜索，图片题可能无法匹配。',
					duration: 10
				});
			}
			const searchInfos = await defaultAnswerWrapperHandler(options.answererWrappers, env);
			// 将 AI 答案中的 [图片N] 占位符还原为对应图片 URL，使选项匹配可以命中图片选项。
			// imageUrls 与实际上传的 env.images 严格同序（createImageSuggestion 单一数据源，含转换失败过滤）。
			// 覆盖服务端未还原的场景：标题图占位符 / 选项行数不对齐 / 第三方题库。
			if (imageUrls.length) {
				for (const info of searchInfos) {
					for (const res of info.results) {
						if (res.answer && res.answer.includes('[图片')) {
							res.answer = res.answer.replace(/\[图片(\d+)\]/g, (m, n) => imageUrls[Number(n) - 1] ?? m);
						}
					}
				}
			}
			return searchInfos;
		});
	};
}

/** 创建答题预处理信息 */
function workPreCheckMessage(
	options: CommonWorkOptions & {
		start_delay_seconds?: number;
		onrun: (opts: CommonWorkOptions) => void;
		/**
		 * 当没有题库配置时的回调
		 */
		onNoAnswererWrappers?: (opts: CommonWorkOptions) => void;
		/**
		 * 手动关闭时的回调
		 */
		onclose?: (opts: CommonWorkOptions, closedMessage: MessageElement) => void;
	}
) {
	const { onrun, onNoAnswererWrappers, onclose, ...opts } = options;

	if (opts.answererWrappers.length === 0) {
		onNoAnswererWrappers?.(opts);
		return answerWrapperEmptyWarning(0);
	} else {
		options.start_delay_seconds = options.start_delay_seconds ?? 5;
		return $message.info({
			duration: options.start_delay_seconds,
			content: h('span', [
				`将在 ${options.start_delay_seconds} 秒后自动答题，`,
				$ui.preventText({
					name: '点击取消',
					delay: options.start_delay_seconds,
					ondefault: (span) => {
						onrun(opts);
					},
					onprevent(span) {
						const closedMessage = $message.warn({
							content: '已关闭此次的自动答题，请手动开启或者忽略此警告。',
							duration: 0
						});
						if (closedMessage) {
							onclose?.(opts, closedMessage);
						}
					}
				})
			])
		});
	}
}
