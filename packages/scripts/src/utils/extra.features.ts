import { h, $ui } from 'easy-us';
import { request } from '@ocsjs/core';
import type { AnswererWrapper, ExtraFeatureAction, ExtraFeaturePlacement, SearchExtraFeature } from '@ocsjs/core';
import { parseSafeHttpUrl } from './url';

/** 第二版稳定版只有只读展示和安全链接，不包含任何业务请求执行器。 */
const FEATURE_COLORS = ['blue', 'gray', 'red', 'green', 'orange'];
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/;
const MAX_TOTAL_FEATURES = 50;
const MAX_CHILDREN = 10;
const FEATURE_FIELDS: Record<string, string[]> = {
	text: ['type', 'text', 'label', 'color', 'tooltip', 'placement', 'html'],
	progress: ['type', 'value', 'max', 'color', 'width', 'tooltip', 'placement', 'html'],
	alert: ['type', 'level', 'text', 'tooltip', 'placement', 'html'],
	button: [
		'type',
		'label',
		'icon',
		'tooltip',
		'color',
		'variant',
		'size',
		'shape',
		'disabled',
		'href',
		'width',
		'action',
		'placement',
		'html'
	],
	divider: ['type', 'text', 'tooltip', 'placement', 'html'],
	row: ['type', 'justify', 'gap', 'tooltip', 'children', 'placement', 'html']
};

const isPlainObject = (value: unknown): value is Record<string, any> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const clampString = (value: unknown, max: number): string | undefined =>
	typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
const clampWidth = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isFinite(value) ? Math.min(160, Math.max(24, Math.round(value))) : undefined;

function validateColor(raw: unknown): string | undefined {
	if (typeof raw !== 'string') return undefined;
	if (FEATURE_COLORS.includes(raw) || HEX_COLOR_RE.test(raw)) return raw;
	const match = RGB_COLOR_RE.exec(raw);
	if (match && [match[1], match[2], match[3]].every((part) => Number(part) <= 255)) return raw;
	return undefined;
}

function applyColor(el: HTMLElement, color?: string): void {
	if (!color) return;
	if (FEATURE_COLORS.includes(color)) el.classList.add(color);
	else el.style.color = color;
}

function applyTooltip<T extends HTMLElement>(el: T, tooltip?: string): T {
	if (!tooltip) return el;
	const escaped = tooltip
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
	el.title = escaped;
	$ui.tooltip(el);
	if (el.hasAttribute('title')) el.title = tooltip;
	return el;
}

function safeUrl(value: unknown): string | undefined {
	return parseSafeHttpUrl(value)?.toString();
}

/**
 * 固定只读白名单校验。调用方不能通过选项重新开放 input/select/request/modal/copy/html。
 */
