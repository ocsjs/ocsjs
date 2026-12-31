import { $, $elements, Project, Script, $message, $modal, $qs, $qsa, $ui, h } from 'easy-us';
import {
	OCSWorker,
	StringUtils,
	createDefaultQuestionResolver,
	defaultWorkTypeResolver,
	WorkResult,
	resolveJudgement,
	QuestionTypes,
	PrecomputedElements,
	resolveCompletion,
	RemotePage
} from '@ocsjs/core';
import { $msgwc, playMedia, CommonWorkOptions } from '../utils';
import { createSteps } from '../utils/ui';
import { restudy, volume, workNotes } from '../utils/configs';
import { waitFor, waitForElement } from '../utils/study';
import { CommonProject } from './common';
import { $console, BackgroundProject } from './background';
import { FontDecryptor, findFontUrls, listFontFaces, watchElements } from '../utils/font-decrypt';
import type { WatchController } from '../utils/font-decrypt';
import {
	commonWork,
	createCommonAnswerer,
	dynamicWorkTips,
	extractTextWithImages,
	removeRedundantWords,
	simplifyWorkResult,
	updateDynamicResult
} from '../utils/work';

import { debounce } from '../utils/debounce';
import { $playwright } from '../utils/app';

/**
 * 雨课堂作业/考试字体解密用的参考特征表（FRB2 位打包格式，wght 250 字重特征）。
 * 由官方 Source Han Sans SC VF 默认实例（ExtraLight）离线生成
 * （生成脚本见 .codebuddy/font_analysis/export_frb2_tables.py），
 * 与平台加密方式无关，无需随平台改字体而更新。
 */
const YKT_EXAM_REF_TABLE_URL = 'https://cdn.ocsjs.com/resources/font/font_ref_yuketang.bin';

/** 雨课堂内嵌答题任务点类型：作业（iframe-exercise）/ 自测（iframe-self-test），对应 selectors.work / selectors.selfTest */
type YktTaskType = 'work' | 'selfTest';

const state = {
	study: {
		currentMedia: undefined as HTMLMediaElement | undefined,
		is_ai_watch_mode: false
	},
	mobile_quiz: {
		starting: false
	}
};

export const YKTProject = Project.create({
	name: '雨课堂',
	domains: [
		'yuketang.cn',
		// 雨课堂考试域名
		'xuetangx.com',
		'gdufemooc.cn'
	],
	scripts: {
		guide: new Script({
			name: '💡 使用提示',
			matches: [
				['雨课堂课程列表', '/v2/web/index'],
				['学习内容界面', '/v2/web/studentLog'],
				['长江雨课堂手机版主页', '/m/v2/course/normalcourse/logs'],
				['课堂界面', '/v2/web/student-lesson-report']
			],
			namespace: 'yuketang.study.guide',
			configs: {
				notes: {
					defaultValue: createSteps(['登录网课平台', '点击课程中任意章节进入学习', '等待脚本自动运行']).outerHTML
				}
			},
			oncomplete(...args) {
				// 手机版，点击视频自动检测并跳转电脑版学习
				if (location.href.includes('/m/v2/course/normalcourse/logs')) {
					return $message.info('请点击任意视频，进入自动学习。');
				}
				if (location.href.includes('/v2/web/student-lesson-report')) {
					return $message.info('课堂任务不支持学习，请切换到视频、作业等任务。');
				}
			}
		}),
		global: new Script({
			name: '全局脚本',
			matches: [['全部界面', /.*/]],
			hideInPanel: true,
			onstart(...args) {
				// 雨课堂反混淆，雨课堂修改了 attachShadow 方法
				// 这里重写removeChild方法，防止删除wrapper元素
				const _removeChild = Element.prototype.removeChild;
				Element.prototype.removeChild = function (e) {
					if (e.nodeName === 'DIV') {
						if ($elements.wrapper && e === ($elements.wrapper as Node)) {
							($elements.wrapper as HTMLElement).removeAttribute('style');
							return e;
						}
					}
					_removeChild.call(this, e);
					return e;
				};
			}
		}),
		upsupportNote: new Script({
			name: '不支持提示',
			matches: [['课堂界面', '/v2/web/student-lesson-report']],
			hideInPanel: true,
			oncomplete() {}
		}),
		ppt: new Script({
			name: '📚 PPT自动阅读',
			matches: [['PPT界面', /v2\/web\/studentCards\/.*\/ppt/]],
			hideInPanel: true,
			async oncomplete() {
				// ===================================== PPT ==================================
				$message.info('正在学习PPT中，请耐心等待...');
				for (const item of $qsa('.swiper-container .container').filter((el) => !!el.querySelector('.noRead'))) {
					await $.sleep(1000);
					item.click();
				}
				$message.info({ content: 'PPT阅读完毕，请手动切换到下一个任务', duration: 0 });
			}
		}),
		/**
		 * 旧版 v2/web 学习已废弃、目前大部分雨课堂主要为  ai-workspace， 其中存在区别： 部分 ai 课存在 AI学伴（右侧智能体功能）
		 */
		ai: new Script({
			name: '🖥️ 课程学习',
			matches: [
				['学习中心', '/v2/web/index'],
				['课程列表', '/v2/web/studentLog'],
				['AI学伴课程界面', '/ai-workspace/lms-graph'],
				['AI学伴课程界面手机版', '/ai-workspace/lms-graph-mobile']
			],
			namespace: 'yuketang.study.ai',
			configs: {
				notes: {
					defaultValue: $ui.notes([
						'请点击任意小节，脚本会自动运行，并自动下一节。',
						'课件/PPT 等任务请手动进入触发自动阅读',
						['遇到作业任务点时可自动搜题作答', '（需在 通用-全局设置 中配置题库）。']
					]).outerHTML
				},
				restudy: restudy,
				problemWork: {
					label: '作业答题',
					attrs: { type: 'checkbox', title: '遇到作业任务点时自动搜题作答并按设置提交（需配置题库）' },
					defaultValue: true
				},
				selfTestWork: {
					label: '自测答题',
					attrs: { type: 'checkbox', title: '自测一般无需答题，不计入课程学习中，可按需开启。' },
					defaultValue: true
				},
				discussMode: {
					label: '讨论任务模式',
					tag: 'select',
					defaultValue: 'random' as 'random' | 'first' | 'none',
					options: [
						['random', '随机采用他人评论'],
						['first', '采用第一条评论'],
						['none', '不评论']
					]
				},
				volume: volume,
				playbackRate: {
					label: '视频倍速',
					tag: 'select',
					defaultValue: 1,
					options: [
						['1', '1 x'],
						['1.25', '1.25 x'],
						['1.5', '1.5 x'],
						['2.0', '2.0 x']
					]
				}
			},
			async oncomplete() {
				if (location.href.includes('ai-workspace/lms-graph-mobile')) {
					$message.warn('即将切换到电脑版AI课程...');
					await $.sleep(3000);
					location.href = location.href.replace('lms-graph-mobile', 'lms-graph');
					return;
				}

				if (location.href.includes('/v2/web/index') || location.href.includes('/v2/web/studentLog')) {
					BackgroundProject.scripts.render.methods.pin(this);
					$message.info('请手动进入到任意章节开始自动学习。');
					return;
				}

				// 监听音量
				this.onConfigChange(
					'volume',
					debounce((val) => {
						if (state.study.is_ai_watch_mode) {
							if (state.study.currentMedia) state.study.currentMedia.volume = val;
						} else {
							$message.info('音量设置已修改，刷新页面后生效');
						}
					}, 200)
				);

				// 监听速度
				this.onConfigChange(
					'playbackRate',
					debounce((val) => {
						if (state.study.is_ai_watch_mode) {
							if (state.study.currentMedia) state.study.currentMedia.playbackRate = val;
						} else {
							$message.info('倍速设置已修改，刷新页面后生效');
						}
					}, 200)
				);

				this.onConfigChange('selfTestWork', (val) => {
					if (val) $modal.alert({ content: '提示：目前自测任务一般不需要答题，不计入课程成绩中。', duration: 5 });
				});

				const getJobs = () => $qsa('div.leaf-item');
				const getJobName = () => $qs('.leaf-item.is-active .leaf-item-title')?.textContent || '未知任务点';
				const getJobTag = (el: HTMLElement) => (el.querySelector('.leaf-item-tag')?.textContent || '').trim();

				const getNextJob = () => {
					const jobs = getJobs();

					const active_index = jobs.findIndex((job) => job.classList.contains('is-active'));

					return jobs.find((job, i) => {
						const tag_text = getJobTag(job);
						const support = ['视频', '作业', '讨论', '图文', '自测'].includes(tag_text.trim());
						const finished = job.querySelector('[class*=yuanquangou]');
						return i > active_index && support && (this.cfg.restudy || !finished);
					});
				};

				try {
					$message.info('等待任务加载中...');
					await waitForElement('.detail-container', { timeout_seconds: 10 });
					await $.sleep(3000);
				} catch (e) {
					$message.error('元素加载失败，请刷新界面重试。' + e);
					return;
				}

				// 现在界面会自动展开，无需手动展开章节，下列代码已废弃
				// 展开5次章节，确保所有章节都被展开
				const max_level = 5;
				for (let i = 0; i < max_level; i++) {
					document
						.querySelectorAll<HTMLElement>('.expand-icon:not(.is-expanded, .icon-jiantoudan-xiangshang)')
						.forEach((el) => el.click());
					await $.sleep(500);
				}

				// 作业/自测任务点共用：题目可能在同源 iframe 内，也可能直接渲染在主文档中
				const runWorkInDocument = async (
					doc: Document,
					taskType: YktTaskType,
					isWorkContextAlive: () => boolean,
					iframe?: HTMLIFrameElement
				) => {
					$message.info('等待题目页面加载...');
					// 等题目区域渲染；waitFor 超时现在会抛异常，这里吞掉并视为加载失败，跳过自动答题
					const questionRoot = await waitForElement(() => $qs(doc, selectors[taskType].questionContainer), {
						timeout_seconds: 20,
						check_period_ms: 200
					}).catch(() => undefined);
					if (!questionRoot) {
						$msgwc.warn('题目页面加载超时，跳过自动答题。');
						return;
					}
					// 软件辅助不可用时仅回退 JS，不中断作业。
					let remotePage = await getYktRemotePlaywrightPage();
					const clickElement = createYktClickHandler(() => remotePage, iframe);
					const onCaptchaCompleted = async () => {
						remotePage = await checkYktPlaywrightAfterCaptcha();
					};
					// 题库检查/开始倒计时/控制面板由 commonWork 统一处理
					const completedAll = await new Promise<boolean>((resolve) => {
						commonWork({
							mount_script: this,
							workerProvider: (opts) =>
								createYktEmbeddedWorkLoop(
									opts,
									doc,
									(completed) => resolve(completed),
									taskType,
									isWorkContextAlive,
									clickElement,
									onCaptchaCompleted
								)
						});
					});
					if (completedAll) {
						$message.success('答题完成。');
					}
				};

				const runIframeWork = async (iframe: HTMLIFrameElement, taskType: YktTaskType) => {
					// iframe 元素出现不代表内部导航已完成，必须等真实文档及题目容器就绪，避免锁定 about:blank。
					const questionRoot = await waitForElement(
						() => {
							const current = iframe.contentDocument;
							return current ? $qs(current, selectors[taskType].questionContainer) : undefined;
						},
						{ timeout_seconds: 20, check_period_ms: 200 }
					).catch(() => undefined);
					const doc = questionRoot?.ownerDocument;
					if (!doc) {
						$msgwc.warn('任务点 iframe 无法访问或题目加载超时，跳过自动答题。');
						return;
					}
					await runWorkInDocument(doc, taskType, () => iframe.isConnected && iframe.contentDocument === doc, iframe);
				};

				// 练习题模式作业不使用 iframe；题目 root 会随切题重建，因此以稳定的任务容器判断上下文是否存活
				const runPracticeModeWork = async (container: HTMLElement, taskType: YktTaskType) => {
					// 同一 document 连续进入不同练习题时，旧监听和字体映射不能随按 document 幂等继续复用。
					resetYktFontDecryptForPracticeMode();
					await runWorkInDocument(document, taskType, () => container.isConnected);
				};

				const study = async () => {
					try {
						const wait_cfg = { timeout_seconds: 10 };
						let article, video, forum, practiceModeContainer, exerciseIframe, selfTestIframe;
						await Promise.race([
							waitForElement('.detail-container .lms-graph-article', wait_cfg).then((j) => (article = j)),
							waitForElement('.detail-container video', wait_cfg).then((j) => (video = j)),
							waitForElement('.detail-container .lms-graph-forum', wait_cfg).then((j) => (forum = j)),
							// 练习题模式作业：题目直接渲染在主文档，返回稳定容器供切题期间判断上下文存活
							waitForElement(() => {
								const container = $qs<HTMLElement>('.detail-container .lms-graph-exercise');
								return container?.querySelector(selectors.work.questionContainer) ? container : undefined;
							}, wait_cfg).then((j) => (practiceModeContainer = j)),
							// 旧版作业任务点（iframe-exercise）
							waitForElement('.detail-container iframe#iframeExerciseId', wait_cfg).then((j) => (exerciseIframe = j)),
							// 自测任务点（iframe-self-test，界面与作业相似但 DOM 结构为考试组件体系）
							waitForElement('.detail-container iframe#iframeSelfTestId', wait_cfg).then((j) => (selfTestIframe = j))
						]).catch();

						if (article) {
							//  图文无需学习
							$msgwc.info(getJobName() + ' 图文已完成，即将跳过');
							await $.sleep(3000);
						} else if (video) {
							$msgwc.info('即将开始视频学习：' + getJobName());

							// AI数字人视频 （自动阅读）
							if ($qs('.digital-human-video-element-selector')) {
								await ai_watch({
									volume: this.cfg.volume,
									playbackRate: this.cfg.playbackRate
								});
							} else {
								await watch({
									volume: this.cfg.volume,
									playbackRate: this.cfg.playbackRate
								});
							}

							await $.sleep(3000);
						} else if (forum) {
							$msgwc.info('即将开始自动讨论：' + getJobName());
							// 评论模式复用「课程学习」脚本的 discussMode 设置
							await autoCommentYktForum(forum, this.cfg.discussMode);
							$msgwc.success('自动讨论完成');
							await $.sleep(3000);
						} else if (practiceModeContainer && !exerciseIframe && !selfTestIframe) {
							// 练习题模式作业：主文档与 iframe 版共用同一套答题循环
							if (this.cfg.problemWork) {
								$msgwc.info('即将开始练习题模式作业答题：' + getJobName());
								await runPracticeModeWork(practiceModeContainer, 'work');
							} else {
								$msgwc.info('作业自动答题已关闭，即将跳过');
							}
							await $.sleep(3000);
						} else if (exerciseIframe) {
							// 旧版作业任务点：题目在 iframe（#iframeExerciseId -> /v2/web/iframe-exercise）内
							if (this.cfg.problemWork) {
								$msgwc.info('即将开始作业答题：' + getJobName());
								await runIframeWork(exerciseIframe, 'work');
							} else {
								$msgwc.info('作业自动答题已关闭，即将跳过');
							}
							await $.sleep(3000);
						} else if (selfTestIframe) {
							// 自测任务点：题目在 iframe（#iframeSelfTestId -> /v2/web/iframe-self-test）内，
							// 由「自测答题」开关控制（自测一般不计入课程学习）
							if (this.cfg.selfTestWork) {
								$msgwc.info('即将开始自测答题：' + getJobName());
								await runIframeWork(selfTestIframe as HTMLIFrameElement, 'selfTest');
							} else {
								$msgwc.info('自测自动答题已关闭，即将跳过');
							}
							await $.sleep(3000);
						}
					} catch (e) {
						$msgwc.error(`当前任务点无法完成，即将跳转下一节（${String(e)}）`);
					}
					const next = getNextJob();
					if (!next) {
						return $modal.alert({
							content: '检测到当前视频全部播放完毕，如果还有未完成的视频请刷新重试，或者打开复习模式。'
						});
					}
					next.click();
					await $.sleep(200);
					next.scrollIntoView({ behavior: 'smooth', block: 'center' });
					await $.sleep(3000);
					study();
				};
				study();
			}
		}),
		exam: new Script({
			name: '✍️ 自动考试',
			matches: [
				['考试界面', 'examination.xuetangx.com/exam/'],
				['长江雨课堂考试界面', 'changjiang-exam.yuketang.cn/exam']
			],
			namespace: 'yuketang.study.exam',
			configs: {
				notes: workNotes
			},
			async onhistorychanged(type, ...args) {
				if (type !== 'pushed') return;

				await waitForElement(selectors.exam.question);
				commonWork({
					mount_script: this,
					workerProvider: (opts) => examination(opts)
				});
			},
			async oncomplete() {
				this.onhistorychanged?.('pushed');
			}
		}),
		mobile_quiz: new Script({
			name: '✍️ 移动版自动考试',
			matches: [['移动版', '/quiz/quiz_result/']],
			namespace: 'yuketang.study.mobile_quiz',
			configs: {
				notes: workNotes
			},
			async oncomplete() {
				$message.warn({ content: `请手动点击开始答题， 脚本才会自动运行。`, duration: 0 });
				$message.warn({ content: `当前此自动答题脚本尚不稳定，如果出现问题请立即联系官网客服`, duration: 0 });
				await waitFor(() => $qs('.cover')?.style.display === 'none');

				await waitForElement('.problem_item');
				commonWork({
					iframe_control: true,
					workerProvider: (opts) => mobile_quiz(opts)
				});
			}
		})
	}
});

