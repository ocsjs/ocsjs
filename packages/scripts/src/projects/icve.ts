import { $, OCSWorker, createDefaultQuestionResolver, splitAnswer, QuestionTypes } from '@ocsjs/core';
import { $gm, cors, $message, $qsa, $modal, $qs, Project, Script, $ui, h } from 'easy-us';
import {
	extractTextWithImages,
	commonWork,
	createCommonAnswerer,
	dynamicWorkTips,
	updateDynamicResult
} from '../utils/work';
import { playbackRate, restudy, volume } from '../utils/configs';
import { $msgwc, CommonWorkOptions, playMedia } from '../utils';
import { createSteps } from '../utils/ui';
import { CommonProject } from './common';

import { $console, BackgroundProject } from './background';
import { waitFor, waitForElement, waitForMedia } from '../utils/study';

const state = {
	study: {
		currentMedia: undefined as HTMLMediaElement | undefined,
		currentStudyLockId: 0,
		playbackRateWarningListenerId: 0,
		courseLengthListenerId: 0
	}
};

/**
 * 学习锁，用于判断是否可以学习，防止学习函数被多次调用
 */
class StudyLock {
	static auto_inc: number = 0;
	id: number;
	constructor() {
		StudyLock.auto_inc++;
		this.id = StudyLock.auto_inc;
		state.study.currentStudyLockId = this.id;
	}

	canStudy() {
		return this.id === state.study.currentStudyLockId;
	}

	static getLock() {
		return new StudyLock();
	}
}

