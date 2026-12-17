/**
 * 已批阅作业题目导出单测。
 * 使用从真实学习通 /work/view 页面探测到的 DOM 结构作为 fixture。
 * 运行：tsx --import ./tests/setup-browser-env.ts --test tests/graded-work-export.test.ts
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	parseQuestion,
	collectGradedQuestions,
	formatGradedQuestions,
	type GradedQuestion
} from '../packages/scripts/src/utils/graded-work-export';

// 判断题：选项在 .mark_letter li，答案在 span 内
const judgeHtml = `
<div class="marBom60 questionLi singleQuesId" id="question405899316" data="405899316">
  <div class="aiArea"><div class="aiAreaContent">
    <h3 class="mark_name colorDeep">1. <span class="colorShallow">(判断题)</span><span class="qtContent workTextWrap">在请求分页系统中，页面调入策略决定了如何将新页面加载到内存中。</span></h3>
    <ul class="mark_letter colorDeep qtDetail">
      <li>A. 对</li><li>B. 错</li>
    </ul>
    <div class="mark_answer">
      <div class="mark_key clearfix">
        <span class="colorDeep marginRight40 fl"><i class="fontWeight custom-style">我的答案:</i><span class="stuAnswerContent">对</span></span>
        <span class="colorGreen marginRight40 fl"><i class="fontWeight custom-style">正确答案:</i><span class="rightAnswerContent">对</span></span>
      </div>
      <div class="mark_score"><div class="totalScore fr"><i>2.5</i>分</div></div>
      <div class="analysisDiv"><div class="analysis"><i>答案解析：</i><span class="qtAnalysis workTextWrap">页面调入策略确实决定了如何将新页面加载到内存中，以优化内存使用效率。</span></div></div>
      <div class="knowledgePointBx"><span class="answerFont">知识点：</span><div class="answerCon"><ul class="knowledgeList">
        <li topicid="1"><a>对换、覆盖</a></li><li topicid="2"><a>页面调入策略</a></li>
      </ul></div></div>
    </div>
  </div></div>
</div>`;

// 填空题：无选项，答案含 (1) 空号和；分隔的多答案
const fillHtml = `
<div class="questionLi singleQuesId" id="question405899317" data="405899317">
  <h3 class="mark_name colorDeep">2. <span class="colorShallow">(填空题)</span><span class="qtContent workTextWrap">在置换算法中，______算法总是选择未来最长时间不会被访问的页面进行置换。</span></h3>
  <div class="mark_answer">
    <dl class="mark_fill"><dt class="positionStyle"><i>我的答案：</i></dt><dd><span class="stuAnswerContent">(1) OPT</span></dd></dl>
    <dl class="mark_fill colorGreen"><dt><i>正确答案：</i></dt><dd><span class="rightAnswerContent">(1) 最佳置换；最佳页面置换；OPT</span></dd></dl>
    <div class="mark_score"><div class="totalScore fr"><i>2.5</i>分</div></div>
    <div class="analysisDiv"><div class="analysis"><i>答案解析：</i><span class="qtAnalysis workTextWrap"><p>最佳置换算法理论上是最优的。</p></span></div></div>
  </div>
</div>`;

// 多选题：答案字母在 .rightAnswerContent，选项文本在 .mark_key 后续
const multiHtml = `
<div class="questionLi singleQuesId" id="question405899319" data="405899319">
  <h3 class="mark_name colorDeep">4. <span class="colorShallow">(多选题)</span><span class="qtContent workTextWrap">下列哪些是局部性原理的应用？</span></h3>
  <ul class="mark_letter colorDeep qtDetail">
    <li>A. 时间局部性</li><li>B. 空间局部性</li><li>C. 数据局部性</li><li>D. 程序局部性</li>
  </ul>
  <div class="mark_answer">
    <div class="mark_key clearfix">
      <span class="colorDeep"><i>我的答案:</i><span class="stuAnswerContent">AB</span></span>
      <span class="colorGreen"><i>正确答案:</i><span class="rightAnswerContent">AB</span></span>
      <div>AB :时间局部性; 空间局部性;</div>
    </div>
    <div class="mark_score"><div class="totalScore fr"><i>2.5</i>分</div></div>
    <div class="analysisDiv"><div class="analysis"><i>答案解析：</i><span class="qtAnalysis workTextWrap">局部性原理包括时间局部性和空间局部性。</span></div></div>
  </div>
</div>`;

// 单选题 + 题干图片（验证图片提取）
const singleHtml = `
<div class="questionLi singleQuesId" id="question405899320" data="405899320">
  <h3 class="mark_name colorDeep">5. <span class="colorShallow">(单选题)</span><span class="qtContent workTextWrap">下图结构中，正确的是（ ）<img src="//img.example.com/q5.png"></span></h3>
  <ul class="mark_letter colorDeep qtDetail"><li>A. 可变分配，全局置换</li><li>B. 可变分配，局部置换</li></ul>
  <div class="mark_answer">
    <div class="mark_key clearfix">
      <span class="colorDeep"><i>我的答案:</i><span class="stuAnswerContent">C</span></span>
      <span class="colorGreen"><i>正确答案:</i><span class="rightAnswerContent">C</span></span>
    </div>
    <div class="mark_score"><div class="totalScore fr"><i>2.5</i>分</div></div>
  </div>
</div>`;

function toEl(html: string): Element {
	const wrap = document.createElement('div');
	wrap.innerHTML = html.trim();
	return wrap.firstElementChild as Element;
}

test('判断题：解析题干/选项/答案/解析/知识点/分值', () => {
	const q = parseQuestion(toEl(judgeHtml), 0);
	assert.equal(q.id, '405899316');
	assert.equal(q.number, 1);
	assert.equal(q.type, 'true_false');
	assert.equal(q.typeLabel, '判断题');
	assert.match(q.stem, /请求分页系统/);
	assert.deepEqual(q.options, ['A. 对', 'B. 错']);
	assert.equal(q.answer, '对');
	assert.equal(q.myAnswer, '对');
	assert.match(q.analysis, /页面调入策略确实决定了/);
	assert.deepEqual(q.knowledge, ['对换、覆盖', '页面调入策略']);
	assert.match(q.score, /2\.5/);
});

test('填空题：无选项，答案去空号、保留多答案', () => {
	const q = parseQuestion(toEl(fillHtml), 1);
	assert.equal(q.type, 'completion');
	assert.equal(q.options.length, 0);
	assert.match(q.stem, /置换算法中/);
	assert.equal(q.answer, '最佳置换；最佳页面置换；OPT');
	assert.equal(q.myAnswer, 'OPT');
});

test('多选题：解析四个选项与答案字母', () => {
	const q = parseQuestion(toEl(multiHtml), 3);
	assert.equal(q.type, 'multiple');
	assert.equal(q.number, 4);
	assert.equal(q.options.length, 4);
	assert.equal(q.answer, 'AB');
	assert.equal(q.myAnswer, 'AB');
});

test('单选题：题干图片链接补全协议并提取', () => {
	const q = parseQuestion(toEl(singleHtml), 4);
	assert.equal(q.type, 'single');
	assert.equal(q.answer, 'C');
	assert.equal(q.images.length, 1);
	assert.match(q.images[0], /^https?:\/\/img\.example\.com\/q5\.png$/);
});

test('批量解析 + JSON/CSV 格式化', () => {
	const root = document.createElement('div');
	root.innerHTML = [judgeHtml, fillHtml, multiHtml, singleHtml].join('');
	const qs = collectGradedQuestions(root);
	assert.equal(qs.length, 4);

	const json = formatGradedQuestions(qs, 'json');
	const parsed = JSON.parse(json) as GradedQuestion[];
	assert.equal(parsed.length, 4);
	assert.equal(parsed[0].answer, '对');

	const csv = formatGradedQuestions(qs, 'csv');
	assert.ok(csv.startsWith('\uFEFF'), 'CSV 应带 BOM');
	assert.match(csv, /题号.*题目ID.*题型.*题干/);
	// 引号内的换行不应破坏行数：每条记录一行
	assert.equal(csv.split('\r\n').length, 5); // 表头 + 4 题
});
