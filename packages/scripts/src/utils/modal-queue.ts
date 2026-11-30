import { $modal } from 'easy-us';
import type { ModalAttrs } from 'easy-us/lib/interfaces/custom-window';

/**
 * 全局模态框队列（$modalq）
 *
 * 背景：easy-us 的 $modal 各调用点独立弹出，z-index 完全相同，多个弹窗同屏时按 DOM 顺序叠加、
 * 互相遮挡（典型冲突：配置同步冲突弹窗与更新通知在页面加载后 1~5 秒时间窗重叠）。
 *
 * 本模块在 ocsjs 侧对 $modal 做队列包装：同一时间只展示一个弹窗，其余按优先级排队，
 * 当前弹窗关闭后自动弹出下一个。
 *
 * 设计要点（均已对照 easy-us@1.1.3 源码核实）：
 * - 释放信号：easy-us 在 确认/取消/遮罩点击 路径都会触发 attrs.onClose 并移除 wrapper；
 *   但 attrs.duration 自动关闭 与 调用方直接 wrapper.remove() 不会触发 onClose，
 *   因此额外用轮询检测元素断连作为兜底释放信号。
 * - 跨 frame：iframe 内调用 $modal 由 easy-us 经 cors 转发到顶层窗口弹出，
 *   onClose 会通过 cors 回调触发，队列释放正常；但 handle.el 为空，handle.close()
 *   无法移除远端弹窗（仅释放队列），调用方需自行保证在顶层窗口使用。
 *
 * 方案文档：.codebuddy/plans/modal-global-queue-plan.md
 */

export type QueuedModalType = 'confirm' | 'alert' | 'prompt' | 'simple';

export interface QueuedModalOptions {
	/** 优先级，数字越大越先弹出，同级 FIFO，默认 0。建议：验证码/拦截引导=10，配置同步冲突=8，学习确认=5，更新通知=1 */
	priority?: number;
	/** 去重标识：队列中（含正在展示的）已存在同 id 弹窗时，合并参数并返回同一个 handle */
	id?: string;
	/** 最大展示秒数，从实际弹出时开始计时，超时自动关闭（按 onClose 流程释放队列） */
	maxDuration?: number;
	/** 实际弹出时回调（排队等待期间不触发），可用于在弹窗可见后才启动倒计时等逻辑 */
	onShow?: () => void;
}

export interface ModalHandle {
	/** 弹窗 wrapper 元素（仅展示中存在；排队中/已关闭/iframe 转发场景为 undefined） */
	readonly el?: HTMLDivElement;
	/** pending：排队中；active：展示中；closed：已关闭 */
	readonly state: 'pending' | 'active' | 'closed';
	/**
	 * 主动关闭：排队中则直接出队丢弃；展示中则移除弹窗。
	 * 两种情况都会触发原始 onClose（语义统一为“弹窗不会（再）展示”）并 resolve closed Promise
	 */
	close(): void;
	/** 关闭后 resolve（无论以何种方式关闭） */
	readonly closed: Promise<void>;
}

/** 队列长度上限，超过时丢弃新请求，防止异常循环刷弹窗拖垮页面 */
const MAX_QUEUE_LENGTH = 10;
/** 元素断连兜底检测间隔（ms） */
const DISCONNECT_POLL_INTERVAL = 500;

class QueuedModal implements ModalHandle {
	state: 'pending' | 'active' | 'closed' = 'pending';
	el?: HTMLDivElement;
	closed: Promise<void>;
	/** 用户传入的原始 onClose，在包装层释放队列后调用 */
	originalOnClose?: ModalAttrs['onClose'];
	private resolveClosed!: () => void;
	private maxDurationTimer?: ReturnType<typeof setTimeout>;
	private disconnectPoller?: ReturnType<typeof setInterval>;

	constructor(public type: QueuedModalType, public attrs: ModalAttrs, public opts: QueuedModalOptions) {
		// 构造时即捕获原始 onClose，保证排队中被丢弃/取消的场景也能触发消费方的收尾逻辑
		this.originalOnClose = attrs.onClose;
		this.closed = new Promise<void>((resolve) => {
			this.resolveClosed = resolve;
		});
	}

	get priority() {
		return this.opts.priority ?? 0;
	}

	close() {
		this._finish('manual');
	}