export const IcveMoocProject = Project.create({
	name: '智慧职教',
	domains: [
		'icve.com.cn',
		'ai.icve.com.cn',
		'course.icve.com.cn',
		// 智慧职教套壳
		'courshare.cn',
		'webtrn.cn',
		'windf.cn'
	],
	scripts: {
		guide: new Script({
			name: '💡 使用提示',
			matches: [
				['个人首页', 'icve.com.cn/studycenter'],
				['学习页面', 'icve.com.cn/study/directory'],
				['MOOC学院-个人首页', 'user.icve.com.cn'],
				['MOOC学院-首页', 'mooc.icve.com.cn'],
				['AI课程首页', 'ai.icve.com.cn/app/my-excellent-home']
			],
			namespace: 'icve.guide',
			configs: {
				notes: {
					defaultValue: createSteps(['点击任意课程进入', '点击任意章节进入学习', '等待脚本自动运行']).outerHTML
				}
			},
			oncomplete() {
				BackgroundProject.scripts.render.methods.pin(this);
			}
		}),
		/** 智慧职教学习中心 */
		studyCenter: new Script({
			name: '🖥️ 智慧职教-学习中心',
			namespace: 'icve.study.center',
			matches: [
				['学习中心页面', '/study/directory/dir_course.html'],
				['课程列表', 'icve.com.cn/study/directory/directory_list.html']
			],
			configs: {
				playbackRate: playbackRate,
				volume,
				/** 章节列表 */
				currentCourseUrlList: {
					defaultValue: [] as string[]
				}
			},
			async oncomplete() {
				if (location.href.includes('icve.com.cn/study/directory/directory_list.html')) {
					await waitForElement('.h_cells a');
					this.cfg.currentCourseUrlList = $qsa<HTMLAnchorElement>('.h_cells a').map((a) => a.href);
					return;
				}

				if (this.cfg.currentCourseUrlList.length === 0) {
					try {
						const url =
							'https://www.icve.com.cn/study/directory/directory_list.html?courseId=' +
							new URL(location.href).searchParams.get('courseId');
						const res = await fetch(url).then((res) => res.text());
						const doc = new DOMParser().parseFromString(res, 'text/html');
						this.cfg.currentCourseUrlList = $qsa<HTMLAnchorElement>(doc, '.h_cells a').map((a) => a.href);
					} catch (e) {
						console.error(e);
						$message.error('课程列表获取失败，请刷新页面重试。');
						return;
					}
				}

				BackgroundProject.scripts.render.methods.pin(this);

				this.onConfigChange('playbackRate', (playbackRate) => {
					state.study.currentMedia && (state.study.currentMedia.playbackRate = parseFloat(playbackRate.toString()));
				});
				this.onConfigChange('volume', (v) => state.study.currentMedia && (state.study.currentMedia.volume = v));

				const study = async () => {
					const res = await Promise.race([waitForElement('video, audio'), waitForElement('.docBox')]);
					if (res) {
						const jobName = $qs('.tabsel.seled')?.getAttribute('title') || '-';
						$message.info('开始任务：' + jobName);
						$console.log(`任务 ${jobName} 开始。`);
						if ($qs('video, audio')) {
							const media = await waitForMedia();

							state.study.currentMedia = media;
							media.volume = this.cfg.volume;

							await new Promise<void>((resolve, reject) => {
								try {
									console.log(document.hasFocus());
									window.focus();
									// @ts-ignore
									$gm.unsafeWindow.jwplayer().onComplete(async () => {
										$console.log('视频/音频播放完成。');
										await $.sleep(3000);
										resolve();
									});

									const play = () => {
										$gm.unsafeWindow.jwplayer().play();
										$gm.unsafeWindow.jwplayer().play();
										media.playbackRate = parseFloat(this.cfg.playbackRate.toString());
									};

									media.addEventListener('pause', async () => {
										if (!media.ended) {
											await $.sleep(1000);
											playMedia(play);
										}
									});
									// 开始播放
									playMedia(play);
								} catch (err) {
									reject(err);
								}
							});
						}
						$message.success(`任务 ${jobName} 完成，三秒后下一章`);
						$console.log(`任务 ${jobName} 完成，三秒后下一章`);
					} else {
						$console.error(`不支持的任务页面，请跟作者进行反馈。三秒后下一章`);
					}

					await $.sleep(3000);

					next();
				};

				const next = () => {
					for (let index = 0; index < this.cfg.currentCourseUrlList.length; index++) {
						const url = this.cfg.currentCourseUrlList[index];
						const nextUrl = this.cfg.currentCourseUrlList[index + 1];
						if (new URL(url).hash === new URL(location.href).hash) {
							if (!nextUrl) {
								$modal.alert({ content: '全部任务已完成' });
								CommonProject.scripts.settings.methods.notificationBySetting('全部任务点已完成！', {
									duration: 0,
									extraTitle: '智慧职教学习脚本'
								});
								return;
							} else {
								window.location.href = this.cfg.currentCourseUrlList[index + 1];
							}
						}
					}
				};

				study();
			}
		}),
		/** MOOC 学院 */
		study: new Script({
			name: '🖥️ MOOC学院-课程学习',
			namespace: 'icve.study.main',
			matches: [['课程学习页面', '/learnspace/learn/learn/templateeight/index.action']],
			configs: {
				notes: {
					defaultValue: $ui.notes([
						'⚠️ 当前暂时不支持倍速播放',
						'⚠️ 如果显示检测到脚本或者违规，请调低倍速为1倍',
						'如果视频无法播放，可以手动点击其他任务跳过视频。',
						'手动进入作业页面才能使用自动答题。'
					]).outerHTML
				},
				volume,
				restudy,
				switchPeriod: {
					label: '下一章节切换间隔（秒）',
					defaultValue: 10,
					attrs: {
						type: 'number',
						min: 0,
						max: 999,
						step: 1
					}
				}
			},
			async oncomplete() {
				BackgroundProject.scripts.render.methods.pin(this);

				await $.sleep(3000);

				this.onConfigChange('volume', (v) => state.study.currentMedia && (state.study.currentMedia.volume = v));

				// 等待章节列表显示，在简介界面以及其他界面不运行，一直等待
				await waitForElement(() => {
					const mainContentWin = $qs<HTMLIFrameElement>('#mainContent')?.contentWindow as Window & { [x: string]: any };
					return $qs(mainContentWin.document, '.s_sectionlist');
				});

				const mainContentWin = $qs<HTMLIFrameElement>('#mainContent')?.contentWindow as Window & { [x: string]: any };

				if (!mainContentWin) {
					return $msgwc.error('无法找到学习界面，请刷新重试。');
				}

				// 弹窗强制用户点击，防止视频无法自动播放
				$modal.confirm({
					content: h('div', [
						'是否开始自动学习当前章节？',
						h('br'),
						'你也可以选择任意的章节进行点击，脚本会自动学习，并一直往下寻找章节。'
					]),
					cancelButtonText: '我想手动选择章节',
					confirmButtonText: '开始学习',
					maskCloseable: false,
					async onConfirm() {
						study(StudyLock.getLock());
						scrollToJob();
					}
				});

				// 补上右侧滚动条（平台无滚动条）
				const bar = $qs(mainContentWin.document, '.dumascroll_area');
				bar && (bar.style.overflow = 'auto');

				setInterval(async () => {
					// 定时显示进度条，防止消失
					fixProcessBar(mainContentWin.document);
				}, 3000);

				// 展开全部章节
				$qsa(mainContentWin.document, '.s_sectionlist,.s_sectionwrap').forEach((el) => (el.style.display = 'block'));

				for (const job of $qsa(mainContentWin.document, '.s_point[itemtype]')) {
					job.addEventListener('click', (e) => {
						const lock = StudyLock.getLock();
						// 如果是用户点击
						if (e.isTrusted) {
							if (job.getAttribute('itemtype') === 'exam') {
								return $message.info({
									duration: 60,
									content: '检测到您手动选择了作业/考试章节，将不会自动跳转，请完成后手动选择其他章节，脚本会自动学习。'
								});
							} else {
								$message.info('检测到章节切换，即将自动学习...');
							}
						}

						setTimeout(() => {
							study(lock);
						}, 3000);
					});
				}

				const scrollToJob = () =>
					$qs(mainContentWin.document, '.s_pointerct')?.scrollIntoView({ behavior: 'smooth', block: 'center' });

				/** 学习 */
				const study = async (studyLock: StudyLock) => {
					const iframe = $qs<HTMLIFrameElement>(mainContentWin.document, 'iframe');
					const win = iframe?.contentWindow;
					if (win) {
						const doc = win.document;
						if (iframe.src.includes('content_video.action') || iframe.src.includes('content_audio.action')) {
							// 视频
							$console.log('视频/音频播放中...');
							try {
								const media = await waitForMedia({ root: doc });

								state.study.currentMedia = media;
								media.volume = this.cfg.volume;
								media.currentTime = 0;

								await new Promise<void>((resolve, reject) => {
									try {
										// @ts-ignore
										win.jwplayer().onComplete(async () => {
											$console.log('视频/音频播放完成。');
											await $.sleep(3000);
											resolve();
										});

										media.addEventListener('pause', async () => {
											if (!media.ended) {
												await Promise.race([
													// 测验弹窗
													waitForPopupQuestion(doc),
													// 30分钟是否继续学习弹窗
													handleContinueDialog()
												]);
												await $.sleep(1000);
												playMedia(() => media.play());
											}
										});
										// 开始播放
										playMedia(() => media.play());
									} catch (err) {
										reject(err);
									}
								});
							} catch (err) {
								$msgwc.error(String(err));
								$msgwc.error({ content: '视频播放失败请刷新界面重试！', duration: 0 });
							}
						} else if (iframe.src.includes('content_doc.action')) {
							// 文档只需点击就算完成，等待5秒下一个
							await $.sleep(5000);
						}
					} else {
						// 如果为 null 证明跨域
					}
					$msgwc.info(this.cfg.switchPeriod + ' 秒后切换下一章节。');
					await $.sleep(this.cfg.switchPeriod * 1000);

					if (studyLock.canStudy()) {
						let nextEl;
						// 是否处于当前章节之后
						let isBellowCurrentJob = false;
						const jobs = $qsa(mainContentWin.document, '.s_point[itemtype]');
						for (let index = 0; index < jobs.length; index++) {
							const job = jobs[index];
							if (job.classList.contains('s_pointerct')) {
								isBellowCurrentJob = true;
							} else if (isBellowCurrentJob) {
								if (job.querySelector('.done_icon_show') === null || this.cfg.restudy) {
									$console.log('下一章：', job.title || $qs(job, '.s_pointti')?.title || '未知');
									nextEl = job;
									break;
								}
							}
						}

						if (nextEl) {
							nextEl.click();
							scrollToJob();
						} else {
							$modal.alert({ content: '全部任务已完成' });
							CommonProject.scripts.settings.methods.notificationBySetting('全部任务点已完成！', {
								duration: 0,
								extraTitle: '智慧职教学习脚本'
							});
						}
					}
				};
			}
		}),

		work: new Script({
			name: '✍️ 作业考试脚本',
			matches: [['作业考试页面', '/exam/examflow_index.action']],
			namespace: 'icve.work',
			configs: {
				notes: {
					defaultValue: $ui.notes([
						'自动答题前请在 “通用-全局设置” 中设置题库配置。',
						'可以搭配 “通用-在线搜题” 一起使用。',
						'请手动进入作业考试页面才能使用自动答题。'
					]).outerHTML
				}
			},
			async oncomplete() {
				$message.warn({ content: '自动答题时请勿切换题目，否则可能导致重复搜题或者脚本卡住。', duration: 0 });

				// 回到第一题
				const resetToBegin = () => {
					$qsa(`.sheet_nums [id*="sheetSeq"]`)[0]?.click();
				};

				commonWork({
					mount_script: this,
					workerProvider: work,
					beforeRunning: async () => {
						resetToBegin();
						await $.sleep(1000);
					},
					onRestart: () => resetToBegin()
				});
			}
		}),
		workDispatcher: new Script({
			name: '作业调度脚本',
			matches: [
				['作业进入页面', '/platformwebapi/student/exam/'],
				['确认作业页面', '/student/exam/studentExam_studentInfo.action']
			],
			hideInPanel: true,
			oncomplete() {
				if (/\/platformwebapi\/student\/exam/.test(window.location.href)) {
					cors.on('icve-work-start', () => {
						setTimeout(() => {
							$gm.unsafeWindow.openExamInfo();
						}, 3000);
					});
				}
				// 考试/作业 信息确认界面
				if (/\/student\/exam\/studentExam_studentInfo.action/.test(window.location.href)) {
					setTimeout(() => {
						// 确认答题后，OCS会自动执行 ICVE.scripts.work 的 oncomplete 然后开始答题
						$gm.unsafeWindow.enterExamPage();
					}, 3000);
				}
			}
		}),
		'ai-study': new Script({
			name: '🖥️ AI课程',
			namespace: 'icve.ai.study',
			matches: [
				['课程页面', 'ai.icve.com.cn/app/coursedetails-excellent'],
				['课程页面', 'ai.icve.com.cn/app/my-excellent-home'],
				['学习页面', 'ai.icve.com.cn/excellent-study'],
				['学习页面2', 'ai.icve.com.cn/moocCourse/excellent-study']
			],
			configs: {
				notes: {
					defaultValue: $ui.notes([
						[
							'如果脚本卡死或者您不想学习，',
							'可以点击其他任意章节继续进行学习。',
							'PPT请勿加快点击，否则可能无法记录学习进度。'
						]
					]).outerHTML
				},
				volume: volume,
				playbackRate: {
					label: '视频倍速',
					tag: 'select',
					options: [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 6, 8, 16].map((rate) => [
						rate.toString(),
						rate + ' x'
					]),
					defaultValue: '1'
				},
				videoQuestionMode: {
					label: '视频弹窗题目处理方式',
					tag: 'select',
					options: [
						['random', '随机答题'],
						['manual', '等待人工操作'],
						['auto', '自动答题（使用题库）']
					],
					defaultValue: 'random'
				},
				restudy
			},
			// historychange 不知道为什么会触发很多次在 kcnr 课程页面，这里直接 reload，让脚本加载 oncomplete 函数
			onhistorychanged(type) {
				if (type !== 'replaced') {
					return;
				}
				if (location.href.includes('kcnr')) {
					location.reload();
				}
			},
			async oncomplete(type) {
				if (document.location.href.includes('ai.icve.com.cn/app/my-excellent-home')) {
					return $message.info('点击任意课程开始自动学习');
				}

				// 置顶页面
				BackgroundProject.scripts.render.methods.pin(this);

				this.onConfigChange('volume', (val) => {
					if (state.study.currentMedia) {
						state.study.currentMedia.volume = parseFloat(val.toString());
					}
				});

				this.onConfigChange('playbackRate', (val) => {
					if (state.study.currentMedia) {
						state.study.currentMedia.playbackRate = parseFloat(val.toString());
					}
				});

				// 等待加载
				const waitForLoad = () => waitForElement('.contentBox');

				// 删除是否继续学习的弹窗
				const closeStudyContinueDialog = () => {
					return new Promise<void>((resolve) => {
						let stop = false;
						const check = () => {
							if ($qs('.el-message-box__wrapper')) {
								$qs('.el-message-box__wrapper')?.remove();
								$qs('.v-modal')?.remove();
								resolve();
							} else {
								!stop && setTimeout(check, 100);
							}
						};
						check();

						// 超时
						setTimeout(() => {
							stop = true;
							resolve();
						}, 3 * 1000);
					});
				};
				await waitForLoad();
				await closeStudyContinueDialog();
				await waitForLoad();

				let study_id = '';

				const applyAutoStudy = () => {
					study((study_id = Math.random().toString(36).substr(2, 9)));
				};

				// 点击后自动学习
				$qsa('.node').forEach((el) => {
					el.addEventListener('click', applyAutoStudy);
				});

				const study = async (id: string) => {
					await $.sleep(1000);
					await waitForLoad();
					if (id !== study_id) return;

					await (async () => {
						const active = $qs('.panelList .node.active');
						if (active?.querySelector('i.wc') && !this.cfg.restudy) {
							return $msgwc.info('当前任务已完成，即将跳过');
						}

						$msgwc.info('即将开始学习：' + (($qs('.contentBox') as any)?.__vue__.nrdata.name || '未知任务点'));

						const vue = ($qs('.FilePreview') as any)?.__vue__;
						const img = $qs('.ql-editor');
						const isWork = ['作业', '考试'].includes($qs('.contentBox h4')?.innerText || '');
						if (isWork) {
							// 做作业
							return $msgwc.warn('检测到当前为作业任务，请完成课程后手动进入自动答题。');
						} else if (img) {
							// 做作业
							return $msgwc.warn('检测到当前为图片任务，即将跳过');
						} else {
							if (!vue) {
								return $msgwc.error({ content: '获取课程数据失败，或者未知任务点，即将跳过' });
							}

							const watchOffice = async () => {
								const total = vue.photoList.length;
								for (let index = 0; index < total + 1; index++) {
									if (id !== study_id) return;
									vue.next();
									await $.sleep(3000);
								}
							};

							$message.info('开始学习');
							if (['video', 'audio'].includes(vue.curType)) {
								await closeStudyContinueDialog();
								await watchMedia();
							} else if (['office', 'ppt'].includes(vue.curType)) {
								await watchOffice();
								if (id !== study_id) return;
								await $.sleep(1000);
							} else {
								$msgwc.warn('未知的任务点，即将跳过');
							}
						}
					})();
					if (id !== study_id) return;

					const msg = $msgwc.info({ content: '正在寻找下一个任务，作业/考试请完成视频后手动进入。', duration: 0 });
					const next = await getNext();
					if (!next) {
						const content = '任务点已全部完成！作业/考试请手动进入后会自动运行。';
						$msgwc.success({ content, duration: 0 });
						CommonProject.scripts.settings.methods.notificationBySetting(content, {
							duration: 0,
							extraTitle: '智慧职教'
						});
						return;
					}
					msg?.remove();
					await $.sleep(3000);
					if (id !== study_id) return;
					next.click();
				};

				const getNext = async (): Promise<HTMLElement | undefined> => {
					const list = $qsa('.panelList .node');
					const current_index = list.findIndex((e) => e.classList.contains('active'));
					const next = list.find((el, index) => {
						return (
							index > current_index &&
							['考试', '作业'].includes(el.querySelector('.label')?.textContent?.trim() || '') === false &&
							(this.cfg.restudy || el.querySelector('i.wc') === null)
						);
					});

					if (!next) {
						const not_scrolled_item = $qsa('.one-title').filter((el) => !el.querySelector('.zhankai'));
						const item = not_scrolled_item.at(0);
						if (!item) {
							// 无任务点
							return;
						}
						// 寻找未打开的章节
						try {
							item.querySelector<HTMLElement>('.jiantou')?.click();
							item.focus();
							item.scrollIntoView({ behavior: 'smooth', block: 'center' });
							// 等待加载
							const parent = await waitFor(() => {
								const parent = item.parentElement?.parentElement;
								const content = parent?.querySelector<HTMLElement>('.panel-content');
								if (content?.style.display !== 'none' && (content?.querySelectorAll('.node').length || 0) > 0) {
									return parent;
								}
							});
							if (!parent) return;

							// 点击后自动学习
							$qsa(parent, '.node').forEach((el) => {
								el.addEventListener('click', applyAutoStudy);
							});

							await $.sleep(1000);
						} catch (e) {
							$console.error('打开章节失败', e);
						}

						// 继续寻找
						return await getNext();
					}

					return next;
				};

				study(study_id);
			}
		}),
		'ai-work': new Script({
			name: '✍️ AI作业',
			namespace: 'icve.ai.work',
			matches: [['作业页面', 'ai.icve.com.cn/preview-exam']],
			configs: {
				notes: {
					defaultValue: $ui.notes([
						'自动答题前请在 “通用-全局设置” 中设置题库配置。',
						'可以搭配 “通用-在线搜题” 一起使用。',
						'请手动进入作业考试页面才能使用自动答题。',
						'自动答题时请勿切换题目，否则可能导致重复搜题或者脚本卡主！'
					]).outerHTML
				}
			},
			oncomplete() {
				$message.warn({ content: '自动答题时请勿切换题目，否则可能导致重复搜题或者脚本卡主。', duration: 0 });

				// 答题卡按题型分组，排在最前面的题号可能不是 1。
				const resetToBegin = () => {
					const numbers = $qsa<HTMLElement>(`.list-box span`);
					const first = numbers.find((el) => el.textContent?.trim() === '1');
					(first ?? numbers[0])?.click();
				};

				commonWork({
					mount_script: this,
					workerProvider: aiWork,
					beforeRunning: async () => {
						resetToBegin();
						await $.sleep(1000);
					},
					onRestart: () => resetToBegin()
				});
			}
		})
	}
});

