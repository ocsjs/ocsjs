import { Project } from 'easy-us';
import { CommonProject } from './projects/common';
import { ZHSProject } from './projects/zhs';
import { CXProject } from './projects/cx';
import { BackgroundProject } from './projects/background';
import { IcveMoocProject } from './projects/icve';
import { ZJYProject } from './projects/zjy';
import { ICourseProject } from './projects/icourse';
import { YKTProject } from './projects/yuketang';

/** 导出所有的 OCS 核心模块 */
export * from '@ocsjs/core';
/** 导出启动函数，以及全局对象 */
export { start, $elements, $store } from 'easy-us';
/** 导出本包的核心脚本工程，开发者调试的时候使用 BackgroundProject 中的注入脚本，访问脚本 window 上下文 */
export { BackgroundProject } from './projects/background';
export { CommonProject } from './projects/common';
export { ZHSProject } from './projects/zhs';
export { CXProject } from './projects/cx';
export { ZJYProject } from './projects/zjy';
export { IcveMoocProject } from './projects/icve';
export { ICourseProject } from './projects/icourse';
export { YKTProject } from './projects/yuketang';
export { RenderScript } from './render';
export { logoSvg } from './utils/ui';
/** 文档站搜索结果预览复用真实 SearchInfosElement，不维护模拟渲染副本。 */
export { SearchInfosElement } from './elements/search.infos';

/**
 * 题库控件（SearchExtraFeature）算法统一聚合到 `Gui` 命名空间导出。
 * 供文档站题库控件编辑器通过 CDN（https://cdn.ocsjs.com/index.js）加载后复用同一套校验/渲染逻辑，
 * 保证编辑器预览与脚本实际渲染结果一致。
 * UMD 全局访问方式：window.OCS.Gui.validateReadonlyFeatures / window.OCS.Gui.createReadonlyFeaturesView
 */
export * as Gui from './utils/extra.features';

/**
 * 导出 EasyUs 默认内置，放置版本管理混乱。
 */
export * as EasyUS from 'easy-us';

export function definedProjects(): Project[] {
	return [
		ZHSProject,
		CXProject,
		IcveMoocProject,
		ZJYProject,
		ICourseProject,
		YKTProject,
		CommonProject,
		BackgroundProject
	];
}
