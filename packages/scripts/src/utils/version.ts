/**
 * 极简版本号工具（替代 semver 的 gt/valid 两个函数）。
 *
 * 支持标准 x.y.z 及可选预发布后缀（x.y.z-alpha.1），满足脚本更新检测场景。
 * 规则与 semver 一致：主/次/修订号逐段数值比较；带预发布后缀的版本低于同号正式版。
 */

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** 校验是否符合 semver 版本书写规范（x.y.z 或 x.y.z-预发布标识） */
export function isValidVersion(version: string): boolean {
	return VERSION_RE.test(version.trim());
}

/** 比较版本 a 是否大于 b */
export function isVersionGreater(a: string, b: string): boolean {
	const pa = a.trim().match(VERSION_RE);
	const pb = b.trim().match(VERSION_RE);
	// 非法版本号不参与比较
	if (!pa || !pb) {
		return false;
	}
	for (let i = 1; i <= 3; i++) {
		const diff = Number(pa[i]) - Number(pb[i]);
		if (diff !== 0) {
			return diff > 0;
		}
	}
	const preA = pa[4];
	const preB = pb[4];
	// 正式版 > 同号预发布版
	if (!preA && preB) {
		return true;
	}
	if (preA && !preB) {
		return false;
	}
	if (preA && preB) {
		// 预发布标识逐段比较：数字段按数值，其余按字典序；数字段小于非数字段
		const idsA = preA.split('.');
		const idsB = preB.split('.');
		for (let i = 0; i < Math.max(idsA.length, idsB.length); i++) {
			const segA = idsA[i];
			const segB = idsB[i];
			// 标识符更多的一方更大
			if (segA === undefined) {
				return false;
			}
			if (segB === undefined) {
				return true;
			}
			const numA = /^\d+$/.test(segA);
			const numB = /^\d+$/.test(segB);
			if (numA && numB) {
				const diff = Number(segA) - Number(segB);
				if (diff !== 0) {
					return diff > 0;
				}
			} else if (numA !== numB) {
				// 数字段小于非数字段
				return !numA;
			} else if (segA !== segB) {
				return segA > segB;
			}
		}
	}
	return false;
}