/**
 * AI学伴讨论任务点自动评论。
 * 结构依据样本 .codebuddy/yuketan_work/forum.html：
 *   评论列表：.forum-content .forum-item .comment-text
 *   输入框：  .forum-publish textarea.el-textarea__inner
 *   发送按钮：.prompt-send-btn（div；输入为空时带 .disabled，填充后由 Vue 移除，需等待解除禁用再点击）
 *   发言状态：.learning-space-control-unit .control-right .f12（已发言则跳过，防止重复评论）
 * 失败统一抛出错误，由调用方（study 循环）捕获并跳转下一节。
 */
async function autoCommentYktForum(forum: HTMLElement, discussMode: 'random' | 'first' | 'none') {
	// 防止重复评论：检测发言状态（未发言/已发言）
	const speakStatus = forum.querySelector('.learning-space-control-unit .control-right .f12')?.textContent?.trim();
	if (speakStatus?.includes('已发言')) {
		$message.info('当前讨论已发言，跳过评论步骤。');
		return;
	}

	if (discussMode === 'none') {
		$message.info('已设置为不进行评论，跳过评论步骤。');
		return;
	}

	// 等待输入框渲染（waitFor 超时抛出异常，信息由 timeout_message 指定）
	const textarea = (await waitForElement(
		() => forum.querySelector<HTMLTextAreaElement>('.forum-publish textarea.el-textarea__inner'),
		{ timeout_seconds: 20, check_period_ms: 500, timeout_message: '讨论区输入框加载超时。' }
	)) as HTMLTextAreaElement;

	const discusses = Array.from(forum.querySelectorAll('.forum-content .forum-item .comment-text'))
		.map((el) => (el.textContent || '').trim())
		.filter(Boolean);

	if (discusses.length === 0) {
		throw new Error('讨论区暂无评论可参考，无法自动评论。');
	}

	const content = discussMode === 'first' ? discusses[0] : discusses[Math.floor(Math.random() * discusses.length)];

	textarea.value = content;
	textarea.dispatchEvent(new Event('input', { bubbles: true }));

	// 填充后等待发送按钮解除禁用（.disabled 状态下点击无效）
	// waitFor resolve 时已保证元素存在（超时走 reject），此处断言为非空
	const send_btn = (await waitForElement(() => forum.querySelector<HTMLElement>('.prompt-send-btn:not(.disabled)'), {
		timeout_seconds: 10,
		check_period_ms: 500,
		timeout_message: '讨论区发送按钮未解除禁用，评论提交失败。'
	})) as HTMLElement;
	send_btn.click();
	await $.sleep(1000);
}

/**
 * 雨课堂作业/自测/考试页面选择器汇总。
 *
 * 雨课堂存在两个界面相似但结构不同的任务点，长期并存：
 * - 作业（iframe-exercise）：.problem-box/.container-problem/.problems-aside 体系
 * - 自测（iframe-self-test）：侧栏为考试组件（.exam-aside），主体与作业一致（.container-problem 体系）
 * 后续新增/变更页面结构时只改这里。
 */