function getAiStudyVideoQuestionModal() {
	return $qsa<HTMLElement>('.ivu-modal').find((modal) => {
		const wrapper = modal.closest<HTMLElement>('.ivu-modal-wrap') || modal;
		const visible =
			modal.isConnected &&
			getComputedStyle(wrapper).display !== 'none' &&
			getComputedStyle(wrapper).visibility !== 'hidden';
		return visible && modal.querySelector('.questions-content .content-item, .jx-da') !== null;
	});
}

function getAiStudyVideoQuestionButton(modal: HTMLElement, text: string) {
	return $qsa<HTMLButtonElement>(modal, '.ivu-modal-footer button').find(
		(button) => button.textContent?.trim() === text
	);
}

function answerAiStudyVideoQuestionRandomly(modal: HTMLElement) {
	const questions = $qsa<HTMLElement>(modal, '.questions-content .content-item');
	for (const question of questions) {
		const options = $qsa<HTMLLabelElement>(question, 'label.ivu-checkbox-group-item, label.ivu-radio-group-item');
		const inputs = options.map((option) => option.querySelector<HTMLInputElement>('input'));
		if (options.length === 0 || inputs.some((input) => !input || input.disabled)) {
			throw new Error('无法识别 AI 课程视频弹窗题型，请手动作答。');
		}

		if (inputs.every((input) => input?.type === 'checkbox')) {
			const shuffled = [...options];
			for (let index = shuffled.length - 1; index > 0; index--) {
				const randomIndex = Math.floor(Math.random() * (index + 1));
				[shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
			}
			const selected = new Set(shuffled.slice(0, Math.floor(Math.random() * options.length) + 1));
			for (const option of options) {
				const input = option.querySelector<HTMLInputElement>('input');
				if (input && input.checked !== selected.has(option)) {
					option.click();
				}
			}
		} else if (inputs.every((input) => input?.type === 'radio')) {
			const option = options[Math.floor(Math.random() * options.length)];
			if (!option.querySelector<HTMLInputElement>('input')?.checked) {
				option.click();
			}
		} else {
			throw new Error('不支持混合类型的 AI 课程视频弹窗题目，请手动作答。');
		}
	}
}

function getAiStudyVideoQuestionType(options: HTMLElement[]): QuestionTypes {
	const radioCount = options.filter((option) => option.querySelector('input[type="radio"]')).length;
	if (radioCount > 0) {
		return radioCount === 2 ? 'judgement' : 'single';
	}
	return options.some((option) => option.querySelector('input[type="checkbox"]')) ? 'multiple' : undefined;
}

async function answerAiStudyVideoQuestionAutomatically(modal: HTMLElement) {
	const questions = $qsa<HTMLElement>(modal, '.questions-content .content-item');
	const { answererWrappers, answerSeparators, period } = CommonProject.scripts.settings.methods.getWorkOptions();
	if (answererWrappers.length === 0) {
		throw new Error('视频弹窗自动答题需要先在“通用-全局设置”中配置题库。');
	}

	CommonProject.scripts.workResults.methods.init({ dynamic: true });
	const titleTransform = (titles: (HTMLElement | null)[]): { text: string; images: string[] } => {
		const images: string[] = [];
		const text = titles
			.filter((title) => title?.innerText || title?.querySelector('img'))
			.map((title) => {
				if (!title) return '';
				const extracted = extractTextWithImages(title);
				images.push(...extracted.images);
				return extracted.text.replace(/\s+/g, ' ').trim();
			})
			.join(',');
		return { text, images };
	};
	const titleText = (titles: (HTMLElement | null)[]) => titleTransform(titles).text;

	// 自动答题可能由用户从其他处理方式切换而来，先清理已选答案再应用题库结果。
	for (const option of $qsa<HTMLLabelElement>(modal, 'label.ivu-checkbox-group-item, label.ivu-radio-group-item')) {
		if (option.querySelector<HTMLInputElement>('input')?.checked) {
			option.click();
		}
	}

	const worker = new OCSWorker({
		root: questions,
		elements: {
			titles: '[class*="title-content"]',
			options: 'label.ivu-checkbox-group-item, label.ivu-radio-group-item'
		},
		thread: 1,
		answerSeparators: answerSeparators.split(',').map((separator) => separator.trim()),
		answerer: createCommonAnswerer({
			titleTransform: (elements: any) => titleTransform(elements.titles),
			optionsTransform: (elements: any, ctx: any) => {
				ctx.type = getAiStudyVideoQuestionType(ctx.elements.options);
				const optionResults = ctx.elements.options.map((option: HTMLElement) => extractTextWithImages(option));
				return {
					text: optionResults.map((result: { text: string }) => result.text).join('\n'),
					cacheOptions: optionResults.map((result: { text: string }) => result.text),
					images: optionResults.flatMap((result: { images: string[] }) => result.images)
				};
			},
			answererWrappers,
			period
		}),
		work: {
			optionText: (option: HTMLElement) => extractTextWithImages(option).text,
			type: (ctx) => getAiStudyVideoQuestionType(ctx.elements.options),
			async handler(type, answer, option) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					if (!option.querySelector<HTMLInputElement>('input')?.checked) {
						option.click();
					}
				}
			}
		},
		onQuestionDetected(currentResult) {
			updateDynamicResult(currentResult, titleText);
		},
		onResultsUpdate(currentResult) {
			updateDynamicResult(currentResult, titleText);
		}
	});

	const results = await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
	CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'icve';
	if (
		results.length !== questions.length ||
		results.some((result) => result.error || !result.resolved || result.result?.finish !== true)
	) {
		throw new Error('部分视频弹窗题目未能自动作答，请人工检查后继续。');
	}
}