export function validateReadonlyFeatures(
	raw: unknown,
	placement: ExtraFeaturePlacement,
	onWarn?: (reason: string) => void,
	sharedBudget?: { remaining: number; warned: boolean }
): SearchExtraFeature[] {
	if (!Array.isArray(raw)) {
		onWarn?.('features 必须为数组');
		return [];
	}
	if (raw.length > MAX_CHILDREN) onWarn?.(`每个位置最多显示 ${MAX_CHILDREN} 个顶层控件`);
	const result: SearchExtraFeature[] = [];
	const budget = sharedBudget ?? { remaining: MAX_TOTAL_FEATURES, warned: false };

	for (const item of raw.slice(0, MAX_CHILDREN)) {
		if (budget.remaining <= 0) {
			if (!budget.warned) {
				onWarn?.(`控件总数不能超过 ${MAX_TOTAL_FEATURES}`);
				budget.warned = true;
			}
			break;
		}
		budget.remaining--;
		const warn = (reason: string) => {
			console.warn('[readonly-features] 丢弃非法控件项：' + reason, item);
			onWarn?.(`${isPlainObject(item) ? item.type : typeof item}：${reason}`);
		};
		if (!isPlainObject(item)) {
			warn('不是对象');
			continue;
		}
		if (item.html === true) {
			warn('只读控件不支持 html');
			continue;
		}
		if (item.html !== undefined && typeof item.html !== 'boolean') {
			warn('html 必须为 boolean');
			continue;
		}
		if (sharedBudget && (item.type === 'row' || item.type === 'divider')) {
			warn('row 内不允许嵌套 row/divider');
			continue;
		}
		const allowedFields = FEATURE_FIELDS[item.type];
		const unknownFields = allowedFields ? Object.keys(item).filter((key) => !allowedFields.includes(key)) : [];
		if (unknownFields.length) {
			warn('包含白名单外字段：' + unknownFields.join(', '));
			continue;
		}
		const tooltip = clampString(item.tooltip, 200);
		if (item.tooltip !== undefined && !tooltip) {
			warn('tooltip 必须为 1–200 字符的纯文本');
			continue;
		}
		if (item.placement !== undefined) {
			if (
				!Array.isArray(item.placement) ||
				item.placement.some((value) => value !== 'search-result' && value !== 'answerer-list')
			) {
				warn('placement 包含非法位置');
				continue;
			}
			if (item.placement.includes(placement) === false) continue;
		}
		const color = validateColor(item.color);
		const placementList = item.placement as ExtraFeaturePlacement[] | undefined;

		switch (item.type) {
			case 'text': {
				const text = clampString(item.text, 200);
				if (!text) {
					warn('text 缺失或超长');
					continue;
				}
				result.push({
					type: 'text',
					text,
					label: clampString(item.label, 200),
					color,
					tooltip,
					placement: placementList
				});
				break;
			}
			case 'progress': {
				const value = item.value;
				const max = item.max === undefined ? undefined : item.max;
				if (typeof value !== 'number' || !Number.isFinite(value)) {
					warn('progress value 非法');
					continue;
				}
				if (max !== undefined && (typeof max !== 'number' || !Number.isFinite(max) || max <= 0)) {
					warn('progress max 非法');
					continue;
				}
				result.push({
					type: 'progress',
					value,
					max,
					color,
					width: clampWidth(item.width),
					tooltip,
					placement: placementList
				});
				break;
			}
			case 'alert': {
				const levels = ['success', 'info', 'warn', 'error'];
				const text = clampString(item.text, 500);
				if (!levels.includes(item.level) || !text) {
					warn('alert level/text 非法');
					continue;
				}
				result.push({ type: 'alert', level: item.level, text, tooltip, placement: placementList });
				break;
			}
			case 'button': {
				const label = clampString(item.label, 200);
				const href = item.href === undefined ? undefined : safeUrl(item.href);
				if (item.href !== undefined && !href) {
					warn('button href 必须是安全的 HTTP/HTTPS 绝对地址');
					continue;
				}
				let action: ExtraFeatureAction | undefined;
				if (item.action !== undefined) {
					if (
						!isPlainObject(item.action) ||
						item.action.kind !== 'link' ||
						Object.keys(item.action).some((key) => key !== 'kind' && key !== 'url') ||
						!safeUrl(item.action.url)
					) {
						warn('button 仅支持安全 link 动作，且 action 不得包含其他字段');
						continue;
					}
					action = { kind: 'link', url: safeUrl(item.action.url)! };
				}
				if (!label || (!href && !action)) {
					warn('button 必须提供 label 以及 href 或 action.link');
					continue;
				}
				if (item.variant !== undefined && !['primary', 'outline', 'text', 'secondary'].includes(item.variant)) {
					warn('button variant 非法');
					continue;
				}
				if (item.size !== undefined && !['mini', 'small', 'medium', 'large'].includes(item.size)) {
					warn('button size 非法');
					continue;
				}
				if (item.shape !== undefined && !['square', 'circle', 'round'].includes(item.shape)) {
					warn('button shape 非法');
					continue;
				}
				if (item.disabled !== undefined && typeof item.disabled !== 'boolean') {
					warn('button disabled 必须为 boolean');
					continue;
				}
				result.push({
					type: 'button',
					label,
					icon: clampString(item.icon, 8),
					tooltip,
					color,
					variant: ['primary', 'outline', 'text', 'secondary'].includes(item.variant) ? item.variant : 'secondary',
					size: ['mini', 'small', 'medium', 'large'].includes(item.size) ? item.size : 'small',
					shape: ['square', 'circle', 'round'].includes(item.shape) ? item.shape : 'square',
					disabled: item.disabled === true,
					href,
					width: clampWidth(item.width),
					action,
					placement: placementList
				});
				break;
			}
			case 'divider':
				result.push({
					type: 'divider',
					text: clampString(item.text, 200),
					tooltip,
					placement: placementList
				});
				break;
			case 'row': {
				const justifyValues = ['flex-start', 'center', 'flex-end', 'space-between'];
				if (item.justify !== undefined && !justifyValues.includes(item.justify)) {
					warn('row justify 非法');
					continue;
				}
				if (Array.isArray(item.children) && item.children.length > MAX_CHILDREN) {
					onWarn?.(`每个 row 最多显示 ${MAX_CHILDREN} 个子控件`);
				}
				const children = Array.isArray(item.children) ? item.children.slice(0, MAX_CHILDREN) : [];
				const validatedChildren = validateReadonlyFeatures(children, placement, onWarn, budget) as Exclude<
					SearchExtraFeature,
					{ type: 'row' | 'divider' }
				>[];
				if (validatedChildren.length === 0) {
					warn('row children 为空或全部非法');
					continue;
				}
				const gap =
					typeof item.gap === 'number' && Number.isFinite(item.gap)
						? Math.min(24, Math.max(0, Math.round(item.gap)))
						: undefined;
				result.push({
					type: 'row',
					justify: item.justify,
					gap,
					tooltip,
					children: validatedChildren,
					placement: placementList
				});
				break;
			}
			default:
				warn('只读控件不支持类型 ' + item.type);
		}
	}
	return result;
}