const selectors = {
	/** 字体解密相关（平台用密文类标记加密文字，解密后改标防止二次解密） */
	font: {
		/** 加密文字元素 */
		encrypted: '.xuetangx-com-encrypted-font',
		/** 解密中标记 */
		decrypting: '.xuetangx-com-font-decrypting',
		/** 解密完成标记 */
		decrypted: '.xuetangx-com-font-decrypted',
		/** 解密失败标记 */
		decryptFailed: '.xuetangx-com-font-decrypt-failed'
	},
	/** 作业任务点（iframe-exercise） */
	work: {
		/** 侧栏/答题卡题号导航（含 J_order，兼容旧版侧栏与新版 answer-card） */
		navItem: '.problems-aside .subject-item.J_order, .answer-card .subject-item.J_order',
		/** 题号序号属性 */
		navOrderAttr: 'data-order',
		/** 题目容器 */
		questionContainer: '.container-problem .subject-item',
		/** 题干正文容器（兼容新版 problem-common 结构） */
		body: '.container-problem .problem-body, .container-problem .problem-common__body',
		/** 提交按钮（含自研 rain-btn 变体），使用时按"提交"文本过滤 */
		submitButton:
			'.problem-fixedbar button.el-button--primary, .problem-box .student-problem-footer__action .rain-btn.student-action-button, .problem-fixedbar .rain-btn.student-action-button',
		/** 提交状态图标（success=已提交正确，danger=已提交错误；新版状态容器内出现元素即视为已提交） */
		statusIcon: '.icon-status, .status-container > *',
		/** 提交文本状态（如"未批改"，已作答待批改） */
		statusText: '.text-status, .status-container',
		/** 练习题模式作业：已提交但回答错误且仍有提交机会时的批改结果提示 */
		submissionResult: '.container-problem .problem-explain--result-notice .problem-explain__notice'
	},
	/** 自测任务点（iframe-self-test）：侧栏为考试组件体系（.exam-aside），
	 *  主体与作业一致（.container-problem/.problem-body/.problem-fixedbar），
	 *  仅侧栏导航结构不同 */
	selfTest: {
		navItem: '.exam-aside .subject-item',
		navOrderAttr: 'examasideclosesubjectitem',
		questionContainer: '.container-problem .subject-item',
		body: '.container-problem .problem-body',
		/** 提交按钮（与作业一致：problem-fixedbar 内的逐题"提交"） */
		submitButton: '.problem-fixedbar button.el-button--primary',
		/** 提交状态图标：已提交正确 dot-success / 已提交错误 dot-danger（样本：自测界面_包含已提交的状态序号.html） */
		statusIcon: '.dot.dot-success, .dot.dot-danger',
		/** 提交文本状态 */
		statusText: '.text-status'
	},
	/** 题目通用元素（作业/自测一致） */
	question: {
		/** 题型文本（如 "4.单选题(1分)"） */
		type: '.item-type',
		/** 答题器题干元素：选择题/主观题（兼容新版 problem-common 结构） */
		titleBody: '.problem-body, .problem-common__body',
		/** 答题器题干兜底：填空题题干与空格混排在 .item-body 的第一个 div */
		titleBodyFallback: '.item-body > div',
		/** 选择题选项 label（element-ui radio/checkbox，兼容旧版 list-unstyled 与新版 problem-common） */
		optionLabel: 'ul[class*="list-unstyled"] li label, ul.problem-common__options li label',
		/** 选项文本容器（去掉 A/B/C/D 字母与勾选框） */
		optionText: '.radioText, .checkboxText, .option-item__text',
		/** 选项选中标记：element-ui 的 is-checked */
		checkedClass: 'is-checked',
		/** 选项选中标记：自定义勾选图标（考试页） */
		checkIcon: '.el-icon-check',
		/** 横线填空题输入框 */
		blank: 'input.blank-item-dynamic, input[placeholder="输入答案"]',
		/** 主观题 UEditor 富文本编辑器 iframe */
		ueditor: 'iframe[id^="ueditor_"]',
		/** 简答原生 textarea */
		textarea: 'textarea'
	},
	/** 考试页（整卷渲染，参考 exam.html） */
	exam: {
		/** 题目容器 */
		question: '.exam-main--content .subject-item',
		/** 题干标题（含 exam-font 加密类） */
		title: ['h3', 'h4', 'h5', 'h6'].map((h) => `${h}.clearfix.exam-font`).join(','),
		/** 选项 li（单选/判断/多选） */
		option: 'ul.list-unstyled li, ul.list-inline.list-unstyled-radio li, ul.list-unstyled.list-unstyled-checkbox li'
	},
	/** 平台风控验证码 */
	captcha: '#homework-automation-risk-challenge',
	/** 作业确认弹窗（切题未保存提示） */
	confirmDialog:
		'.homework-problem-change-guard-dialog,.homework-problem-blank-submit-dialog,.homework-problem-batch-submit-dialog,.el-dialog.student-submit-guard',
	/** 可自动放弃未提交修改的确认弹窗（两种界面文案分别为"先不用了"和"取消"） */
	submitGuardDialog: '.el-dialog.student-submit-guard,.el-dialog.homework-problem-change-guard-dialog'
} as const;

/** 取题号序号：按任务类型读对应属性（作业 data-order，自测 examasideclosesubjectitem） */
function getYktNavOrder(el: HTMLElement, taskType: YktTaskType): string {
	return el.getAttribute(selectors[taskType].navOrderAttr) ?? '';
}

/**
 * 各字体的解密器实例（懒创建）。
 * 以字体源（URL）为 key：同一字体映射表终身缓存复用；
 * SPA 切换到新作业/考试下发了新字体文件时，新 URL 会创建新的解密器，
 * 避免旧映射表误用到新置换字体上。
 */
const fontDecryptors = new Map<string, FontDecryptor>();

/** 页面动态内容监听器（SPA 路由切换时先 stop 再重建） */
let fontWatchController: WatchController | undefined;

/**
 * 雨课堂作业/考试界面加密字体动态解密。
 *
 * 加密原理：页面下发的 exam_font_*.ttf 是 SourceHanSansSC-VF 的子集，
 * 字体中码点 X 的字形轮廓实际画的是另一个字（每次下发的置换表不同），
 * 因此"静态映射表"方案不可行，必须对当前页面的字体实时破解。
 *
 * 动态场景：题目默认隐藏，点击题号才渲染题目内容。本实现通过
 * watchElements 监听 DOM 变化，新出现的加密文字自动增量解密——
 * 同一字体的映射表只完整破解一次并常驻内存，切题时只需破解
 * 新出现的少量字符（通常 0~10 字，毫秒级完成）。
 *
 * @see 算法详解见 utils/font-decrypt/bitmap.ts 文件头注释
 */
