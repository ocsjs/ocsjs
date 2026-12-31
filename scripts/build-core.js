// @ts-check

const { series } = require('gulp');
const del = require('del');
const util = require('util');
const { version } = require('../package.json');
/** @type {(...args: any[])=> Promise<void>} */
const execOut = util.promisify(require('./utils').execOut);
const { createUserScript, createMetaFile } = require('../packages/utils');
const path = require('path');
const dotenv = require('dotenv');
const fs = require('fs');
const { build: buildStyle } = require('./build-style');

dotenv.config();

const distPath = process.env.BUILD_PATH || '../dist';
console.log('BUILD_PATH: ', distPath);
const distResolvedPath = path.resolve(__dirname, distPath);

function cleanOutput() {
	return del([distPath, '../lib'], { force: true });
}

async function testResolver() {
	await execOut('tsx ../tests/resolver.test.ts');
}

async function buildPackages() {
	await execOut('tsc', { cwd: '../packages/core' });
	await execOut('vite build', { cwd: '../packages/core' });
	await execOut('tsc', { cwd: '../packages/scripts' });
	await execOut('vite build', { cwd: '../packages/scripts' });

	// 基于 sourcemap 重构 dist/index.js 可读性布局：第三方库单行化 + 模块边界注释
	const { injectModuleBoundaryComments } = require('./utils');
	await injectModuleBoundaryComments(path.join(distResolvedPath, 'index.js'), path.resolve(__dirname, '..'));
}

const CSS_PATH = path.join(__dirname, '../packages/scripts/assets/css/style.css');

/**
 * 加载 dist 产物（清除 require 缓存，供 dev 监听模式重复调用）
 * @returns {import('../packages/scripts/src/index')}
 */
function loadDistOcs() {
	const distIndex = path.join(distPath, 'index.js');
	delete require.cache[require.resolve(distIndex)];
	// @ts-ignore
	return require(distIndex);
}