/**
 * 按用户配置完成 AI 课程的视频弹窗题目。
 * @returns 是否检测到并处理了题目弹窗
 */
async function handleAiStudyVideoQuestion() {
	let modal = getAiStudyVideoQuestionModal();
	if (!modal) {
		return false;
	}

	const mode = IcveMoocProject.scripts['ai-study'].cfg.videoQuestionMode;
	if (mode === 'manual') {
		const message = $msgwc.info({
			content: '检测到视频弹窗题目，请手动作答并点击继续学习。',
			duration: 0
		});
		await waitFor(() => getAiStudyVideoQuestionModal() === undefined);
		message?.remove();
		$console.log('AI 课程视频弹窗题目已人工完成，继续播放。');
		return true;
	}

	if (modal.querySelector('[issubmit="true"], .jx-da') === null) {
		$msgwc.info(
			mode === 'auto' ? '检测到视频弹窗题目，正在使用题库自动答题...' : '检测到视频弹窗题目，正在随机答题中...'
		);
		if (mode === 'auto') {
			await answerAiStudyVideoQuestionAutomatically(modal);
		} else {
			answerAiStudyVideoQuestionRandomly(modal);
		}

		const submit = getAiStudyVideoQuestionButton(modal, '提交');
		if (!submit) {
			throw new Error('未找到 AI 课程视频弹窗的提交按钮。');
		}
		submit.click();
		modal = await waitFor(
			() => {
				const current = getAiStudyVideoQuestionModal();
				return current && current.querySelector('[issubmit="true"], .jx-da') !== null ? current : undefined;
			},
			{ timeout_seconds: 5, timeout_message: '等待 AI 课程视频题目提交结果超时。' }
		);
	}

	if (!modal) {
		throw new Error('未找到 AI 课程视频弹窗的答题结果。');
	}
	const continueButton = getAiStudyVideoQuestionButton(modal, '继续学习');
	if (!continueButton) {
		throw new Error('未找到 AI 课程视频弹窗的继续学习按钮。');
	}
	continueButton.click();
	await waitFor(() => getAiStudyVideoQuestionModal() === undefined, {
		timeout_seconds: 5,
		timeout_message: '等待 AI 课程视频题目弹窗关闭超时。'
	});
	$console.log(`AI 课程视频弹窗题目已${mode === 'auto' ? '自动' : '随机'}作答，继续播放。`);
	return true;
}