async function setupYuketangFontDecrypt(doc: Document = document) {
	// 停止上一次页面（SPA 路由切换）遗留的监听器，避免重复解密
	fontWatchController?.stop();
	fontWatchController = undefined;
	const dec_msg = $message.info({ content: '字体解密中...', duration: 0 });

	// 尝试等待加密文字元素渲染（SPA 异步加载）；超时也不返回——
	// 监听器会在加密文字后续出现时自动解密（如从其他页面 SPA 跳转进来）
	// 注意：不能用 waitForElement——它写死全局 document，而加密文字可能在
	// iframe 的 document 里（会白等整个超时）。这里按 doc 短轮询，即时命中。
	const waitStart = Date.now();
	// 正文已渲染且连续多次轮询均无密文：本题无加密文字（如纯公式题），提前放行，
	// 迟到的密文仍由下方 watchElements 监听器兜底解密
	let noCipherStable = 0;
	while (!doc.querySelector(selectors.font.encrypted) && Date.now() - waitStart < 3000) {
		const bodyRendered = !!doc.querySelector(
			`${selectors.work.body}, ${selectors.selfTest.body}, .exam-body, .subject-item`
		);
		noCipherStable = bodyRendered ? noCipherStable + 1 : 0;
		if (noCipherStable >= 3) {
			$console.log('题目已渲染且未检测到加密文字，跳过初始解密等待。');
			break;
		}
		await $.sleep(200);
	}
	if (!doc.querySelector(selectors.font.encrypted)) {
		$console.log('暂未检测到加密文字，将持续监听页面变化。');
		dec_msg?.remove();
	}

	let firstDecrypt = true;
	const decryptEls = async (els: HTMLElement[]) => {
		// 只处理仍带加密标记的元素，并在任何异步操作【之前】改标为"解密中"：
		// 并发的重复调用（监听器/主动解密）会把这些元素过滤掉，
		// 否则【已解密的明文】会被再次过映射表（双重解密必然产生乱码）
		els = els.filter((el) => el.classList.contains(selectors.font.encrypted.replace('.', '')));
		if (els.length === 0) {
			return;
		}
		for (const el of els) {
			el.classList.remove(selectors.font.encrypted.replace('.', ''));
			el.classList.add(selectors.font.decrypting.replace('.', ''));
		}

		// 解密失败的元素做失败标记（fail-open）：
		// 文字按原样（密文）保留，避免残留导致就绪判定每题白等超时
		const markFailed = (groupEls: HTMLElement[]) => {
			for (const el of groupEls) {
				el.classList.remove(selectors.font.decrypting.replace('.', ''));
				el.classList.add(selectors.font.decryptFailed.replace('.', ''));
			}
		};

		// 字体源在每次解密时重新解析（惰性）：SPA 切换到新作业/考试时
		// 平台会下发新字体文件，不能使用初始化时缓存的旧 URL。
		// 雨课堂加密字体 URL 特征：fe_font/product/exam_font_*.ttf
		const findExamFontUrl = (): string | undefined => {
			const faces = listFontFaces(doc);
			// 1. @font-face 规则；同 document 连续作业会保留旧规则，优先使用最新声明
			const face = [...faces].reverse().find((f) => /exam|decrypt/i.test(f.family) || /exam_font|fe_font/.test(f.src));
			if (face) {
				return face.src;
			}
			// 2. 资源加载记录（findFontUrls 已改为读取目标 document 所属 window 的 performance）
			return findFontUrls(doc)
				.reverse()
				.find((u) => /exam_font|fe_font/.test(u));
		};

		// 考试字体可能晚于密文元素加载（@font-face 动态注入、字体文件异步请求），
		// 必须等待重试；绝不能 fallback 到其他字体——用错误字体破解出的
		// 垃圾映射比不解密更糟（密文被置换成另一套乱码且难以察觉）
		let examFontUrl = findExamFontUrl();
		const fontWaitStart = Date.now();
		while (!examFontUrl && Date.now() - fontWaitStart < 10_000) {
			await $.sleep(300);
			examFontUrl = findExamFontUrl();
		}
		if (!examFontUrl) {
			$console.warn(
				`[font-decrypt] 等待考试字体超时（@font-face=[${listFontFaces(doc)
					.map((f) => f.family)
					.join(', ')}], 字体文件=[${findFontUrls(doc).join(', ')}]），跳过解密。`
			);
			markFailed(els);
			return;
		}

		// 字体族匹配不到 @font-face 时，fallback 只允许使用考试字体
		const resolveFontSource = (family: string) => {
			const faces = listFontFaces(doc);
			return (
				[...faces].reverse().find((f) => family.includes(f.family) || f.family.includes(family))?.src ?? examFontUrl
			);
		};

		// 按元素实际使用的 font-family 分组（可能一页多个置换字体）
		const groups = new Map<string, HTMLElement[]>();
		for (const el of els) {
			// 元素可能位于 iframe 内，必须用其所属 document 的 window 取计算样式
			const view = el.ownerDocument.defaultView ?? window;
			const family = (view.getComputedStyle(el).fontFamily || '').split(',')[0].replace(/["']/g, '').trim();
			const group = groups.get(family) ?? [];
			group.push(el);
			groups.set(family, group);
		}
		for (const [family, groupEls] of groups) {
			const fontSource = resolveFontSource(family);
			if (!fontSource) {
				$console.warn(`[font-decrypt] 未找到字体 ${family} 对应的字体文件，跳过解密。`);
				markFailed(groupEls);
				continue;
			}
			try {
				let decryptor = fontDecryptors.get(fontSource);
				if (!decryptor) {
					decryptor = await FontDecryptor.create(fontSource, {
						refTableUrl: YKT_EXAM_REF_TABLE_URL,
						// 雨课堂加密字体是可变字体（wght 250-900），必须锁定为特征表对应的默认实例字重
						fontWeight: '250'
					});
					fontDecryptors.set(fontSource, decryptor);
				}
				await decryptor.decrypt(groupEls);
				// 解密后必须移除加密字体类：元素文本已还原为明文，
				// 继续用加密字体渲染会显示成错误的字形
				for (const el of groupEls) {
					el.classList.remove(selectors.font.decrypting.replace('.', ''));
					el.classList.add(selectors.font.decrypted.replace('.', ''));
				}
				if (firstDecrypt) {
					firstDecrypt = false;
					if (dec_msg) dec_msg.textContent = '字体解密完成，切换题目时将自动解密新内容。';
				}
			} catch (err) {
				$console.error(`[font-decrypt] 字体 ${family} 解密失败：`, String(err));
				markFailed(groupEls);
			}
		}
		setTimeout(() => {
			dec_msg?.remove();
		}, 3000);
	};

	// 当前文档的解密处理器（供主动解密调用）
	activeDecryptHandler = decryptEls;
	// 监听 DOM：初始内容 + 题目切换等动态渲染出的加密文字自动增量解密
	fontWatchController = watchElements(doc, selectors.font.encrypted, (found) => enqueueYktDecrypt(found));
	$console.log('字体动态解密已启动。');
}

/** 当前文档的解密处理器（由 setupYuketangFontDecrypt 设置） */
let activeDecryptHandler: ((els: HTMLElement[]) => Promise<void>) | undefined;
/** 解密调用串行队列（监听器与主动解密共用，防止并发重复解密） */
let decryptChain: Promise<void> = Promise.resolve();

/** 将一批元素送入解密串行队列（元素级去重在处理器内部完成） */
function enqueueYktDecrypt(els: HTMLElement[]): Promise<void> {
	const run = decryptChain.then(() => activeDecryptHandler?.(els));
	decryptChain = run.then(
		() => undefined,
		() => undefined
	);
	return run;
}

/**
 * 【API】立即解密 doc 中所有当前密文元素并等待完成。
 *
 * 答题程序读题前必须调用：不依赖监听器防抖/时序，直接同步触发解密，
 * 返回时 DOM 文本已稳定为明文（解密失败的元素按原样保留密文）。
 */
async function decryptYktNow(doc: Document): Promise<void> {
	await ensureYktFontDecrypt(doc);
	const els = Array.from(doc.querySelectorAll<HTMLElement>(selectors.font.encrypted));
	if (els.length) {
		await enqueueYktDecrypt(els);
	}
	// 等所有已排队的解密（包括监听器触发的）完成
	await decryptChain;
}

let fontDecryptSetupPromise: Promise<void> | undefined;
/** 当前监听器绑定的 document（iframe 切换后 contentDocument 会变，需重新安装） */
let fontDecryptSetupDoc: Document | undefined;

/** 练习题模式在同 document 切换新作业时，使下一次 ensure 重新初始化并使用新字体映射。 */
function resetYktFontDecryptForPracticeMode() {
	fontWatchController?.stop();
	fontWatchController = undefined;
	activeDecryptHandler = undefined;
	fontDecryptSetupPromise = undefined;
	fontDecryptSetupDoc = undefined;
	fontDecryptors.clear();
}

/**
 * 确保字体动态解密已启动（按 document 幂等）。
 * 字体解密脚本（可由用户关闭）和答题程序（读题前必须有明文）共用此入口。
 * 注意：AI学伴流程中每个作业任务点都是新 iframe（新 contentDocument），
 * doc 变化时必须重新安装监听器，否则新页面的密文永远不会被解密。
 */
function ensureYktFontDecrypt(doc: Document = document): Promise<void> {
	if (!fontDecryptSetupPromise || fontDecryptSetupDoc !== doc) {
		fontDecryptSetupDoc = doc;
		fontDecryptSetupPromise = setupYuketangFontDecrypt(doc).catch((err) => {
			// 失败允许下次重试
			fontDecryptSetupPromise = undefined;
			fontDecryptSetupDoc = undefined;
			throw err;
		});
	}
	return fontDecryptSetupPromise;
}

/**
 * 从 .item-type 文本解析题型（如 "4.单选题(1分)"）。
 * 填空/简答统一按 completion 处理（无选项，逐空填写）。
 */
function parseYktQuestionType(typeText: string): 'single' | 'multiple' | 'judgement' | 'completion' | undefined {
	if (typeText.includes('单选')) {
		return 'single';
	}
	if (typeText.includes('多选')) {
		return 'multiple';
	}
	if (typeText.includes('判断')) {
		return 'judgement';
	}
	// 填空/简答/问答/主观题统一按 completion 处理（无选项，直接填充答案）
	if (
		typeText.includes('填空') ||
		typeText.includes('简答') ||
		typeText.includes('问答') ||
		typeText.includes('主观')
	) {
		return 'completion';
	}
	return undefined;
}

/** 当前激活题目的标识（题号+题型，如 "4.单选题(1分)"），用于检测切题与防死循环 */
function currentYktQuestionMarker(doc: Document, taskType: YktTaskType): string {
	return (
		doc
			.querySelector(`${selectors[taskType].questionContainer} ${selectors.question.type}`)
			?.textContent?.replace(/\s+/g, '') ?? ''
	);
}

/**
 * 填充主观题的 UEditor 富文本编辑器。
 *
 * 优先使用页面 UEditor API（`UE.getEditor(容器id).setContent`，
 * 会触发 contentchange 使"提交"按钮解除禁用）；API 不可用时
 * 直接写入编辑器 iframe 的 body 并派发 input 事件兜底。
 */
function fillYktUEditor(iframe: HTMLIFrameElement, answer: string) {
	// 纯文本答案转义为安全 HTML（按换行分段）
	const html =
		'<p>' +
		answer.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n+/g, '</p><p>') +
		'</p>';
	// UEditor 容器 id 形如 ueditor-<rand>（注意与 iframe 的 ueditor_<n> 下划线区分）
	const containerId = iframe.closest('[id^="ueditor-"]')?.id;
	const ue = (iframe.ownerDocument.defaultView as any)?.UE;
	if (containerId && ue) {
		try {
			const editor = ue.getEditor(containerId);
			// ready(fn)：编辑器未初始化完成时会延迟执行
			editor.ready(() => editor.setContent(html));
			return;
		} catch (err) {
			$console.warn('[answer] UEditor API 填充失败，尝试直接写入：', String(err));
		}
	}
	const body = iframe.contentDocument?.body;
	if (body) {
		body.innerHTML = html;
		body.dispatchEvent(new Event('input', { bubbles: true }));
	}
}

async function getYktRemotePlaywrightPage(): Promise<RemotePage | undefined> {
	try {
		return await BackgroundProject.scripts.dev.methods.getRemotePlaywrightCurrentPage();
	} catch (error) {
		$console.warn('[answer] 软件辅助不可用，使用 JS 点击：', String(error));
		return undefined;
	}
}

/** 验证码完成后复检软件环境；用户尚未开启软件辅助时给出明确指引。 */
async function checkYktPlaywrightAfterCaptcha(): Promise<RemotePage | undefined> {
	const remotePage = await getYktRemotePlaywrightPage();
	if (!remotePage) {
		$playwright.showError('tip');
	}
	return remotePage;
}

type YktClickHandler = (element: HTMLElement, verify?: () => boolean) => Promise<void>;
type YktRemotePageSource = RemotePage | undefined | (() => RemotePage | undefined);

/** 软件辅助点击优先；不可用、执行异常或点击后状态未更新时回退 JS 点击。 */
function createYktClickHandler(remotePageSource: YktRemotePageSource, iframe?: HTMLIFrameElement): YktClickHandler {
	return async (element, verify) => {
		const remotePage = typeof remotePageSource === 'function' ? remotePageSource() : remotePageSource;
		let remoteClicked = false;
		if (remotePage) {
			try {
				const delay = 30 + Math.floor(Math.random() * 70);
				if (iframe) {
					// RemotePage 不支持 frameLocator，同源 iframe 需把元素中心换算为顶层页面视口坐标。
					iframe.scrollIntoView({ behavior: 'smooth', block: 'center' });
					element.scrollIntoView({ behavior: 'smooth', block: 'center' });
					await $.sleep(700);
					const frameRect = iframe.getBoundingClientRect();
					const rect = element.getBoundingClientRect();
					await remotePage['mouse.click'](
						frameRect.left + iframe.clientLeft + rect.left + rect.width / 2,
						frameRect.top + iframe.clientTop + rect.top + rect.height / 2,
						{ delay }
					);
				} else {
					await remotePage.click(element, { delay });
				}
				remoteClicked = true;
			} catch (error) {
				$console.warn('[answer] 软件辅助点击异常，回退 JS 点击：', String(error));
			}
		}
		if (remoteClicked) {
			if (!verify) {
				return;
			}
			const start = Date.now();
			while (Date.now() - start < 1500) {
				if (verify()) {
					return;
				}
				await $.sleep(100);
			}
			// RemotePlaywright 会吞掉部分远程请求异常，通过业务状态未变化覆盖这类静默失败。
			$console.warn('[answer] 软件辅助点击后状态未更新，回退 JS 点击。');
		}
		element.click();
	};
}

/**
 * 提交当前题目的答案。
 * 雨课堂平台切换题目不会自动保存答案，必须每题作答后立即点击"提交"。
 * 返回是否成功发起提交（按钮不可用说明本题无可提交内容）。
 */
async function submitYktCurrentQuestion(
	doc: Document,
	order: string,
	taskType: YktTaskType,
	clickElement: YktClickHandler
): Promise<boolean> {
	/** 本题在导航中是否已出现完成标记（提交成功的可靠信号）。
	 *  注意必须用题号定位：提交成功后平台会自动切到下一题，active 已变化。
	 *  选择题等显示状态图标；主观题提交后显示"未批改"文本状态（无图标）。 */
	const hasStatusMark = () => {
		const item = Array.from(doc.querySelectorAll<HTMLElement>(selectors[taskType].navItem)).find(
			(el) => getYktNavOrder(el, taskType) === order
		);
		return (
			!!item?.querySelector(selectors[taskType].statusIcon) ||
			!!item?.querySelector(selectors[taskType].statusText)?.textContent?.includes('未批改')
		);
	};
	// 仅练习题模式作业补充正文批改结果；iframe 作业/自测仍沿用原完成算法。
	const hasSubmissionFeedback =
		taskType === 'work' && !doc.defaultView?.frameElement
			? () => hasStatusMark() || !!doc.querySelector(selectors.work.submissionResult)
			: hasStatusMark;
	// 实测发现偶发"点击提交但未生效"（按钮恢复可用但无完成标记），需要重试
	for (let attempt = 0; attempt < 2; attempt++) {
		// 提交按钮可能会出现额外文本，例如（剩余 x 次 提交）
		const submitBtn = Array.from(doc.querySelectorAll<HTMLElement>(selectors[taskType].submitButton)).find((b) => {
			const disabled =
				Boolean((b as HTMLButtonElement).disabled) ||
				b.classList.contains('is-disabled') ||
				b.classList.contains('disabled') ||
				b.getAttribute('aria-disabled') === 'true';
			return b.textContent?.trim().includes('提交') && !disabled;
		});
		if (!submitBtn) {
			// 按钮不可用：已提交成功（按钮变为"已提交"/禁用）或无答案可提交
			return attempt > 0 ? hasSubmissionFeedback() : false;
		}
		// 首次优先软件辅助；未检测到提交状态时，第二次重试直接使用 JS，覆盖远程静默失败。
		if (attempt === 0) {
			await clickElement(submitBtn);
		} else {
			submitBtn.click();
		}
		await $.sleep(1000);
		// 等待提交完成（以导航状态标记为准），超时进入重试判定
		const waitStart = Date.now();
		while (Date.now() - waitStart < 10_000) {
			if (hasSubmissionFeedback()) {
				return true;
			}
			await $.sleep(300);
		}
	}
	$console.error('未检测到完成状态。');
	return false;
}

/**
 * 等待当前题目"可用"。就绪条件（需连续两次满足，防 Vue 分批渲染与解密竞态）：
 *   1. 题目标识已渲染（切题后 marker 变化）
 *   2. 正文有非空文本或图片（防止"题号先渲染、正文经 XHR 后到"时读到空/密文；
 *      纯公式题题干只有 img.kfformula，无文本）
 *   3. 无残留密文/解密中的元素（解密通过 decryptYktNow 主动触发，不依赖监听器时序）
 * 超时后放行（降级处理）。
 */
async function waitYktQuestionReady(
	prevMarker: string | null,
	doc: Document,
	taskType: YktTaskType,
	timeoutMs = 15000
) {
	const start = Date.now();
	// 1. 等题目渲染：首题等 marker 出现；切题后等 marker 变化
	while (Date.now() - start < timeoutMs) {
		const marker = currentYktQuestionMarker(doc, taskType);
		if (marker && marker !== prevMarker) {
			break;
		}
		await $.sleep(200);
	}
	// 2. 等"正文已渲染且已解密"（作业/自测主体区域均为 .container-problem）
	const scope = '.container-problem';
	let stable = 0;
	while (Date.now() - start < timeoutMs) {
		// 主动解密当前密文并等待完成（幂等；无密文时立即返回）
		await decryptYktNow(doc);
		// 纯公式/图片题题干没有文本（仅 img.kfformula 等），图片也算有效内容，
		// 否则会一直误判"正文未渲染"而等待到超时
		const body = doc.querySelector(selectors[taskType].body);
		const hasContent = !!body?.textContent?.trim() || !!body?.querySelector('img');
		const hasCipher = !!doc.querySelector(
			`${scope} ${selectors.font.encrypted}, ${scope} ${selectors.font.decrypting}`
		);
		if (hasContent && !hasCipher) {
			stable++;
			if (stable >= 2) {
				return;
			}
		} else {
			stable = 0;
		}
		await $.sleep(200);
	}
	$console.warn(`[answer] 等待题目就绪超时（${timeoutMs}ms），将就绪状态降级继续。`);
}

/**
 * 雨课堂作业答题 worker（逐题切换作答）。
 *
 * 页面特点：同一时刻 DOM 中只有当前一题（.container-problem .subject-item），
 * 通过点击"下一题"或左侧题号切换，内容为 Vue 动态渲染且文字可能被字体加密。
 *
 * 流程（参考 zhs.ts 校内学分课 xnkWork 的逐题作答模式）：
 *   确保字体解密启动 -> 等题目渲染+解密 -> 搜题作答 -> 点"下一题" -> 循环
 */
/**
 * 克隆题目元素用于文本提取，并将新版公式图片还原为 LaTeX 文本。
 *
 * 雨课堂新版公式题为 <img class="kfformula" src="data:image/png;base64,...">，
 * LaTeX 源码保存在 data-latex 属性（data-slatex 为反斜杠双写的转义版，仅作兜底）。
 * 若直接提取 img src，会向题干/选项注入大段 base64 文本导致搜题失败；
 * 这里在克隆体上将公式图片替换为 $...$ 包裹的 LaTeX 文本（不破坏页面显示），
 * 普通图片仍走 extractTextWithImages 的 URL 提取逻辑。
 */
function cloneYktForTextExtract(el: HTMLElement): HTMLElement {
	const clone = el.cloneNode(true) as HTMLElement;
	for (const img of Array.from(clone.querySelectorAll('img.kfformula'))) {
		const latex = img.getAttribute('data-latex') || (img.getAttribute('data-slatex') || '').replace(/\\\\/g, '\\');
		img.replaceWith(latex.trim() ? ` $${latex}$ ` : ' [公式] ');
	}
	return clone;
}

/**
 * 提取题干文本：横线填空题的答案输入框（placeholder="输入答案"）无文本内容，
 * 提取时会"消失"导致题库无法识别这是填空题；
 * 这里先克隆元素并把每个横线输入框替换为 ____ 文本再提取，
 * 如 "…内容包括：____、____、____、____。"
 */
function extractYktTitleText(el: HTMLElement): string {
	return extractYktTitle(el).text;
}

/**
 * 提取题干文本与图片：横线填空题的答案输入框（placeholder="输入答案"）无文本内容，
 * 提取时会"消失"导致题库无法识别这是填空题；
 * 这里先克隆元素并把每个横线输入框替换为 ____ 文本再提取，
 * 如 "…内容包括：____、____、____、____。"
 *
 * images 按文档顺序收集题目图片 URL（雨课堂图片题为 qn-sc0.yuketang.cn/ue_i/ 无扩展名链接），
 * 供 buildAnswererEnv 图片题优化（suggestion 提示词 + base64 上传）使用。
 */
function extractYktTitle(el: HTMLElement): { text: string; images: string[] } {
	const clone = cloneYktForTextExtract(el);
	for (const input of Array.from(clone.querySelectorAll(selectors.question.blank))) {
		input.replaceWith('____');
	}
	return extractTextWithImages(clone);
}

function createYktAnswerWorker(
	{ answererWrappers, period, thread, redundanceWordsText, answerSeparators }: CommonWorkOptions,
	clickElement: YktClickHandler
) {
	const redundanceWords = redundanceWordsText.split('\n').filter(Boolean);
	/** 题干提取（含图片 URL 数组，供图片题优化：suggestion 提示词占位符 + base64 上传题库） */
	const titleTransformWithImages = (titles: (HTMLElement | null)[]) => {
		const results = titles
			// 纯公式/图片题干 innerText 为空但仍是有效题目（公式会提取为 LaTeX 文本），不能过滤
			.filter((t): t is HTMLElement => !!t && (!!t.textContent?.trim() || !!t.querySelector('img')))
			.map((t) => {
				const extracted = extractYktTitle(t);
				return {
					text: removeRedundantWords(
						StringUtils.of(extracted.text).nowrap(' ').nospace().toString().trim(),
						redundanceWords
					),
					images: extracted.images
				};
			});
		return { text: results.map((r) => r.text).join(','), images: results.flatMap((r) => r.images) };
	};
	const titleTransform = (titles: (HTMLElement | null)[]) => titleTransformWithImages(titles).text;

	/** 选项提取：取选项内容部分（去掉 A/B/C/D 字母与勾选框），文本与图片分离 */
	const optionExtract = (option: HTMLElement): { text: string; images: string[] } => {
		// 判断题选项为 √/× 图标（无文本，input value="true/false"），
		// 用 value 合成文本供默认答案解析器匹配（对/错词表）
		const input = option.querySelector('input');
		if (input?.value === 'true') {
			return { text: '对', images: [] };
		}
		if (input?.value === 'false') {
			return { text: '错', images: [] };
		}
		const textEl = option.querySelector(selectors.question.optionText);
		// 经克隆提取：选项中的 kfformula 公式图片还原为 LaTeX 文本，普通图片保留 URL
		return extractTextWithImages(cloneYktForTextExtract((textEl as HTMLElement) ?? option));
	};
	const optionText = (option: HTMLElement) => optionExtract(option).text;

	// OCSWorker 的 root 传字符串时会在【全局 document】上查询，
	// 而雨课堂作业在 iframe 内（AI学伴课程页内嵌 iframe-exercise），
	// 必须传元素数组；doWork 每次调用都会重新读取 root，
	// 因此数组内容由 runYktAnswerLoop 在每次作答前从目标 document 实时刷新。
	const questionRootRef: HTMLElement[] = [];

	const worker = new OCSWorker({
		// 当前激活题目的容器（注意与左侧导航 .problems-aside 中的同名 .subject-item 区分）
		root: questionRootRef,
		// 切题、提交和验证码都会重建题目 root，不能用 root 脱离文档判断页面失效；
		// 页面/iframe 级存活检测由 createYktEmbeddedWorkLoop 负责。
		elements: {
			// 题干：选择题/主观题为 .problem-body；填空题的题干与空格输入框混排在
			// .item-body 的第一个 div 中（无 .problem-body），取该容器兜底
			titles: (root) => {
				const pb = $qsa(root as HTMLElement, selectors.question.titleBody);
				return pb.length ? pb : $qsa(root as HTMLElement, selectors.question.titleBodyFallback).slice(0, 1);
			},
			type: selectors.question.type,
			options: (root) => {
				// 选择题为选项 label（element-ui radio/checkbox）
				const labels = $qsa(root, selectors.question.optionLabel);
				if (labels.length) {
					return labels;
				}
				// 主观题为 UEditor 富文本编辑器（iframe 作为填充目标）；
				// 填空题为横线输入框（blank-item-dynamic / placeholder="输入答案"）；简答为原生 textarea
				const editors = $qsa(root, selectors.question.ueditor);
				if (editors.length) {
					return editors;
				}
				const blanks = $qsa(root, selectors.question.blank);
				return blanks.length ? blanks : $qsa(root, selectors.question.textarea);
			}
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		answerer: createCommonAnswerer({
			// 携带 images：图片题（雨课堂 ue_i 无扩展名图片）走图片题优化上传，答案 [图片N] 还原后参与匹配
			titleTransform: (elements) => titleTransformWithImages(elements.titles),
			optionsTransform: (elements, ctx) => {
				// 顺带解析题型写入上下文
				ctx.type = parseYktQuestionType(elements.type?.[0]?.textContent ?? '');
				if (ctx.type === 'completion') {
					return '';
				}
				const results: { text: string; images: string[] }[] = (elements.options ?? []).map((o: HTMLElement) =>
					optionExtract(o)
				);
				return {
					text: results.map((r) => r.text).join('\n'),
					cacheOptions: results.map((r) => r.text),
					images: results.flatMap((r) => r.images)
				};
			},
			answererWrappers,
			period
		}),
		work: async (ctx) => {
			const type = ctx.type ?? defaultWorkTypeResolver(ctx) ?? 'single';
			const resolver = createDefaultQuestionResolver(ctx, (o: HTMLElement) => optionText(o))[type];
			if (!resolver) {
				return { finish: false };
			}
			return await resolver(
				ctx.searchInfos,
				(ctx.elements.options ?? []) as HTMLElement[],
				async (t, answer, option) => {
					if (t === 'judgement' || t === 'single' || t === 'multiple') {
						// element-ui：is-checked / input.checked 表示已选中，避免重复点击导致取消选择
						if (
							option &&
							!option.classList.contains(selectors.question.checkedClass) &&
							(option.querySelector('input') as HTMLInputElement | null)?.checked !== true
						) {
							await clickElement(
								option,
								() =>
									option.classList.contains(selectors.question.checkedClass) ||
									(option.querySelector('input') as HTMLInputElement | null)?.checked === true
							);
							await $.sleep(300);
						}
					} else if (t === 'completion' && answer.trim()) {
						if (option?.tagName === 'IFRAME') {
							// 主观题：UEditor 富文本编辑器
							fillYktUEditor(option as unknown as HTMLIFrameElement, answer);
							await $.sleep(300);
						} else {
							// 填空题为 input 文本框，简答为 textarea
							const input =
								option?.tagName === 'TEXTAREA' || option?.tagName === 'INPUT'
									? (option as unknown as HTMLInputElement | HTMLTextAreaElement)
									: (option?.querySelector('textarea,input') as HTMLInputElement | HTMLTextAreaElement | null);
							if (input) {
								input.value = answer;
								// Vue 受控组件必须派发 input 事件才能同步数据
								input.dispatchEvent(new Event('input', { bubbles: true }));
								await $.sleep(200);
							}
						}
					}
				}
			);
		},
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(current) {
			updateDynamicResult(current, titleTransform);
		},
		onResultsUpdate(current, _, res) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(current, titleTransform);
		}
	});

	return { worker, questionRootRef };
}

/**
 * 逐题作答循环（独立作业页与 AI 学伴内嵌任务点共用）：
 * 作答当前题 -> 立即提交本题（平台切题不保存答案）-> 点击"下一题" -> 等待切换与解密 -> 继续。
 * 返回全部题目的作答结果与是否全部完成（用于结尾统计与提示）。
 *
 * @param questionRootRef 题目容器引用数组（doWork 每次调用都重新读取，
 *                        这里在每次作答前从 doc 实时刷新）
 * @param doc             题目所在的 document（作业在 iframe 内时为 iframe.contentDocument）
 */
/**
 * 等待平台风控验证码完成。
 *
 * 作业自动答题触发风控时页面出现 #homework-automation-risk-challenge 元素，
 * 必须由用户手动完成验证，否则无法继续自动答题。
 * 元素不存在时立即返回；存在则挂起直到用户完成验证（元素消失）。
 */
async function waitYktCaptcha(
	doc: Document,
	shouldContinue: () => boolean,
	onCaptchaCompleted: () => Promise<void>
): Promise<void> {
	// 作业在 iframe 内，优先在 doc 中查找；兜底顶层 document
	const getCaptcha = () => doc.querySelector(selectors.captcha);
	if (!getCaptcha()) {
		return;
	}
	$msgwc.warn('[answer] 检测到平台风控验证码，等待手动完成...');
	const message = $message.warn({
		content: '检测到平台风控验证码，请手动完成验证，完成后将自动继续答题。',
		duration: 0
	});
	CommonProject.scripts.settings.methods.notificationBySetting(
		'雨课堂脚本：检测到平台风控验证码，请手动完成验证，完成后将自动继续答题。',
		{ duration: 0 }
	);
	await new Promise<void>((resolve) => {
		const interval = setInterval(() => {
			if (!getCaptcha() || !shouldContinue()) {
				clearInterval(interval);
				resolve();
			}
		}, 1000);
	});
	message?.remove();
	if (!getCaptcha() && shouldContinue()) {
		await onCaptchaCompleted();
		$message.success('验证码已完成，继续自动答题。');
	}
}

/**
 * 雨课堂的切换序号确认、如果有未保存的题目会出现弹窗，这里等待用户确认
 * 包括：批量未保存答案的提交、单题未保存答案提交
 */
async function waitYktWorkConfirmDialog(
	doc: Document,
	shouldContinue: () => boolean,
	clickElement: YktClickHandler,
	waitForDialogMs = 0
): Promise<void> {
	const isDialogVisible = (el: HTMLElement) =>
		el.parentElement?.classList.contains('el-dialog__wrapper') && el.parentElement.style.display !== 'none';
	const getDialog = () => Array.from(doc.querySelectorAll<HTMLElement>(selectors.confirmDialog)).some(isDialogVisible);
	const waitStart = Date.now();
	while (!getDialog() && shouldContinue() && Date.now() - waitStart < waitForDialogMs) {
		await $.sleep(200);
	}

	// 可自动放弃未提交修改的弹窗无需用户介入，兼容"先不用了"和"取消"两种文案。
	const submitGuard = Array.from(doc.querySelectorAll<HTMLElement>(selectors.submitGuardDialog)).find(isDialogVisible);
	const cancelButton = submitGuard
		? Array.from(submitGuard.querySelectorAll<HTMLElement>('.rain-btn')).find((el) =>
				['先不用了', '取消'].includes(el.textContent?.trim() ?? '')
		  )
		: undefined;
	if (submitGuard && cancelButton) {
		await clickElement(cancelButton, () => !submitGuard.isConnected || !isDialogVisible(submitGuard));
		await $.sleep(300);
	}
	if (!getDialog()) {
		return;
	}
	$msgwc.warn('[answer] 检测到作业存在未保存答案，等待手动确认...');
	const message = $message.warn({
		content: '检测到作业存在未保存答案，请手动确认 。',
		duration: 0
	});
	CommonProject.scripts.settings.methods.notificationBySetting('雨课堂脚本：检测到作业存在未保存答案，请手动确认 。', {
		duration: 0
	});
	await new Promise<void>((resolve) => {
		const interval = setInterval(() => {
			if (!getDialog() || !shouldContinue()) {
				clearInterval(interval);
				resolve();
			}
		}, 1000);
	});
	message?.remove();
}

async function runYktAnswerLoop(
	worker: OCSWorker<any>,
	questionRootRef: HTMLElement[],
	doc: Document,
	taskType: YktTaskType,
	isWorkContextAlive: () => boolean,
	clickElement: YktClickHandler,
	onCaptchaCompleted: () => Promise<void>
): Promise<{ results: WorkResult<any>[]; completedAll: boolean }> {
	const shouldContinue = () => worker.isClose === false && isWorkContextAlive();
	const allResults: WorkResult<any>[] = [];
	try {
		// 答题依赖解密后的明文，无论字体解密脚本是否开启都要确保启动
		await ensureYktFontDecrypt(doc);
	} catch (err) {
		$console.error('字体解密初始化失败：', String(err));
	}

	// 左侧导航中的"未完成"题号，满足以下任一条件均视为已完成，不应重复作答
	// （否则可能把已提交的正确答案改错）：
	//   1. 含状态图标标记（success=已提交且正确，danger=已提交但错误）
	//   2. 含"未批改"文本状态（已作答待批改——无状态图标，需按文本排除）
	const getUnfinishedNavItems = () =>
		Array.from(doc.querySelectorAll<HTMLElement>(selectors[taskType].navItem)).filter((el) => {
			if (el.querySelector(selectors[taskType].statusIcon)) {
				return false;
			}
			if (el.querySelector(selectors[taskType].statusText)?.textContent?.includes('未批改')) {
				return false;
			}
			return true;
		});

	// 已处理的题号（按序号记录，不依赖平台状态刷新，防重复作答）
	const processedOrders = new Set<string>();
	const processedMarkers = new Set<string>();
	let prevMarker: string | null = null;
	let completedAll = false;
	while (shouldContinue()) {
		// 风控验证码检测：每次切题（点击下一题/题号）后、作答前执行，
		// 出现风控验证码时挂起等待用户手动完成验证
		await waitYktCaptcha(doc, shouldContinue, onCaptchaCompleted);
		if (!shouldContinue()) {
			break;
		}
		// 每轮重新计算未完成列表；processedOrders 仅防重复尝试，不能作为完成依据。
		const unsubmitted = getUnfinishedNavItems();
		if (unsubmitted.length === 0) {
			completedAll = true;
			break;
		}
		const unfinished = unsubmitted.filter((el) => !processedOrders.has(getYktNavOrder(el, taskType)));
		if (unfinished.length === 0) {
			$console.warn('[answer] 仍有未提交题目，但均已尝试过；请检查题库无答案或提交失败的题目。');
			break;
		}
		// 当前激活的未完成题优先作答，否则点击切换到第一个未完成题
		let target = unfinished.find((n) => n.classList.contains('active'));
		if (!target) {
			target = unfinished[0];
			const targetOrder = getYktNavOrder(target, taskType);
			prevMarker = currentYktQuestionMarker(doc, taskType);
			await clickElement(target, () =>
				Array.from(doc.querySelectorAll<HTMLElement>(selectors[taskType].navItem)).some(
					(el) => el.classList.contains('active') && getYktNavOrder(el, taskType) === targetOrder
				)
			);
			await $.sleep(1000);
			await waitYktWorkConfirmDialog(doc, shouldContinue, clickElement);
		}
		await waitYktQuestionReady(prevMarker, doc, taskType);
		const marker = currentYktQuestionMarker(doc, taskType);
		// 防死循环：marker 重复说明切换失败/状态异常
		if (marker && processedMarkers.has(marker)) {
			// 弹窗可能延迟出现，终止前再处理一次；成功切题则重新进入主循环。
			await waitYktWorkConfirmDialog(doc, shouldContinue, clickElement, 3000);
			await $.sleep(1000);
			if (currentYktQuestionMarker(doc, taskType) !== marker) {
				continue;
			}
			$console.warn(`[answer] 题目 "${marker}" 重复出现（切换失败或状态未刷新），终止作答以防死循环。`);
			break;
		}
		const order = getYktNavOrder(target, taskType);
		const markerOrder = marker?.match(/^\d+/)?.[0];
		if (order && markerOrder && order !== markerOrder) {
			// 切题失败时绝不能把当前旧题当成目标题作答，也不能提前占用目标 order。
			$console.warn(`[answer] 当前题目 "${marker}" 与目标题号 "${order}" 不一致，终止本次切题。`);
			break;
		}
		if (marker) {
			processedMarkers.add(marker);
		}
		if (order) {
			processedOrders.add(order);
		}
		// 刷新题目容器引用（doWork 每次调用都重新读取 root 数组）
		questionRootRef.splice(
			0,
			questionRootRef.length,
			...Array.from(doc.querySelectorAll<HTMLElement>(selectors[taskType].questionContainer))
		);
		if (questionRootRef.length === 0) {
			break;
		}
		try {
			const results = await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			allResults.push(...results);
			const finished = !!results[0]?.result?.finish;
			// 平台切换题目不会保存答案，必须每题作答后立即提交
			if (finished) {
				const submitted = await submitYktCurrentQuestion(doc, order, taskType, clickElement);
				if (!submitted) {
					$console.warn(`[answer] 本题提交失败: ${marker}`);
				}
			}
			await $.sleep(1000);
			// 防止用户手动选择、脚本点击下一题而不是提交按钮 => 导致的确认弹窗。
			await waitYktWorkConfirmDialog(doc, shouldContinue, clickElement);
			// 记录本轮真实题目标识，供下一轮确认自动切题确实发生。
			prevMarker = marker;
		} catch (err) {
			$msgwc.error('[answer] 答题异常，终止作答：' + String(err));
			break;
		}
	}
	return { results: allResults, completedAll };
}

/**
 * 创建作业答题 Worker 并驱动"逐题作答 -> 逐题提交 -> 下一题"主循环
 *（平台切题不保存答案，必须逐题提交）。
 * 全部完成后任务点自动标记完成，学习流程继续下一节。
 */
function createYktEmbeddedWorkLoop(
	opts: CommonWorkOptions,
	doc: Document,
	onDone: (completedAll: boolean) => void,
	taskType: YktTaskType,
	isWorkContextAlive: () => boolean,
	clickElement: YktClickHandler,
	onCaptchaCompleted: () => Promise<void>
) {
	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({ dynamic: true });

	const { worker, questionRootRef } = createYktAnswerWorker(opts, clickElement);
	dynamicWorkTips(worker);
	// 题目 root 会随切题、提交和验证码反复重建，仅任务容器移除或 iframe 文档替换才代表上下文失效。
	const contextTimer = setInterval(() => {
		if (isWorkContextAlive()) {
			return;
		}
		clearInterval(contextTimer);
		CommonProject.scripts.workResults.methods.clearResults();
		$message.warn({ content: '作业页面已跳转或刷新，答题程序已自动关闭。', duration: 0 });
		worker.emit('close');
	}, 1000);
	worker.once('close', () => clearInterval(contextTimer));
	worker.once('done', () => clearInterval(contextTimer));
	(async () => {
		const { results, completedAll } = await runYktAnswerLoop(
			worker,
			questionRootRef,
			doc,
			taskType,
			isWorkContextAlive,
			clickElement,
			onCaptchaCompleted
		);
		worker.emit('done');

		// 平台切换题目不会保存答案，作答循环中已逐题提交。
		// 未全部完成时给出醒目提示，由用户手动处理剩余题目
		const finishCount = results.filter((r) => r.result?.finish).length;
		const totalCount = doc.querySelectorAll(selectors[taskType].navItem).length || results.length;
		if (!completedAll) {
			$message.warn({
				content: `题目未全部完成（已作答提交 ${finishCount}/${results.length} 题），请手动检查剩余题目。`,
				duration: 60
			});
		} else {
			$message.success({ content: `作业完成，全部 ${totalCount} 题已作答并逐题提交。` });
		}
		onDone(completedAll);
	})();
	return worker;
}

/**
 * 观看视频
 * @param setting
 * @returns
 */
async function watch(options: { volume: number; playbackRate: number }) {
	const set = async () => {
		await $.sleep(1000);

		// 这里无法通过直接修改数值来修改倍速和音量，需要调用播放器的接口来修改
		const video_vue_data = $qs<any>('.xtplayer')?.__vue__;
		if (video_vue_data) {
			video_vue_data.player.options.speed.value = parseFloat(options.playbackRate.toString());
			video_vue_data.player.options.volume.value = options.volume;
			// 应用更改的音量和倍速设置
			video_vue_data.player.init();
		}

		const media = (await waitForElement('video', {
			timeout_seconds: 10,
			timeout_message: '视频元素加载超时'
		})) as HTMLMediaElement;
		console.log('media', media);
		await $.sleep(1000);
		if (media) {
			state.study.currentMedia = media;
			// 部分普通视频没有暴露播放器实例，或初始化后仍使用默认倍速。
			const rate = Number(options.playbackRate);
			if (media.playbackRate !== rate) media.playbackRate = rate;
			// 重置视频进度
			media.currentTime = 1;
		}
		return media;
	};
	$message.info('开始播放');

	return new Promise<void>((resolve, reject) => {
		/** 当前正在播放的视频元素 */
		let currentVideo: HTMLMediaElement | undefined;
		/** 视频切换检测定时器 */
		let videoCheckInterval: ReturnType<typeof setInterval> | undefined;
		/** 连续获取视频失败的次数，防止无限重试 */
		let failCount = 0;

		const clearCheckInterval = () => {
			if (videoCheckInterval !== undefined) {
				clearInterval(videoCheckInterval);
				videoCheckInterval = undefined;
			}
		};

		const bindEvents = (video: HTMLMediaElement) => {
			video.onpause = async () => {
				if (!video.ended) {
					await $.sleep(1000);
					video.play();
				}
			};
			video.onended = () => {
				clearCheckInterval();
				$msgwc.success('视频学习完成');
				// 正常播放结束
				resolve();
			};
		};

		const watch = async () => {
			try {
				const media = await set();

				if (!media) {
					// 视频不存在，稍后重新观看
					failCount++;
					if (failCount >= 5) {
						reject(new Error('video not found!'));
						return;
					}
					$message.info({ content: '未检测到视频，稍后重试...' });
					setTimeout(watch, 3000);
					return;
				}

				failCount = 0;
				currentVideo = media;
				bindEvents(media);
				playMedia(() => media.play());

				// 检测视频是否被切换，切换后重新观看并继承当前 promise 的 resolve
				clearCheckInterval();
				videoCheckInterval = setInterval(() => {
					if (currentVideo?.isConnected === false) {
						clearCheckInterval();
						$message.info({ content: '检测到视频切换...' });
						resolve();
					}
				}, 3000);
			} catch (e) {
				clearCheckInterval();
				reject(e);
			}
		};

		watch();
	});
}

/**
 * 观看视频
 * @param setting
 * @returns
 */
async function ai_watch(options: { volume: number; playbackRate: number }) {
	const set = async () => {
		// 上面操作会导致元素刷新，这里重新获取视频
		await $.sleep(1000);
		const media = (await waitForElement('.detail-container video', {
			timeout_seconds: 10,
			timeout_message: 'AI数字人视频元素加载超时'
		})) as HTMLMediaElement;
		console.log('media', media);
		await $.sleep(1000);
		state.study.currentMedia = media;
		state.study.is_ai_watch_mode = true;

		// 如果已经播放完了，则重置视频进度
		media.currentTime = 1;
		// 音量
		media.volume = options.volume;
		media.playbackRate = options.playbackRate;
		return state.study.currentMedia;
	};
	$message.info('开始播放');
	const video = await set();

	if (!video) {
		throw new Error('video not found!');
	}

	return new Promise<void>((resolve, reject) => {
		const videoCheckInterval = setInterval(async () => {
			// 如果视频元素无法访问，证明已经切换了视频
			if (video?.isConnected === false) {
				clearInterval(videoCheckInterval);
				$message.info({ content: '检测到视频切换中...' });
				/**
				 * 元素无法访问证明用户切换视频了
				 * 所以不往下播放视频，而是重新播放用户当前选中的视频
				 */
				resolve();
			}
		}, 3000);

		playMedia(() => video?.play());

		video.onpause = async () => {
			if (!video?.ended) {
				await $.sleep(1000);
				video?.play();
			}
		};

		video.onended = () => {
			clearInterval(videoCheckInterval);
			// 正常切换下一个视频
			resolve();
		};
	});
}

function examination(opts: CommonWorkOptions) {
	$message.info(`开始考试`);
	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'yuketang_exam'
	});

	const redundanceWords = opts.redundanceWordsText.split('\n').filter(Boolean);
	const titleTransform = (titles: (HTMLElement | null)[]) =>
		titles
			.map((t) =>
				t
					? removeRedundantWords(
							StringUtils.of(extractYktTitleText(t)).nowrap(' ').nospace().toString().trim(),
							redundanceWords
					  )
					: ''
			)
			.join(',');

	// 这里跟章节测试的连线题不一样，章节测试是新版连线题
	/** 新建答题器 */
	const worker = new OCSWorker({
		root: selectors.exam.question,
		elements: {
			titles: selectors.exam.title,
			// 单选题/判断题/多选题选项统一由 selectors.exam.option 覆盖
			options: selectors.exam.option,
			textareas: (root) => {
				// 主观题为 UEditor 富文本编辑器（iframe 作为填充目标）；
				// 填空题为横线输入框（blank-item-dynamic / placeholder="输入答案"）；简答为原生 textarea
				const editors = $qsa(root, selectors.question.ueditor);
				if (editors.length) {
					return editors;
				}
				const blanks = $qsa(root, selectors.question.blank);
				return blanks.length ? blanks : $qsa(root, selectors.question.textarea);
			}
		},
		thread: opts.thread ?? 1,
		answerSeparators: opts.answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements, ctx) => {
				if (elements.titles) {
					return titleTransform(elements.titles);
				}
				return '';
			},
			answererWrappers: opts.answererWrappers,
			period: opts.period
		}),

		work: async (ctx) => {
			const { elements, searchInfos } = ctx;

			// 在非预览模式下会出现多个干扰项 type，这里提取正确的

			const type: QuestionTypes = (() => {
				const cl = ctx?.root?.querySelector(selectors.question.type)?.textContent?.trim() || '';
				return cl.includes('单选题')
					? 'single'
					: cl.includes('多选题')
					? 'multiple'
					: cl.includes('判断题')
					? 'judgement'
					: cl.includes('填空题')
					? 'completion'
					: undefined;
			})();

			// 通用单选多选题
			if (type && (type === 'multiple' || type === 'single')) {
				const resolver = createDefaultQuestionResolver(ctx, (o) => extractTextWithImages(o).text)[type];
				return await resolver(searchInfos, elements.options as HTMLElement[], async (type, answer, option) => {
					const label = option.querySelector('label');
					if (
						!label?.classList.contains(selectors.question.checkedClass) &&
						!option.querySelector(selectors.question.checkIcon)
					) {
						label?.click();
						await $.sleep(500);
					}
				});
			}
			// 判断题处理
			else if (type && type === 'judgement') {
				const answersGroup = searchInfos.map((info) => info.results.map((res) => res.answer));
				const optionTexts = ['对', '错'];
				const result = resolveJudgement(answersGroup, optionTexts);
				if (result.finish && result.option) {
					const index = optionTexts.indexOf(result.option);
					const label = ctx.elements.options[index].querySelector('label');
					label?.click();
					return { finish: true };
				}
				return { finish: false };
			} else if (type === 'completion') {
				const resolver = createDefaultQuestionResolver(ctx, (o) => extractTextWithImages(o).text).completion;
				return await resolver(searchInfos, elements.textareas as HTMLElement[], async (type, answer, option) => {
					if (option?.tagName === 'IFRAME') {
						// 主观题：UEditor 富文本编辑器
						fillYktUEditor(option as unknown as HTMLIFrameElement, answer);
						await $.sleep(300);
					} else {
						// 填空题为 input 文本框，简答为 textarea
						const input =
							option?.tagName === 'TEXTAREA' || option?.tagName === 'INPUT'
								? (option as unknown as HTMLInputElement | HTMLTextAreaElement)
								: (option?.querySelector('textarea,input') as HTMLInputElement | HTMLTextAreaElement | null);
						if (input) {
							input.value = answer;
							// Vue 受控组件必须派发 input 事件才能同步数据
							input.dispatchEvent(new Event('input', { bubbles: true }));
							await $.sleep(200);
						}
					}
				});
			}
			return { finish: false };
		},
		/** 元素准备完毕后回调（仅一次）：填充全部题目，面板立即显示全部题目 */
		async onResultsInit(_curr, _index, res) {
			await CommonProject.scripts.workResults.methods.fillAll(
				res.map((r, i) => simplifyWorkResult(r, titleTransform, i))
			);
		},

		/** 完成答题后 */
		async onResultsUpdate(current, index, res) {
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(current, titleTransform, index));
		}
	});

	worker
		.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug })
		.then(() => {
			$message.info({ content: '随堂练习完成，请自行检查后保存或提交。', duration: 0 });
			worker.emit('done');
		})
		.catch((err) => {
			console.error(err);
			$message.error('答题程序发生错误 : ' + err.message);
		});

	return worker;
}

