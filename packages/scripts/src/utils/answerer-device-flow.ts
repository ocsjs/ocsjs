import { AnswerWrapperParser, request } from '@ocsjs/core';
import type { AnswererWrapper } from '@ocsjs/core';
import { $store } from 'easy-us';

/**
 * 题库配置一键获取（OAuth 2.0 Device Authorization Grant / 设备授权流，RFC 8628）
 *
 * 方案文档：.codebuddy/plans/题库配置设备授权流-对接方案.md
 * 服务端对接：.codebuddy/plans/题库配置设备授权流-题库站交接文档.md
 *
 * 流程：
 * 1. 脚本经 GM_xmlhttpRequest 申请 device_code / user_code（页面 JS 不可见）
 * 2. 弹窗展示 user_code，用户到题库站授权页核对并批准
 * 3. 脚本按 interval 轮询 token 端点（GM_xmlhttpRequest），拿到 access_token
 * 4. 持 token 拉取题库配置（GM_xmlhttpRequest），写入 GM 存储
 *
 * 安全模型：
 * - device_code / access_token / 配置内容全程只经过扩展后台通道（GM_xmlhttpRequest）
 *   与脚本隔离世界，网课页 JS 物理不可见
 * - 网课页上下文唯一可接触的是 user_code（泄露无害：换 token 必须持有 device_code）
 * - token 存 GM 存储（按脚本隔离），支持 refresh_token 轮换续期
 */

/** 默认公共客户端 ID（题库站侧注册，无 client_secret） */
const DEFAULT_CLIENT_ID = 'ocs-userscript';
/** RFC 8628 device_code 授权类型 */
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export interface AnswererDeviceFlowProvider {
	/** 题库展示名，例如 '言溪题库' */
	name: string;
	/** OAuth 服务地址（issuer），如 'https://tk.enncy.cn'，仅 http/https */
	issuer: string;
	/** 客户端 ID，缺省 'ocs-userscript' */
	clientId?: string;
}

/** 设备码响应（RFC 8628 §3.2） */
export interface DeviceCodeInfo {
	device_code: string;
	user_code: string;
	verification_uri: string;
	verification_uri_complete?: string;
	/** device_code / user_code 有效期（秒） */
	expires_in: number;
	/** 最小轮询间隔（秒），缺省按 5 秒 */
	interval?: number;
}

/** token 集合（GM 存储持久化） */
export interface DeviceFlowTokens {
	access_token: string;
	refresh_token?: string;
	/** access_token 过期时间戳（毫秒） */
	expires_at: number;
}

let provider: AnswererDeviceFlowProvider | undefined;

/** 由入口脚本（entry.js）注册；未注册或参数非法时设备授权入口不显示 */
export function setAnswererDeviceFlowProvider(p?: AnswererDeviceFlowProvider) {
	provider = undefined;
	if (p && p.name && p.issuer) {
		try {
			const url = new URL(p.issuer);
			if (url.protocol === 'https:' || url.protocol === 'http:') {
				// 统一收敛为 origin，避免尾部路径/斜杠差异
				provider = { name: p.name, issuer: url.origin, clientId: p.clientId || DEFAULT_CLIENT_ID };
			}
		} catch {
			// issuer 非法，忽略
		}
	}
}

export function getAnswererDeviceFlowProvider() {
	return provider;
}

// ============================ token 存储（GM 存储，按脚本隔离） ============================

function tokensStoreKey(): string {
	return 'answerer.deviceflow.tokens.' + (provider ? new URL(provider.issuer).host : 'default');
}

export function loadDeviceFlowTokens(): DeviceFlowTokens | undefined {
	if (!provider) return undefined;
	return $store.get(tokensStoreKey());
}

function saveDeviceFlowTokens(tokens: DeviceFlowTokens) {
	$store.set(tokensStoreKey(), tokens);
}

/** 清空授权（用户重新授权 / 吊销后调用） */
export function clearDeviceFlowTokens() {
	if (!provider) return;
	$store.delete(tokensStoreKey());
}

