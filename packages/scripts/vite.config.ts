import { visualizer } from 'rollup-plugin-visualizer';
import { defineConfig } from 'vite';
import banner from 'vite-plugin-banner';
import { author, description, homepage, license, name } from '../../package.json';
import dotenv from 'dotenv';
import path from 'path';

/**
 * 解析 easy-us 的实际安装路径（兼容 hoist 到根目录与包内独立安装两种 pnpm 布局）。
 * 统一解析可防止 core 与 scripts 各持一份物理拷贝导致 rollup 重复打包（约 +140KB）。
 */
const easyUsDir = path.dirname(require.resolve('easy-us/package.json', { paths: [__dirname] }));

const bannerContent = `
/*!
 * ${name} ( ${homepage} )
 * ${description}
 * copyright ${author}
 * license ${license}
 *
 * 【代码阅读指南】
 * 本脚本未压缩、未混淆，与 GitHub 开源仓库代码一致： https://github.com/ocsjs/ocsjs
 * 文件结构（从上到下）：
 *   1. 元数据与内联资源声明（样式表为单行压缩展示，源码见 packages/scripts/assets/css）
 *   2. 第三方开源库（每库一行注释 + 一行单行压缩代码，可读源码见对应 npm 包）
 *   3. OCS 项目源码（未压缩，按模块组织，每个模块前有 "// ── [模块] 路径 ──" 注释）
 */
`;

dotenv.config();

// https://vitejs.dev/config/
export default defineConfig({
	resolve: {
		alias: {
			'@ocsjs/core': '../core/src/index.ts',
			/**
			 * 统一 easy-us 的解析路径。
			 * packages/scripts 独立安装依赖后，core 与 scripts 的 node_modules 中
			 * 可能各存在一份 easy-us 物理拷贝，rollup 会将其视为不同模块重复打包，
			 * 这里强制全部解析到同一份。
			 */
			'easy-us': easyUsDir
		}
	},
	esbuild: {
		charset: 'utf8'
	},
	build: {
		/** 取消css代码分离 */
		cssCodeSplit: false,
		/** @ts-ignore 输出路径 */
		outDir: process.env.VITE_BUILD_PATH,
		/** 清空输出路径 */
		emptyOutDir: false,
		/** 是否压缩代码 */
		minify: false,
		/**
		 * 生成 sourcemap（仅供构建期 inject-module-comments 定位模块边界，
		 * 注入注释后 .map 文件与 sourceMappingURL 注释会被移除，不随产物发布）
		 */
		sourcemap: true,

		/** 打包库， 全局名字为 OCS。入口为构建专用 shim：先引入第三方库固定其产物顺序，再导出项目源码 */
		lib: {
			entry: './libs.entry.js',
			name: 'OCS',
			fileName: () => 'index.js',
			formats: ['umd']
		},
		/**
		 * pnpm link 后 easy-us 被解析到仓库真实路径（如 ../eus/lib），不在 node_modules 内，
		 * 需把该路径纳入 commonjs 转换（easy-us 的 lib 是 CJS 产物）
		 */
		commonjsOptions: {
			include: [/node_modules/, /eus/, /easy-us/]
		}
	},

	plugins: [
		// commonjs(),
		visualizer(),
		banner(bannerContent)
	]
});