/** 移动版专用：.notBullet 的背景图同时存在于 data-background 与内联样式，按元素去重提取。 */
function extractYktMobileQuizText(root: HTMLElement): { text: string; images: string[] } {
	return extractTextWithImages(root, {
		walk: (el, appendImage) => {
			if (!el.classList.contains('notBullet')) return;
			const urls = new Set<string>();
			const background = el.getAttribute('data-background')?.trim();
			if (background) urls.add(background);
			for (const match of el.style.backgroundImage.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
				urls.add(match[2]);
			}
			for (const url of urls) appendImage(url);
		}
	});
}

/**
 * 移动版样式测验自动答题
 */
function mobile_quiz(opts: CommonWorkOptions) {
	$message.info({ content: `开始答题，在答题完成前请勿操作！！！`, duration: 0 });

	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'yuketang_mobile_quiz'
	});

	if (state.mobile_quiz.starting) {
		return;
	}
	state.mobile_quiz.starting = true;

	// titleTransform 与上方考试功能算法一致
	const redundanceWords = opts.redundanceWordsText.split('\n').filter(Boolean);

	/**
	 *  公共题目选项过滤器
	 *  纯公式/图片题干 innerText 为空但仍是有效题目（公式会提取为 LaTeX 文本），不能过滤
	 */
	const commonTitleAndOptionsFilter = (t: HTMLElement | null) =>
		!!t &&
		(!!t.textContent?.trim() || t.tagName === 'IMG' || !!t.querySelector('img') || !!t.getAttribute('data-background'));

	const titleTransformWithImages = (titles: (HTMLElement | null)[]) => {
		const results = titles.filter(commonTitleAndOptionsFilter).map((t) => {
			// 与选项共用移动版提取规则，保留题干中的背景图片
			const extracted = extractYktMobileQuizText(t!);
			return {
				text: removeRedundantWords(
					StringUtils.of(extracted.text).nowrap(' ').nospace().toString().trim(),
					redundanceWords
				),
				images: extracted.images
			};
		});
		return { text: results.map((r) => r.text).join('\n'), images: results.flatMap((r) => r.images) };
	};
	const titleTransform = (titles: (HTMLElement | null)[]) => titleTransformWithImages(titles).text;

	const getQuestionType = (typeEl: HTMLElement) => {
		const t = typeEl.innerText || '';

		return t.includes('单选')
			? 'single'
			: t.includes('多选')
			? 'multiple'
			: t.includes('判断')
			? 'judgement'
			: t.includes('填空') || t.includes('问答') || t.includes('客观')
			? 'completion'
			: undefined;
	};

	const elements: PrecomputedElements<any>[] = [];

	$qsa('.problem_item').forEach((item) => {
		// 计算选项数量， bullet = 圆点 = 选项数量 ， 没有则代表为填空题
		const bullets = $qsa(item, '.problembullet');
		const not_bullets = $qsa(item, '.notBullet');

		const resolveTitle = (t: HTMLElement) => {
			const bg = t.getAttribute('data-background');
			if (t.innerText.trim() !== '') {
				return h('div', t.innerText.trim());
			} else if (bg?.toString() !== '') {
				return h('img', { src: t.getAttribute('data-background')?.toString() || '' });
			} else {
				return h('div', '');
			}
		};

		// 填空题
		if (bullets.length === 0) {
			elements.push({
				root: item,
				titles: $qsa(item, '.notBullet').map(resolveTitle),
				options: [],
				type: $qsa(item, '.ptype')
			});

			return;
		}

		// 选项 = notBullet 最后的几个项 （因为题目和选项无其他区分方式）
		const options = not_bullets.slice(-1 * bullets.length);
		// mobile_quiz 的题目只有图片元素，无任何文本
		const titles = not_bullets.slice(0, not_bullets.length - bullets.length);

		elements.push({
			root: item,
			titles: titles.map(resolveTitle),
			options: options,
			type: $qsa(item, '.ptype'),
			bullets,
			not_bullets
		});
	});

	// 这里跟章节测试的连线题不一样，章节测试是新版连线题
	/** 新建答题器 */
	const worker = new OCSWorker({
		elements: elements,
		thread: opts.thread ?? 1,
		answerSeparators: opts.answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements, ctx) => {
				// 补全搜题类型
				ctx.type = ctx.type || getQuestionType(elements.type[0]);
				return titleTransformWithImages(elements.titles);
			},
			optionsTransform: (elements, ctx) => {
				ctx.type = ctx.type || getQuestionType(elements.type[0]);
				if (ctx.type === 'completion') return '';
				const optResults = (ctx.elements.options ?? [])
					// 选项中为空文本，只能使用 data-background 定位图片链接, 所以不能使用 Boolean 通用过滤防止吧图片选项过滤掉
					.filter(commonTitleAndOptionsFilter)
					.map((o: any) => extractYktMobileQuizText(o));
				return {
					text: optResults.map((r) => r.text).join('\n'),
					images: optResults.flatMap((r) => r.images)
				};
			},
			answererWrappers: opts.answererWrappers,
			period: opts.period
		}),
		work: async (ctx) => {
			const { elements, searchInfos } = ctx;
			const type: QuestionTypes = ctx.type || getQuestionType(elements.type[0]);

			// 通用单选多选题
			if (type && (type === 'multiple' || type === 'single')) {
				const resolver = createDefaultQuestionResolver(ctx, (o) => extractYktMobileQuizText(o).text)[type];
				return await resolver(searchInfos, elements.options as HTMLElement[], async (type, answer, option, ctx) => {
					if (!option.classList.contains('chosen')) {
						const index = elements.not_bullets?.findIndex((o) => o === option);
						if (index === -1) return;
						elements.bullets.at(index - 1)?.click();
						// not bullet 点击无法正常选择，要点击对应的 bullet 按钮
						// option?.click();
						await $.sleep(500);
					}
				});
			}
			// 判断题处理
			else if (type && type === 'judgement') {
				const answersGroup = searchInfos.map((info) => info.results.map((res) => res.answer));
				const optionTexts = ['对', '错'];
				const result = resolveJudgement(answersGroup, optionTexts);
				if (result.finish && result.option) {
					const index = optionTexts.indexOf(result.option);
					ctx.elements.options = ctx.elements.options || [];
					ctx.elements.options[index]?.click();
					return { finish: true };
				}
				return { finish: false };
			} // 判断题处理
			else if (type && type === 'completion') {
				// 如果已完成则忽略
				if ($qs(ctx.root, '.completed.J_problem_blank')) {
					return { finish: true };
				}
				// 点击打开填空题作答界面
				$qs(ctx.root, '.subjective--btn.J_problem_blank')?.click();
				await $.sleep(1000);
				// 等待作答界面展开
				// 此 warp 属于全局元素，不需要指定 parent 查询
				await waitFor(() => $qs('div.blank__wrap')?.style.display !== 'none');
				const iframe = await waitFor(() => $qs<HTMLIFrameElement>('iframe.blank__iframe'), {
					timeout_seconds: 30,
					timeout_message: '无法找到填空区域！'
				}).catch((err) => {
					$message.error(String(err));
				});

				const doc = iframe?.contentWindow?.document.documentElement;
				if (!doc) {
					return { finish: false };
				}

				const textarea_list = await waitFor(() => $qsa<HTMLTextAreaElement>(doc, '.blanks-answer ul li textarea'));
				const answersGroup = searchInfos.map((info) => info.results.map((res) => res.answer));
				const result = resolveCompletion(answersGroup, textarea_list.length);
				if (result.finish && result.answers) {
					for (let index = 0; index < textarea_list.length; index++) {
						const textarea = textarea_list[index];
						const ans = result.answers![index] || '';
						textarea.value = ans;
						textarea.innerHTML = ans;
						textarea.dispatchEvent(new Event('input', { bubbles: true }));
						await $.sleep(200);
					}
					$qs(doc, '.subjective__footer .btn')?.click();
					// 等待列表界面加载出来
					// 此 quiz_cont 属于全局元素，不需要指定 parent 查询
					await waitFor(() => $qs('.quiz_cont')?.style.display !== 'none');
					return { finish: true };
				}
			}
			return { finish: false };
		},
		/** 元素准备完毕后回调（仅一次）：填充全部题目，面板立即显示全部题目 */
		async onResultsInit(_curr, _index, res) {
			await CommonProject.scripts.workResults.methods.fillAll(
				res.map((r, i) => simplifyWorkResult(r, titleTransform, i))
			);
		},

		/** 完成答题后 */
		async onResultsUpdate(current, index, res) {
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(current, titleTransform, index));
		}
	});

	worker
		.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug })
		.then(() => {
			$message.info({ content: '答题完成，请自行检查后保存或提交。', duration: 0 });
			worker.emit('done');
			state.mobile_quiz.starting = false;
		})
		.catch((err) => {
			console.error(err);
			$message.error('答题程序发生错误 : ' + err.message);
		});

	return worker;
}