async function watchMedia() {
	const media = await waitForMedia();
	media.volume = parseFloat(IcveMoocProject.scripts['ai-study'].cfg.volume.toString());
	media.playbackRate = parseFloat(IcveMoocProject.scripts['ai-study'].cfg.playbackRate.toString());
	state.study.currentMedia = media;
	const success = await playMedia(() => media.play());
	if (!success) {
		return;
	}

	return new Promise<void>((resolve) => {
		let isHandlingQuestion = false;
		media.addEventListener('ended', () => {
			resolve();
		});

		media.addEventListener('pause', () => {
			setTimeout(async () => {
				if (media.ended) {
					resolve();
					return;
				}
				if (!media.paused || isHandlingQuestion) {
					return;
				}

				isHandlingQuestion = true;
				try {
					await handleAiStudyVideoQuestion();
				} catch (err) {
					$console.error('AI 课程视频弹窗题目处理失败。', err);
					$msgwc.error('视频弹窗题目处理失败，请手动完成后继续学习。');
				} finally {
					isHandlingQuestion = false;
				}

				if (media.ended) {
					resolve();
				} else if (media.paused && !getAiStudyVideoQuestionModal()) {
					media.play();
					media.volume = parseFloat(IcveMoocProject.scripts['ai-study'].cfg.volume.toString());
					media.playbackRate = parseFloat(IcveMoocProject.scripts['ai-study'].cfg.playbackRate.toString());
				}
			}, 1000);
		});
	});
}