export interface ReadonlyFeaturesRenderContext {
	placement: ExtraFeaturePlacement;
}

export interface ReadonlyFeaturesView {
	body: HTMLElement;
	hasFeatures: () => boolean;
	update: (features: unknown) => void;
	getErrors: () => string[];
}

export function createReadonlyFeaturesView(ctx: ReadonlyFeaturesRenderContext): ReadonlyFeaturesView {
	const classPrefix = ctx.placement === 'answerer-list' ? 'gui-extra' : 'search-extra';
	const featureClass = (name: string) => `${classPrefix}-${name}`;
	const body = h('div', {
		className: featureClass(ctx.placement === 'answerer-list' ? 'boddy' : 'body'),
		style: { display: 'none' }
	});
	let visibleFeatures: SearchExtraFeature[] = [];
	let lastErrors: string[] = [];

	const renderButton = (feature: Extract<SearchExtraFeature, { type: 'button' }>): HTMLElement | undefined => {
		const href = feature.href ?? feature.action?.url;
		if (!href) return undefined;
		const className = [
			featureClass('btn'),
			feature.variant ?? 'secondary',
			feature.size ?? 'small',
			feature.shape ?? 'square',
			feature.disabled ? 'disabled' : ''
		]
			.filter(Boolean)
			.join(' ');
		const link = h(
			'a',
			{ className, href, target: '_blank', rel: 'noopener noreferrer' },
			[feature.icon ? feature.icon + ' ' : '', feature.label].join('')
		);
		if (feature.width) link.style.width = feature.width + 'px';
		if (feature.disabled) {
			link.setAttribute('aria-disabled', 'true');
			link.tabIndex = -1;
		}
		applyColor(link, feature.color);
		link.onclick = (event) => {
			event.stopPropagation();
			if (feature.disabled) event.preventDefault();
		};
		return link;
	};

	const renderStatic = (feature: SearchExtraFeature): HTMLElement | undefined => {
		switch (feature.type) {
			case 'text': {
				const el = h('span', { className: featureClass('text') });
				applyColor(el, feature.color);
				if (feature.label) el.append(h('span', { className: featureClass('label') }, feature.label));
				el.append(h('span', feature.text));
				return el;
			}
			case 'progress': {
				const max = feature.max ?? 100;
				const el = h('progress', {
					className: featureClass('progress'),
					max,
					value: Math.min(feature.value, max)
				});
				if (feature.width) el.style.width = feature.width + 'px';
				applyColor(el, feature.color);
				return el;
			}
			case 'alert':
				return h('div', { className: featureClass('alert') + ' ' + feature.level }, feature.text);
			case 'divider':
				return h(
					'span',
					{ className: featureClass('divider') + (feature.text ? ' with-text' : '') },
					feature.text ? [h('span', { className: featureClass('divider-text') }, feature.text)] : []
				);
			case 'row': {
				const el = h('div', { className: featureClass('row') });
				if (feature.justify) el.style.justifyContent = feature.justify;
				if (feature.gap !== undefined) el.style.gap = feature.gap + 'px';
				for (const child of feature.children) {
					const childEl = child.type === 'button' ? renderButton(child) : renderStatic(child);
					if (childEl) el.append(applyTooltip(childEl, child.tooltip));
				}
				return el;
			}
		}
	};

	function update(raw: unknown): void {
		lastErrors = [];
		const features = validateReadonlyFeatures(raw, ctx.placement, (reason) => lastErrors.push(reason));
		visibleFeatures = features;
		body.innerHTML = '';
		for (const feature of features) {
			const el = feature.type === 'button' ? renderButton(feature) : renderStatic(feature);
			if (el) body.append(applyTooltip(el, feature.tooltip));
		}
		if (lastErrors.length) {
			body.append(h('div', { className: featureClass('warnings') }, lastErrors.join('\n')));
		}
		body.style.display = features.length || lastErrors.length ? '' : 'none';
	}

	return { body, hasFeatures: () => visibleFeatures.length > 0, update, getErrors: () => lastErrors };
}