/** @return {import('../packages/utils').CreateOptions} */
function createOptions(ocs) {
	const { CXProject, ZHSProject, ZJYProject, IcveMoocProject, ICourseProject, YKTProject } = ocs;
	const projectList = [CXProject, ZHSProject, ZJYProject, IcveMoocProject, ICourseProject, YKTProject]
		.map((s) => `【${s.name}】`)
		.join(' ');

	const matchMetadata = Array.from(
		new Set(
			ocs
				.definedProjects()
				.map((p) => (p.domains || []).map((d) => `*://*.${d}/*`))
				.flat()
		)
	);

	return {
		parseRequire: true,
		parseResource: true,
		/**
		 * 样式表单行化（仅去空白，不改写规则），消除脚本中的"CSS 密墙"；源码见 packages/scripts/assets/css。
		 * 注意必须转义模板字符串特殊字符：esbuild 会把 CSS 中的 emoji 等字符转写为 \1f53d 这类
		 * CSS 转义序列，直接嵌入模板字符串会因八进制转义（\1）报 SyntaxError。
		 */
		resourceBuilder: (key, value) => {
			const css = require('./utils')
				.minifyCssToSingleLine(value)
				// 转义模板字符串特殊字符（运行时字符串与 CSS 原文一致）
				.replace(/\\/g, '\\\\')
				.replace(/`/g, '\\`')
				.replace(/\$\{/g, '\\${');
			return (
				`// ── [资源] ${key}: 界面样式表（单行压缩，源码: packages/scripts/assets/css/style.less） ──\n` +
				`const ${key} = \`${css}\`;`
			);
		},
		metaDataFormatter: {
			header: '==UserScript==',
			footer: '==/UserScript==',
			prefix: '// ',
			symbol: '@',
			gap: '\t'.repeat(4)
		},
		metadata: {
			name: 'OCS 网课助手',
			version: version,
			description: [
				'OCS(online-course-script) 网课助手，官网 https://docs.ocsjs.com ，专注于帮助大学生从网课中释放出来',
				'让自己的时间把握在自己的手中，拥有人性化的操作页面，流畅的步骤提示，支持 ',
				projectList,
				'等网课的学习，作业。具体的功能请查看脚本悬浮窗中的教程页面。'
			].join(' '),
			author: 'enncy',
			license: 'MIT',
			namespace: 'https://enncy.cn',
			homepage: 'https://docs.ocsjs.com',
			source: 'https://github.com/ocsjs/ocsjs',
			icon: 'https://cdn.ocsjs.com/logo.png',
			connect: [
				'enncy.cn',
				'icodef.com',
				'ocsjs.com',
				'zerrorai.com',
				'localhost',
				'127.0.0.1',
				// 智慧树阿里云资源，应用： 图片题资源访问
				'aliyuncs.com',
				// 网易资源，应用：中国大学MOOC图片题资源访问
				'127.net'
			],
			match: matchMetadata,
			grant: [
				'GM_info',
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
			],
			require: [path.join(__dirname, distPath, 'index.js')],
			resource: [`STYLE ${CSS_PATH}`],
			'run-at': 'document-start',
			antifeature: 'payment'
		},
		entry: path.join(__dirname, '../packages/scripts/entry.js'),
		dist: path.join(__dirname, distPath, 'ocs.user.js')
	};
}

/**
 * 生成开发调试脚本（ocs.dev.user.js）。
 * entry.dev.js 的内容会被原样内联进用户脚本（script.builder.ts），
 * 因此 entry 文件改动后必须重新执行本函数，Tampermonkey 中才能拿到最新入口代码。
 */
async function createDevUserScript() {
	require('browser-env')();
	// @ts-ignore
	globalThis.unsafeWindow = {};
	const ocs = loadDistOcs();

	const devOpts = createOptions(ocs);
	devOpts.parseRequire = false;
	devOpts.parseResource = false;
	devOpts.metadata.name = devOpts.metadata.name + '(dev)';
	devOpts.metadata.require = ['file:///' + path.join(distResolvedPath, 'index.js')];
	devOpts.metadata.resource = [`STYLE file:///${CSS_PATH}`];
	devOpts.entry = path.join(__dirname, '../packages/scripts/entry.dev.js');
	devOpts.dist = path.join(distResolvedPath, 'ocs.dev.user.js');
	/** 导出样式文件 */
	fs.copyFileSync(CSS_PATH, path.join(distResolvedPath, 'style.css'));
	console.log('createUserScript: ', devOpts.metadata.name, devOpts.dist);
	await createUserScript(devOpts);
}

async function createUserJs() {
	/** 模拟浏览器环境 */
	require('browser-env')();

	/** 先编译样式（easy-us 基础样式 + OCS 自定义样式），保证 style.css 为最新 */
	await buildStyle();

	// @ts-ignore
	globalThis.unsafeWindow = {};

	const ocs = loadDistOcs();

	const officialOpts = createOptions(ocs);
	console.log('CreateUserScript: ', officialOpts.metadata.name, officialOpts.dist);
	await createUserScript(officialOpts);
	console.log('createMetaFile: ', path.join(distResolvedPath, 'ocs.meta.js'));
	await createMetaFile({ dist: officialOpts.dist, metaDist: path.join(distResolvedPath, 'ocs.meta.js') });

	/** 创建调试脚本 */
	await createDevUserScript();

	/** 创建全Connect域名通用脚本 */
	const commonOpts = createOptions(ocs);
	commonOpts.metadata.name = commonOpts.metadata.name + ' - 全域名通用版';
	const connect = Array.isArray(commonOpts.metadata.connect) ? commonOpts.metadata.connect : [];
	connect.push('*');
	commonOpts.metadata.connect = connect;
	commonOpts.entry = path.join(__dirname, '../packages/scripts/entry.common.js');
	commonOpts.dist = path.join(distResolvedPath, 'ocs.common.user.js');

	console.log('createUserScript: ', commonOpts.metadata.name, commonOpts.dist);
	await createUserScript(commonOpts);
}

exports.createDevUserScript = createDevUserScript;
exports.default = series(cleanOutput, testResolver, buildPackages, createUserJs);