function work({ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions) {
	$message.info('开始作业');
	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({ dynamic: true });

	console.log({ answererWrappers, period, thread });

	const titleTransformWithImages = (titles: (HTMLElement | null)[]) => {
		const images: string[] = [];
		const text = titles
			.filter((t) => t?.innerText || t?.querySelector('img'))
			.map((t) => {
				if (t) {
					const title = t.cloneNode(true) as HTMLElement;
					// 题目序号
					title.querySelector('[name*="questionIndex"]')?.remove();
					// 题目分数
					title.querySelector('.q_score')?.remove();
					const extracted = extractTextWithImages(title);
					images.push(...extracted.images);
					// 标题移除掉 questionIndex 后还有一个 、符号，也需要删掉
					return extracted.text.trim().replace(/^、/, '') || '';
				}
				return '';
			})
			.join(',');
		return { text, images };
	};
	/** 仅供 simplifyWorkResult 等只需文本的调用方使用 */
	const titleTransform = (titles: (HTMLElement | null)[]) => titleTransformWithImages(titles).text;

	function getType(options: HTMLElement[]) {
		const radio_len = options
			.map((o) => o.querySelector('[type="radio"]'))
			.reduce((a, b) => {
				return a + (b ? 1 : 0);
			}, 0);

		return radio_len > 0
			? radio_len === 2
				? 'judgement'
				: 'single'
			: options.some((o) => o.querySelector('[type="checkbox"]'))
			? 'multiple'
			: options.some((o) => o.querySelector('textarea'))
			? 'completion'
			: options.some((o) => o.querySelector('.fillblank_input input'))
			? 'fill-blank'
			: undefined;
	}

	const worker = new OCSWorker({
		root: '.q_content',
		elements: {
			titles:
				'.q-title-text, ' +
				// 单行填空题
				'[name="fillblankTitle"]',
			options:
				'.questionOptions .q_option, .questionOptions.divTextarea, ' +
				// 单行填空题
				'.answerOption'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements: any, _ctx: any) => titleTransformWithImages(elements.titles),
			optionsTransform: (elements: any, ctx: any) => {
				const type = getType(ctx.elements.options) || 'unknown';
				ctx.type = type;
				if (type === 'completion') return '';
				const optResults = (ctx.elements.options ?? [])
					.filter(Boolean)
					.map((o: HTMLElement) => {
						const el = o.cloneNode(true) as HTMLElement;
						// 移除选项的符号
						el.querySelector('[name="optionIndexName"]')?.remove();
						return el;
					})
					.map((o: any) => extractTextWithImages(o));
				return {
					text: optResults.map((r: { text: string }) => r.text).join('\n'),
					cacheOptions: optResults.map((r: { text: string }) => r.text),
					images: optResults.flatMap((r: { images: string[] }) => r.images)
				};
			},
			answererWrappers,
			period
		}),
		async work(ctx) {
			const options = ctx.elements.options;

			const type = getType(options);
			if (!type) {
				throw new Error('无法获取题目类型！');
			}

			if (type === 'fill-blank') {
				const inputs = options
					.map((o) => Array.from(o.querySelectorAll<HTMLInputElement>('.fillblank_input input')))
					.flat();

				for (const searchInfo of ctx.searchInfos) {
					for (const result of searchInfo.results) {
						const answers = splitAnswer(result.answer);
						if (answers.length === inputs.length) {
							for (let index = 0; index < inputs.length; index++) {
								inputs[index].value = answers[index];
							}
							return { finish: true };
						}
					}
				}
			} else {
				/** 选项文本提供器：替代 innerText，使图片 URL 进入匹配文本 */
				const resolver = createDefaultQuestionResolver(ctx, (o: HTMLElement) => extractTextWithImages(o).text)[type];
				const res = await resolver(ctx.searchInfos, ctx.elements.options, (type, answer, option) => {
					if (type === 'judgement' || type === 'single' || type === 'multiple') {
						// 这里只用判断多选题是否选中，如果选中就不用再点击了，单选题是 radio，所以不用判断。
						if (option.querySelector('.checkbox_on') === null) {
							$qs(option, 'div')?.click();
						}
					} else if (type === 'completion' && answer.trim()) {
						const text = option.querySelector('textarea');
						const textIframe = option.querySelector<HTMLIFrameElement>('iframe[id*="ueditor"]');
						if (text) {
							text.value = answer;
						}
						if (textIframe) {
							const view = textIframe.contentWindow
								? $qs(textIframe.contentWindow.document, 'body.view > p')
								: undefined;
							if (view) {
								view.innerText = answer;
							}
						}
					}
				});

				return res;
			}

			return { finish: false };
		},
		onElementSearched(elements, root) {
			console.log('elements', elements);
		},

		/**
		 * 因为校内课的考试和作业都是一题一题做的，不像其他自动答题一样可以获取全部试卷内容。
		 * 所以只能根据自定义的状态进行搜索结果的显示。
		 */
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(currentResult) {
			updateDynamicResult(currentResult, titleTransform);
		},
		onResultsUpdate(currentResult) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(currentResult, titleTransform);
		}
	});

	const getNextBtn = () => $qs('.paging_next');
	let next = getNextBtn();

	(async () => {
		while (next && worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			await $.sleep(1000);
			next = getNextBtn();
			if (next?.style.display === 'none') {
				break;
			} else {
				next?.click();
				await $.sleep(1000);
			}
		}

		$message.success({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
		worker.emit('done');
		// 搜索完成后才会同步答案与题目的显示，防止题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'icve';
	})();

	dynamicWorkTips(worker);
	return worker;
}

function aiWork({ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions) {
	$message.info('开始作业');
	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({ dynamic: true });

	console.log({ answererWrappers, period, thread });

	const titleTransform = (titles: (HTMLElement | null)[]): { text: string; images: string[] } => {
		const images: string[] = [];
		const text = titles
			.filter((t) => t?.innerText || t?.querySelector('img'))
			.map((t) => {
				if (t) {
					// 结构化遍历提取文本与图片 URL（不改造 DOM、不读 innerText/textContent）
					const extracted = extractTextWithImages(t);
					images.push(...extracted.images);
					return extracted.text.replace(/\s+/g, ' ').trim() || '';
				}
				return '';
			})
			.join(',');
		return { text, images };
	};
	/** 仅供 simplifyWorkResult 等只需文本的调用方使用 */
	const titleText = (titles: (HTMLElement | null)[]) => titleTransform(titles).text;

	function getType(options: HTMLElement[]) {
		const radio_len = options
			.map((o) => o.querySelector('[type="radio"]'))
			.reduce((a, b) => {
				return a + (b ? 1 : 0);
			}, 0);

		return radio_len > 0
			? radio_len === 2
				? 'judgement'
				: 'single'
			: options.some((o) => o.querySelector('[type="checkbox"]'))
			? 'multiple'
			: options.some((o) => o.querySelector('textarea')) || options.some((o) => o.classList.contains('ivu-input'))
			? 'completion'
			: options.some((o) => o.querySelector('.fillblank_input input'))
			? 'fill-blank'
			: undefined;
	}

	const worker = new OCSWorker({
		root: '.content-item',
		elements: {
			titles: '.questions-content [class*=title-content]',
			options: 'label[class*=group-item],.ivu-input-wrapper input'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements: any, _ctx: any) => titleTransform(elements.titles),
			optionsTransform: (elements: any, ctx: any) => {
				ctx.type = getType(ctx.elements.options) || 'unknown';
				const optResults = ctx.elements.options.map((o: any) => extractTextWithImages(o));
				return {
					text: optResults.map((r: { text: string }) => r.text).join('\n'),
					cacheOptions: optResults.map((r: { text: string }) => r.text),
					images: optResults.flatMap((r: { images: string[] }) => r.images)
				};
			},
			answererWrappers,
			period
		}),

		work: {
			/** 选项文本提供器：替代 innerText，使图片 URL 进入匹配文本 */
			optionText: (o: HTMLElement) => extractTextWithImages(o).text,
			type: (ctx) => {
				return getType(ctx.elements.options) as QuestionTypes;
			},
			async handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					// 这里只用判断多选题是否选中，如果选中就不用再点击了，单选题是 radio，所以不用判断。
					if (option.querySelector('.ivu-radio-checked') === null) {
						option?.click();
					}
				} else if (type === 'completion' && answer.trim()) {
					if (option.tagName === 'INPUT') {
						option.focus();
						await $.sleep(100);
						// @ts-ignore
						option.value = answer.trim();
						await $.sleep(100);
						option.dispatchEvent(new Event('input', { bubbles: true }));
						await $.sleep(100);
						option.blur();
						await $.sleep(100);
					}
				}
			}
		},
		onElementSearched(elements, root) {
			console.log('elements', elements);
		},

		/**
		 * 因为校内课的考试和作业都是一题一题做的，不像其他自动答题一样可以获取全部试卷内容。
		 * 所以只能根据自定义的状态进行搜索结果的显示。
		 */
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(currentResult) {
			updateDynamicResult(currentResult, titleText);
		},
		onResultsUpdate(currentResult) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(currentResult, titleText);
		}
	});

	const getNextBtn = () => $qs('div.center_btn > button:nth-child(2)');
	let next = getNextBtn();

	(async () => {
		while (next && worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			await $.sleep(1000);
			next = getNextBtn();
			if (next?.getAttribute('disabled')) {
				break;
			} else {
				next?.click();
				await $.sleep(1000);
			}
		}

		$message.success({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
		worker.emit('done');
		// 搜索完成后才会同步答案与题目的显示，防止题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'icve';
	})();

	dynamicWorkTips(worker);
	return worker;
}

/**
 * 等待弹出的答题框，并点击确定
 */
function waitForPopupQuestion(dom: Document) {
	return new Promise<void>((resolve) => {
		const interval = setInterval(() => {
			const el = $qs(dom, '.popup-test');
			if (el) {
				clearInterval(interval);
				const right_answer = $qs<HTMLInputElement>(el, '#right_answer')?.value || 'A';
				for (const answer of right_answer.split('')) {
					const item = $qs(el, `li.test-item-cell[curval="${answer}"]`);
					item?.click();
				}

				$qs(el, '[name="save_btn"]')?.click();
				setTimeout(() => {
					$qs(el, '[name="continue_btn"]')?.click();
					resolve();
				}, 3000);
			}
		}, 1000);

		setTimeout(() => {
			clearInterval(interval);
			resolve();
			console.log('未找到弹窗，继续执行');
		}, 60 * 1000);
	});
}

function handleContinueDialog() {
	return new Promise<void>((resolve, reject) => {
		const interval = setInterval(() => {
			const el = $qs('.layui-layer-btn0');
			if (el) {
				el.click();
				setTimeout(() => {
					clearInterval(interval);
					resolve();
				}, 1000);
			}
		}, 3000);

		setTimeout(() => {
			clearInterval(interval);
			resolve();
			console.log('未找到弹窗，继续执行');
		}, 60 * 1000);
	});
}

function fixProcessBar(dom: Document) {
	const iframe = $qs<HTMLIFrameElement>(dom, 'iframe');
	const win = iframe?.contentWindow;
	const player = win?.document ? $qs(win.document, '#screen_player') : undefined;
	if (player) player.style.display = 'block';
}
