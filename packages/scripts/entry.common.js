/* eslint-disable no-undef */
/// <reference path="./global.d.ts" />

// 环境检测
if (
	[
		'GM_getTab',
		'GM_saveTab',
		'GM_setValue',
		'GM_getValue',
		'unsafeWindow',
		'GM_listValues',
		'GM_deleteValue',
		'GM_notification',
		'GM_xmlhttpRequest',
		'GM_getResourceText',
		'GM_addValueChangeListener',
		'GM_removeValueChangeListener'
	].some((api) => typeof Reflect.get(globalThis, api) === 'undefined')
) {
	const open = confirm(
		`OCS网课脚本不支持当前的脚本管理器（${GM_info.scriptHandler}）。` +
			'请前往 https://docs.ocsjs.com/docs/script 下载指定的脚本管理器，例如 “Scriptcat 脚本猫” 或者 “Tampermonkey 油猴”'
	);

	if (open) {
		window.location.href = 'https://docs.ocsjs.com/docs/script';
	}
	return;
}

const { start, definedProjects, CommonProject, RenderScript, logoSvg } = OCS;

// 预设题库配置 OAuth 设备授权流渠道（默认渠道，配置经 GM 加密通道同步，全程不在当前页面暴露）
// 题库站生产环境设备流服务端就绪前保持注释停用；未注册时一键获取入口不显示，用户走代码配置弹窗手动填写
// OCS.setAnswererDeviceFlowProvider({
// 	name: '言溪题库',
// 	issuer: 'https://tk.enncy.cn'
// });

const infos = GM_info;

(function () {
	'use strict';

	const projects = definedProjects();
	// 运行脚本
	start({
		OCS_TYPE: 'common',
		projects: projects,
		renderConfig: {
			renderScript: RenderScript,
			styles: [STYLE],
			defaultPanelName: CommonProject.scripts.guide.namespace,
			title: `${logoSvg} OCS 全域名通用版 <span style="font-size: 12px; color: #969696;">v${infos.script.version}</span>`,
			edgeIcon: logoSvg,
			edgeIconVersion: infos.script.version
		},
		updatePage:
			GM_info.scriptHandler === 'Tampermonkey'
				? 'https://greasyfork.org/zh-CN/scripts/481438'
				: 'https://scriptcat.org/zh-CN/script-show-page/1398'
	});
})();