	/** 标记关闭并释放队列（幂等）。reason 仅用于区分 onClose 的调用上下文 */
	_finish(reason: 'onClose' | 'manual' | 'disconnected', thisArg?: unknown, value?: string) {
		if (this.state === 'closed') {
			return;
		}
		const wasActive = activeItem === this;
		this.state = 'closed';
		if (wasActive) {
			activeItem = null;
		} else {
			const index = pendingQueue.indexOf(this);
			if (index !== -1) {
				pendingQueue.splice(index, 1);
			}
		}
		clearTimeout(this.maxDurationTimer);
		clearInterval(this.disconnectPoller);
		// 兜底移除元素（pending 态 el 为空；正常关闭时 easy-us 已移除，此处为无操作）
		this.el?.remove();
		this.resolveClosed();
		// 所有关闭路径都触发原始 onClose，语义统一为“弹窗不会（再）展示”，供消费方收尾：
		// - onClose 路径：由包装函数透传（保留 easy-us 的 this 与输入框 value）
		// - manual/断连兜底路径：此处补触发（easy-us 的 duration 自动关闭本就不触发 onClose，此处统一触发）
		if (reason === 'onClose') {
			this.originalOnClose?.apply(thisArg, [value]);
		} else {
			this.originalOnClose?.call(this.attrs);
		}
		// 关闭后立即调度下一个
		queueMicrotask(drain);
	}

	/** 实际弹出（由 drain 调用） */
	_show() {
		this.state = 'active';
		const item = this;
		const wrappedAttrs: ModalAttrs = {
			...this.attrs,
			onClose(this: unknown, value?: string) {
				item._finish('onClose', this, value);
			}
		};
		this.el = $modal[this.type](wrappedAttrs) ?? undefined;
		// 兜底：duration 自动关闭、调用方直接 remove() 等不触发 onClose 的路径，通过断连检测释放队列
		if (this.el) {
			this.disconnectPoller = setInterval(() => {
				if (this.el && !this.el.isConnected) {
					this._finish('disconnected');
				}
			}, DISCONNECT_POLL_INTERVAL);
		}
		if (this.opts.maxDuration && this.opts.maxDuration > 0) {
			this.maxDurationTimer = setTimeout(() => this.close(), this.opts.maxDuration * 1000);
		}
		this.opts.onShow?.();
	}
}

let activeItem: QueuedModal | null = null;
const pendingQueue: QueuedModal[] = [];

function drain() {
	if (activeItem || pendingQueue.length === 0) {
		return;
	}
	const item = pendingQueue.shift()!;
	activeItem = item;
	item._show();
}

function enqueue(type: QueuedModalType, attrs: ModalAttrs, opts: QueuedModalOptions = {}): ModalHandle {
	// id 去重：合并最新参数，返回同一个 handle（复用 ui.ts currentGuide 的“重复调用仅更新参数”语义）
	if (opts.id) {
		const existing =
			(activeItem?.opts.id === opts.id ? activeItem : undefined) ??
			pendingQueue.find((item) => item.opts.id === opts.id);
		if (existing) {
			existing.attrs = { ...existing.attrs, ...attrs };
			existing.originalOnClose = existing.attrs.onClose;
			return existing;
		}
	}

	const item = new QueuedModal(type, attrs, opts);

	if (pendingQueue.length >= MAX_QUEUE_LENGTH) {
		console.warn('[$modalq] 弹窗队列已满，丢弃新请求：', attrs.title ?? attrs.content);
		// 直接关闭（未入队、未展示，不会触发 onClose），保证调用方的 closed Promise 正常 resolve
		item._finish('manual');
		return item;
	}

	// 按优先级降序插入，同级保持 FIFO
	const insertIndex = pendingQueue.findIndex((queued) => queued.priority < item.priority);
	if (insertIndex === -1) {
		pendingQueue.push(item);
	} else {
		pendingQueue.splice(insertIndex, 0, item);
	}
	drain();
	return item;
}

/**
 * 全局队列版 $modal，API 与 easy-us $modal 一致，返回 ModalHandle 替代 HTMLDivElement。
 * 同一时间只展示一个弹窗，其余按优先级排队，当前弹窗关闭后自动弹出下一个。
 */
export const $modalq = {
	confirm: (attrs: ModalAttrs, opts?: QueuedModalOptions) => enqueue('confirm', attrs, opts),
	alert: (attrs: ModalAttrs, opts?: QueuedModalOptions) => enqueue('alert', attrs, opts),
	prompt: (attrs: ModalAttrs, opts?: QueuedModalOptions) => enqueue('prompt', attrs, opts),
	simple: (attrs: ModalAttrs, opts?: QueuedModalOptions) => enqueue('simple', attrs, opts),
	/** 当前是否有弹窗正在展示或排队 */
	isBusy: () => activeItem !== null || pendingQueue.length > 0,
	/** 关闭全部弹窗并清空队列（调试用） */
	closeAll: () => {
		activeItem?.close();
		for (const item of [...pendingQueue]) {
			item.close();
		}
	}
};
