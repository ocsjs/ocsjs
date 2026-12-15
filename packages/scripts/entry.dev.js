/* eslint-disable no-undef, max-len */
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

// 预设题库配置设备授权流渠道（OAuth 2.0 Device Authorization Grant，配置经 GM 加密通道同步，全程不在当前页面暴露）
// 本地调试：issuer 指向本地题库服务；联调上线前需改回 https://tk.enncy.cn 并同步到 entry.js / entry.common.js
// 题库站生产环境设备流服务端就绪前保持注释停用；未注册时一键获取入口不显示，用户走代码配置弹窗手动填写
// OCS.setAnswererDeviceFlowProvider({
// 	name: '言溪题库 本地',
// 	issuer: 'http://localhost:3023'
// });

const infos = GM_info;

(function () {
	'use strict';

	const projects = definedProjects();

	// 运行脚本
	start({
		OCS_TYPE: 'dev',
		projects: projects,
		renderConfig: {
			renderScript: RenderScript,
			styles: [GM_getResourceText('STYLE')],
			defaultPanelName: CommonProject.scripts.guide.namespace,
			title: `${logoSvg} OCS <span style="font-size: 12px; color: #969696;">DEV v${infos.script.version}</span>`,
			edgeIcon: logoSvg,
			edgeIconVersion: infos.script.version
		},
		updatePage: 'https://docs.ocsjs.com/docs/update'
	});
})();
