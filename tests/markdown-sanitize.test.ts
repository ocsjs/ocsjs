/**
 * markdown 渲染器 / sanitizeHtml 白名单消毒 / 版本号工具 的单元测试
 * 运行: npx tsx --import ./tests/setup-browser-env.ts tests/markdown-sanitize.test.ts
 */
import { markdown } from '../packages/scripts/src/utils/markdown';
import { sanitizeHtml } from '../packages/scripts/src/utils/html';
import { isValidVersion, isVersionGreater } from '../packages/scripts/src/utils/version';

let passed = 0;
let failed = 0;

function assert(name: string, cond: boolean, detail?: string) {
	if (cond) {
		passed++;
		console.log('  ✅ ' + name);
	} else {
		failed++;
		console.log('  ❌ ' + name + (detail ? ' | ' + detail : ''));
	}
}

console.log('== markdown ==');
{
	assert('标题渲染', markdown('## 5.8.0') === '<h2>5.8.0</h2>');
	const list = markdown('- a\n- b\n1. c');
	assert('无序+有序列表', list === '<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n<ol>\n<li>c</li>\n</ol>', list);
	assert('粗体斜体', markdown('**bold** *em*') === '<p><strong>bold</strong> <em>em</em></p>');
	assert('行内代码', markdown('`code`') === '<p><code>code</code></p>');
	const link = markdown('[官网](https://ocsjs.com)');
	assert('安全链接渲染', link.includes('href="https://ocsjs.com"') && link.includes('rel="noopener noreferrer"'), link);
	const evilLink = markdown('[x](javascript:alert(1))');
	assert('javascript: 链接被拦截', !evilLink.includes('href'), evilLink);
	assert('HTML 源码被转义', markdown('<script>alert(1)</script>') === '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
	assert('图片语法不渲染为img', !markdown('![alt](http://x/a.png)').includes('<img'));
}

console.log('== sanitizeHtml ==');
{
	assert('白名单标签保留', sanitizeHtml('<b>bold</b><a href="https://a.com">x</a>').includes('<b>bold</b>'));
	assert('script 连同内容移除', sanitizeHtml('<p>a</p><script>alert(1)</script>') === '<p>a</p>');
	assert('事件属性被剥离', !sanitizeHtml('<img src="https://a.com/1.png" onerror="alert(1)">').includes('onerror'));
	assert('javascript: href 被移除', !sanitizeHtml('<a href="javascript:alert(1)">x</a>').includes('javascript:'));
	assert('非白名单标签解包保留文本', sanitizeHtml('<div><u>文本</u></div>') === '文本');
}

console.log('== version ==');
{
	assert('合法版本号', isValidVersion('5.8.0') && isValidVersion('1.0.0-alpha.1'));
	assert('非法版本号', !isValidVersion('5.8') && !isValidVersion('v5.8.0') && !isValidVersion(''));
	assert('gt 基本比较', isVersionGreater('5.8.1', '5.8.0') && isVersionGreater('6.0.0', '5.9.9'));
	assert('gt 不大于自身', !isVersionGreater('5.8.0', '5.8.0'));
	assert('正式版大于预发布版', isVersionGreater('5.8.0', '5.8.0-beta') && !isVersionGreater('5.8.0-beta', '5.8.0'));
	assert('预发布版数值比较', isVersionGreater('5.8.0-beta.2', '5.8.0-beta.1'));
	assert('非法输入返回 false', !isVersionGreater('abc', '5.8.0') && !isVersionGreater('5.8.0', 'abc'));
}

console.log(`\n✅ ${passed} 通过   ❌ ${failed} 失败   共 ${passed + failed} 项`);
if (failed > 0) {
	process.exit(1);
}