// ============================ 底层请求（GM 通道 + anyStatus） ============================

/**
 * 统一设备流请求：anyStatus 模式（任何 HTTP 状态码均 resolve），
 * 由调用方按 status/body 处理 RFC 8628 的错误语义（authorization_pending 等 400 响应）。
 * 仅网络错误才会抛异常。
 */
async function deviceFlowRequest(
	url: string,
	opts: {
		method?: 'get' | 'post';
		data?: Record<string, any>;
		headers?: Record<string, string>;
	}
): Promise<{ status: number; body: any }> {
	const method = opts.method ?? 'post';
	// RFC 8628 要求 POST 使用 application/x-www-form-urlencoded 编码
	// （core request 仅在该 Content-Type 下序列化为表单，否则发送 JSON）
	const headers =
		method === 'post' ? { 'Content-Type': 'application/x-www-form-urlencoded', ...opts.headers } : opts.headers;
	// anyStatus 模式实际返回 { status, responseText }（request 泛型签名未覆盖该分支，此处断言）
	const res = (await request(url, {
		type: 'GM_xmlhttpRequest',
		method,
		data: opts.data ?? {},
		headers,
		responseType: 'text',
		anyStatus: true
	})) as unknown as { status: number; responseText: string };
	let body: any = {};
	try {
		body = JSON.parse(res.responseText || '{}');
	} catch {
		// 非 JSON 响应（网关错误页等），body 置空由调用方按 status 处理
	}
	return { status: res.status, body };
}

function requireProvider(): AnswererDeviceFlowProvider {
	if (!provider) throw new Error('未注册题库授权渠道');
	return provider;
}

/** 从 RFC 8628 错误响应中提取可读信息 */
function errorMessage(body: any, status: number, fallback: string): string {
	return body?.error_description || body?.error || `${fallback}（HTTP ${status}）`;
}

// ============================ ① 设备码申请 ============================

export async function requestDeviceCode(): Promise<DeviceCodeInfo> {
	const p = requireProvider();
	const { status, body } = await deviceFlowRequest(`${p.issuer}/oauth/device/code`, {
		data: { client_id: p.clientId }
	});
	if (status !== 200 || !body.device_code || !body.user_code) {
		throw new Error(errorMessage(body, status, '获取设备验证码失败'));
	}
	return body as DeviceCodeInfo;
}

// ============================ ② 轮询换 token ============================

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 轮询授权状态直到用户批准 / 拒绝 / 过期。
 *
 * @param device 设备码信息
 * @param handlers.onPending 每次轮询间隔回调（用于 UI 状态刷新，参数为当前间隔秒数）
 * @param handlers.isCancelled 取消信号（如配置弹窗被关闭），命中后抛出取消错误
 * @returns 成功 resolve token 集合（已持久化到 GM 存储）
 */
export async function pollDeviceToken(
	device: DeviceCodeInfo,
	handlers: {
		onPending?: (intervalSec: number) => void;
		isCancelled?: () => boolean;
	} = {}
): Promise<DeviceFlowTokens> {
	const p = requireProvider();
	let interval = Math.max(2, device.interval ?? 5);
	const deadline = Date.now() + device.expires_in * 1000;

	while (Date.now() < deadline) {
		if (handlers.isCancelled?.()) throw new Error('已取消授权。');
		await sleep(interval * 1000);
		if (handlers.isCancelled?.()) throw new Error('已取消授权。');

		const { status, body } = await deviceFlowRequest(`${p.issuer}/oauth/token`, {
			data: {
				grant_type: DEVICE_CODE_GRANT,
				device_code: device.device_code,
				client_id: p.clientId
			}
		});

		if (status === 200 && body.access_token) {
			const tokens: DeviceFlowTokens = {
				access_token: body.access_token,
				refresh_token: body.refresh_token,
				expires_at: Date.now() + (body.expires_in ?? 7200) * 1000
			};
			saveDeviceFlowTokens(tokens);
			return tokens;
		}

		switch (body?.error) {
			case 'authorization_pending':
				handlers.onPending?.(interval);
				break;
			case 'slow_down':
				interval += 5;
				handlers.onPending?.(interval);
				break;
			case 'access_denied':
				throw new Error('你已在题库站取消授权。');
			case 'expired_token':
				throw new Error('验证码已过期，请重新获取。');
			default:
				// 4xx（参数/客户端问题）直接失败；5xx/网关错误按 pending 继续等待
				if (status >= 400 && status < 500) {
					throw new Error(errorMessage(body, status, '授权失败'));
				}
				handlers.onPending?.(interval);
		}
	}
	throw new Error('验证码已过期，请重新获取。');
}