function resolveEnvPlaceholders(text: string, env: Record<string, any>): string {
	return text.replace(/\$\{(.*?)\}/g, (_, key) => String(env[key] ?? ''));
}

export class AnswererGuiSecurityError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AnswererGuiSecurityError';
	}
}

export function resolveAnswererGuiUrl(item: AnswererWrapper, env: Record<string, any> = {}): URL {
	if (!item.gui) throw new Error('未配置 gui 控件地址');
	const guiUrl = parseSafeHttpUrl(resolveEnvPlaceholders(item.gui, env));
	const answererUrl = parseSafeHttpUrl(item.url);
	if (!guiUrl || !answererUrl || guiUrl.origin !== answererUrl.origin) {
		throw new AnswererGuiSecurityError('GUI 地址必须与题库接口同源，且均为有效的 HTTP/HTTPS 绝对地址');
	}
	return guiUrl;
}

export interface AnswererGuiData {
	features: unknown;
	url: string;
}

/** 拉取只读控件；不复制搜索 headers，不开放业务动作端点。 */
export async function fetchAnswererGui(item: AnswererWrapper, env: Record<string, any> = {}): Promise<AnswererGuiData> {
	const guiUrl = resolveAnswererGuiUrl(item, env);
	const res = (await request(guiUrl.toString(), {
		type: item.type ?? 'fetch',
		method: 'get',
		data: {},
		headers: { Accept: 'application/json' },
		responseType: 'text',
		anyStatus: true,
		timeout: 15_000
	})) as unknown as { status: number; responseText: string; finalUrl?: string };
	if (new TextEncoder().encode(res.responseText).byteLength > 1_000_000) {
		throw new Error('控件接口响应超过 1MB 限制');
	}
	const finalUrl = parseSafeHttpUrl(res.finalUrl || guiUrl.toString());
	if (!finalUrl || finalUrl.origin !== guiUrl.origin) {
		throw new AnswererGuiSecurityError('GUI 响应被重定向到不同源地址，已拒绝显示控件');
	}
	if (res.status < 200 || res.status >= 300) throw new Error(`控件拉取失败（HTTP ${res.status}）`);
	let data: unknown;
	try {
		data = JSON.parse(res.responseText || '{}');
	} catch {
		throw new Error('控件接口返回的不是合法 JSON');
	}
	if (!isPlainObject(data) || !Array.isArray(data.features)) {
		throw new Error('控件接口响应必须包含 features 数组');
	}
	if ('actions' in data) throw new Error('只读 GUI 不支持响应级 actions');
	return { features: data.features, url: finalUrl.toString() };
}
