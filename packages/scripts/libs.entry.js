/**
 * 构建专用入口（无运行时逻辑差异）。
 *
 * 作用：让第三方库在产物中先于项目源码执行与展示。
 * ES 模块语义保证 import 按顺序执行，因此产物中第三方库区自然位于项目源码之前，
 * 配合构建期的单行化镜像（scripts/utils.js#createCompactLibMirror）实现
 * "第三方库单行压缩置顶 + 项目源码保持未压缩原样"的产物布局。
 *
 * 这些库本来就会被项目源码间接引入，此处仅提前引入以固定顺序。
 */
import 'easy-us';
import 'dompurify';
import 'md5';
import 'string-similarity';

export * from './src/index';