// ============================ ③ 刷新 token ============================

/**
 * 使用 refresh_token 换新 token（refresh_token 轮换时一并更新存储）。
 * 无 refresh_token 或刷新失败时清空授权并返回 undefined。
 */
export async function refreshDeviceFlowTokens(): Promise<DeviceFlowTokens | undefined> {
	const p = requireProvider();
	const current = loadDeviceFlowTokens();
	if (!current?.refresh_token) return undefined;

	const { status, body } = await deviceFlowRequest(`${p.issuer}/oauth/token`, {
		data: {
			grant_type: 'refresh_token',
			refresh_token: current.refresh_token,
			client_id: p.clientId
		}
	});

	if (status === 200 && body.access_token) {
		const tokens: DeviceFlowTokens = {
			access_token: body.access_token,
			// refresh_token 轮换：响应携带新值则更新，否则沿用旧值
			refresh_token: body.refresh_token ?? current.refresh_token,
			expires_at: Date.now() + (body.expires_in ?? 7200) * 1000
		};
		saveDeviceFlowTokens(tokens);
		return tokens;
	}

	// 刷新失败（refresh_token 失效/被吊销）：清空授权，引导重新一键配置
	clearDeviceFlowTokens();
	return undefined;
}

/**
 * 获取可用 access_token：临近过期（提前 60 秒）自动刷新。
 * 无法获得有效 token 时返回 undefined（调用方应引导重新授权）。
 */
export async function getValidDeviceFlowAccessToken(): Promise<string | undefined> {
	const tokens = loadDeviceFlowTokens();
	if (!tokens) return undefined;
	if (tokens.expires_at - Date.now() > 60_000) {
		return tokens.access_token;
	}
	const refreshed = await refreshDeviceFlowTokens();
	return refreshed?.access_token;
}

// ============================ ④ 拉取题库配置 ============================

/**
 * 持 access_token 拉取题库配置（AnswererWrapper[]）。
 * 401 时抛出带 `expired: true` 标记的错误，由调用方决定是否刷新重试。
 */
export async function fetchDeviceFlowAnswererConfig(accessToken: string): Promise<AnswererWrapper[]> {
	const p = requireProvider();
	const { status, body } = await deviceFlowRequest(`${p.issuer}/api/ocs/config`, {
		method: 'get',
		headers: { Authorization: 'Bearer ' + accessToken }
	});

	if (status === 401) {
		const err = new Error('授权已过期，请重新获取。');
		(err as any).expired = true;
		throw err;
	}
	if (status !== 200) {
		throw new Error(errorMessage(body, status, '获取题库配置失败'));
	}

	// 复用标准解析器校验：兼容数组 / JSON 字符串（已不支持远程订阅链接）
	const raw = Array.isArray(body) ? body : body?.config ?? body;
	return (await AnswerWrapperParser.from(raw)) as AnswererWrapper[];
}

/**
 * 安全约束校验（方案文档 §4.4）：设备流渠道下发的配置必须使用 GM_xmlhttpRequest 请求模式，
 * 否则搜题阶段 token 会经页面上下文暴露给网课平台。
 * @returns 不符合约束的题库名列表（空数组 = 通过）
 */
export function findInsecureDeviceFlowConfigs(aws: AnswererWrapper[]): string[] {
	return aws.filter((aw) => aw.type !== 'GM_xmlhttpRequest').map((aw) => aw.name || aw.url || '未命名题库');
}
