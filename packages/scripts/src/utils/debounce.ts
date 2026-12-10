/**
 * 防抖：延迟 wait 毫秒后执行，期间重复调用会重置计时。
 * 与 lodash debounce 的默认（trailing）行为一致。
 */
export function debounce<T extends (...args: any[]) => void>(fn: T, wait: number): (...args: Parameters<T>) => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return function (this: any, ...args: Parameters<T>) {
		clearTimeout(timer);
		timer = setTimeout(() => fn.apply(this, args), wait);
	};
}
