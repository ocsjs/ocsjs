import { $, OCSWorker, createDefaultQuestionResolver, splitAnswer, QuestionTypes } from '@ocsjs/core';
import { $gm, cors, $message, $$el, $modal, $el, Project, Script, $ui, h } from 'easy-us';
import {
	extractTextWithImages,
	commonWork,
	createCommonAnswerer,
	dynamicWorkTips,
	simplifyWorkResult,
	updateDynamicResult
} from '../utils/work';
import { playbackRate, restudy, volume } from '../utils/configs';
import { CommonWorkOptions, playMedia } from '../utils';
import { createSteps } from '../utils/ui';
import { CommonProject } from './common';

import { $console, BackgroundProject } from './background';
import { waitForElement, waitForMedia } from '../utils/study';

const state = {
	study: {
		currentMedia: undefined as HTMLMediaElement | undefined,
		currentStudyLockId: 0,
		playbackRateWarningListenerId: 0,
		courseLengthListenerId: 0
	}
};

const $msg_and_log = (type: 'info' | 'warn' | 'error', msg: string) => {
	$message[type](msg);
	$console[type](msg);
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
		'webtrn.cn'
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
					this.cfg.currentCourseUrlList = Array.from(document.querySelectorAll<HTMLAnchorElement>('.h_cells a')).map(
						(a) => a.href
					);
					return;
				}

				if (this.cfg.currentCourseUrlList.length === 0) {
					try {
						const url =
							'https://www.icve.com.cn/study/directory/directory_list.html?courseId=' +
							new URL(location.href).searchParams.get('courseId');
						const res = await fetch(url).then((res) => res.text());
						const doc = new DOMParser().parseFromString(res, 'text/html');
						this.cfg.currentCourseUrlList = Array.from(doc.querySelectorAll<HTMLAnchorElement>('.h_cells a')).map(
							(a) => a.href
						);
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
						const jobName = document.querySelector('.tabsel.seled')?.getAttribute('title') || '-';
						$message.info('开始任务：' + jobName);
						$console.log(`任务 ${jobName} 开始。`);
						if (document.querySelector('video, audio')) {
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
						'如果视频无法播放，可以手动点击其他任务跳过视频。',
						'经过测试视频倍速最多二倍，否则会判定无效。',
						'手动进入作业页面才能使用自动答题。'
					]).outerHTML
				},
				playbackRate: playbackRate,
				volume,
				restudy,
				showScrollBar: {
					label: '显示右侧滚动条',
					attrs: { type: 'checkbox' },
					defaultValue: true
				},
				expandAll: {
					label: '展开所有章节',
					attrs: { type: 'checkbox' },
					defaultValue: true
				},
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
			onrender() {
				// 高倍速警告
				this.offConfigChange(state.study.playbackRateWarningListenerId);
				state.study.playbackRateWarningListenerId =
					this.onConfigChange('playbackRate', (playbackRate) => {
						if (playbackRate > 4) {
							$modal.alert({
								title: '⚠️高倍速警告',
								content: $ui.notes(['高倍速可能导致视频无法完成！'])
							});
						}
					}) || 0;
			},
			async oncomplete() {
				BackgroundProject.scripts.render.methods.pin(this);

				await $.sleep(3000);

				this.onConfigChange('volume', (v) => state.study.currentMedia && (state.study.currentMedia.volume = v));
				this.onConfigChange(
					'playbackRate',
					(r) => state.study.currentMedia && (state.study.currentMedia.playbackRate = parseFloat(r.toString()))
				);

				const mainContentWin = $el<HTMLIFrameElement>('#mainContent')?.contentWindow as Window & { [x: string]: any };

				if (mainContentWin) {
					// 弹窗强制用户点击，防止视频无法自动播放
					$modal.confirm({
						content: h('div', [
							'是否开始自动学习当前章节？',
							h('br'),
							'你也可以选择任意的章节进行点击，脚本会自动学习，并一直往下寻找章节。'
						]),
						cancelButtonText: '我想手动选择章节',
						confirmButtonText: '开始学习',
						async onConfirm() {
							study(StudyLock.getLock());
							scrollToJob();
						}
					});
				}

				if (this.cfg.showScrollBar) {
					const bar = $el('.dumascroll_area', mainContentWin.document);
					bar && (bar.style.overflow = 'auto');
				}

				if (this.cfg.expandAll) {
					$$el('.s_sectionlist,.s_sectionwrap', mainContentWin.document).forEach((el) => (el.style.display = 'block'));
				}

				for (const job of $$el('.s_point[itemtype]', mainContentWin.document)) {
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
					$el('.s_pointerct', mainContentWin.document)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

				/** 学习 */
				const study = async (studyLock: StudyLock) => {
					const iframe = $el<HTMLIFrameElement>('iframe', mainContentWin.document);
					const win = iframe?.contentWindow;
					if (win) {
						const doc = win.document;
						if (iframe.src.includes('content_video.action') || iframe.src.includes('content_audio.action')) {
							// 视频
							$console.log('视频/音频播放中...');
							try {
								const media = await waitForMedia({ root: doc });

								state.study.currentMedia = media;
								media.playbackRate = parseFloat(this.cfg.playbackRate.toString());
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
								$message.error(String(err));
							}
						} else if (iframe.src.includes('content_doc.action')) {
							// 文档只需点击就算完成，等待5秒下一个
							await $.sleep(5000);
						}
					} else {
						// 如果为 null 证明跨域
					}
					$console.log(this.cfg.switchPeriod + ' 秒后切换下一章节。');
					await $.sleep(this.cfg.switchPeriod * 1000);

					if (studyLock.canStudy()) {
						let nextEl;
						// 是否处于当前章节之后
						let isBellowCurrentJob = false;
						const jobs = $$el('.s_point[itemtype]', mainContentWin.document);
						for (let index = 0; index < jobs.length; index++) {
							const job = jobs[index];
							if (job.classList.contains('s_pointerct')) {
								isBellowCurrentJob = true;
							} else if (isBellowCurrentJob) {
								if (job.querySelector('.done_icon_show') === null || this.cfg.restudy) {
									$console.log('下一章：', job.title || $el('.s_pointti', job)?.title || '未知');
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
			matches: [['作业考试页面', '/exam']],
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
				$message.warn({ content: '自动答题时请勿切换题目，否则可能导致重复搜题或者脚本卡主。', duration: 0 });

				// 回到第一题
				const resetToBegin = () => {
					document.querySelectorAll<HTMLElement>(`.sheet_nums [id*="sheetSeq"]`).item(0)?.click();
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
				['学习页面', 'ai.icve.com.cn/excellent-study']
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
				autoOpenAllChapter: {
					label: '自动打开全部章节',
					attrs: {
						title: '如果没有打开全部章节，那么当任务点达到当前章节最后一个时将无法跳转到其他章节列表！',
						type: 'checkbox'
					},
					defaultValue: true
				},
				restudy
			},
			// historychange 不知道为什么会触发很多次在 kcnr 课程页面，这里直接 reload，让脚本加载 oncomplete 函数
			onhistorychange(type) {
				if (type !== 'replace') {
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
				const waitForLoad = () => {
					return new Promise<void>((resolve) => {
						const check = () => {
							if (document.querySelector('.contentBox')) {
								resolve();
							} else {
								setTimeout(check, 100);
							}
						};
						check();
					});
				};

				// 删除是否继续学习的弹窗
				const closeStudyContinueDialog = () => {
					return new Promise<void>((resolve) => {
						let stop = false;
						const check = () => {
							if (document.querySelector('.el-message-box__wrapper')) {
								$el('.el-message-box__wrapper')?.remove();
								$el('.v-modal')?.remove();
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
				await $.sleep(3000);

				$msg_and_log('info', '即将打开全部章节列表，请稍等');
				// 打开全部章节列表
				const openAllChapter = async () => {
					const model = $modal.simple({
						maskCloseable: false,
						footer: undefined,
						content: '正在展开全部章节列表，请耐心等待不要操作...'
					});

					// 选择未展开的章节
					const not_scrolled_titles = Array.from(document.querySelectorAll<HTMLElement>('.one-title')).filter(
						(el) => !el.querySelector('.zhankai')
					);
					const waitForChapterOpen = (title: HTMLElement) => {
						return new Promise<void>((resolve) => {
							let stop = false;
							const check = () => {
								const parent = title.parentElement?.parentElement;
								const content = parent?.querySelector<HTMLElement>('.panel-content');
								if (content?.style.display !== 'none' && (content?.querySelectorAll('.node').length || 0) > 0) {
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
							}, 10 * 1000);
						});
					};
					for (const nst of not_scrolled_titles) {
						try {
							nst.querySelector<HTMLElement>('.jiantou')?.click();
							nst.focus();
							nst.scrollIntoView({ behavior: 'smooth', block: 'center' });
							await waitForChapterOpen(nst);
							await $.sleep(1000);
						} catch (e) {
							$console.error('打开章节失败', e);
						}
					}

					model?.remove();
				};

				if (this.cfg.autoOpenAllChapter) await openAllChapter();

				let study_id = '';

				document.querySelectorAll('.node').forEach((el) => {
					el.addEventListener('click', () => {
						study((study_id = Math.random().toString(36).substr(2, 9)));
					});
				});

				const study = async (id: string) => {
					$msg_and_log('info', '即将开始学习：' + ($el('.contentBox')?.__vue__.nrdata.name || '未知任务点'));
					await $.sleep(3000);

					await (async () => {
						const active = document.querySelector<HTMLElement>('.panelList .node.active');
						active?.focus();
						active?.scrollIntoView({ behavior: 'smooth', block: 'center' });

						if (active?.querySelector('.wc') && !this.cfg.restudy) {
							return $msg_and_log('info', '当前任务已完成，即将跳过');
						}

						const vue = $el('.FilePreview')?.__vue__;
						const img = $el('.ql-editor');
						const work = $el('.shiti');
						if (work) {
							// 做作业
							return $msg_and_log('warn', '检测到当前为作业任务，请完成课程后手动进入自动答题。');
						} else if (img) {
							// 做作业
							return $msg_and_log('warn', '检测到当前为图片任务，即将跳过');
						} else {
							if (!vue) {
								return $message.error({ content: '获取课程数据失败，或者未知任务点，即将跳过' });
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
								$msg_and_log('warn', '未知的任务点，即将跳过');
							}
						}
					})();
					if (id !== study_id) return;

					const next = getNext();
					if (!next) {
						return $msg_and_log('warn', '没有找到下一章节！');
					}
					$msg_and_log('info', '即将进入下一章节');
					await $.sleep(3000);
					if (id !== study_id) return;
					next.click();
				};

				const getNext = () => {
					const list = Array.from(document.querySelectorAll('.panelList .node'));
					for (let index = 0; index < list.length; index++) {
						const element = list[index];

						if (element.classList.contains('active')) {
							return list[index + 1] as HTMLElement | undefined;
						}
					}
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
						'手动切题后会自动回到答题进度。需要停留查看时，请先暂停。'
					]).outerHTML
				}
			},
			oncomplete() {
				// 答题卡按题型分组，排在最前面的题号可能不是 1。
				const resetToBegin = () => {
					const numbers = Array.from(document.querySelectorAll<HTMLElement>('.list-box span'));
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

async function watchMedia() {
	const media = await waitForMedia();
	media.volume = parseFloat(IcveMoocProject.scripts['ai-study'].cfg.volume.toString());
	media.playbackRate = parseFloat(IcveMoocProject.scripts['ai-study'].cfg.playbackRate.toString());
	state.study.currentMedia = media;
	const success = await playMedia(() => media.play());
	if (!success) {
		return;
	}

	return new Promise<void>((resolve, reject) => {
		media.addEventListener('ended', () => {
			resolve();
		});

		media.addEventListener('pause', () => {
			setTimeout(() => {
				if (media.ended) {
					resolve();
				} else if (media.paused) {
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

	const titleTransformWithImages = (titles: (HTMLElement | undefined)[]) => {
		const images: string[] = [];
		const text = titles
			.filter((t) => t?.innerText || t?.querySelector('img'))
			.map((t) => {
				if (t) {
					const title = t.cloneNode(true) as HTMLElement;
					title.querySelector('[name*="questionIndex"]')?.remove();
					title.querySelector('.q_score')?.remove();
					const extracted = extractTextWithImages(title);
					images.push(...extracted.images);
					return extracted.text.trim().replace(/^、/, '') || '';
				}
				return '';
			})
			.join(',');
		return { text, images };
	};
	/** 仅供 simplifyWorkResult 等只需文本的调用方使用 */
	const titleTransform = (titles: (HTMLElement | undefined)[]) => titleTransformWithImages(titles).text;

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
			title:
				'.divQuestionTitle, ' +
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
			titleTransform: (elements: any, _ctx: any) => titleTransformWithImages(elements.title),
			optionsTransform: (elements: any, ctx: any) => {
				const type = getType(ctx.elements.options) || 'unknown';
				ctx.type = type;
				if (type === 'completion') return '';
				const optResults = (ctx.elements.options ?? []).filter(Boolean).map((o: any) => extractTextWithImages(o));
				return {
					text: optResults.map((r: { text: string }) => r.text).join('\n'),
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
							$el('div', option)?.click();
						}
					} else if (type === 'completion' && answer.trim()) {
						const text = option.querySelector('textarea');
						const textIframe = option.querySelector<HTMLIFrameElement>('iframe[id*="ueditor"]');
						if (text) {
							text.value = answer;
						}
						if (textIframe) {
							const view = textIframe.contentWindow?.document.querySelector<HTMLElement>('body.view > p');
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

	const getNextBtn = () => document.querySelector('.paging_next') as HTMLElement;
	let next = getNextBtn();

	(async () => {
		while (next && worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			await $.sleep(1000);
			next = getNextBtn();
			if (next.style.display === 'none') {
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
	const panel = CommonProject.scripts.workResults;
	// 每次只能读取一道题。动态模式逐题累积结果，暂停或结束后可手动清空。
	panel.methods.init({ dynamic: true });
	panel.cfg.currentResultIndex = 0;
	const positions = new WeakMap<object, { index: number; title: string }>();
	const exam = location.href;
	const elements = {
		title: '.questions-content [class*=title-content]',
		options: 'label[class*=group-item],.ivu-input-wrapper input'
	};

	const titleTransform = (titles: (HTMLElement | undefined)[]): { text: string; images: string[] } => {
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

	const cards = () => Array.from(document.querySelectorAll<HTMLElement>('.list-box span'));
	const card = (n: number) => cards().find((el) => el.textContent?.trim() === String(n));
	const getNextBtn = () => document.querySelector<HTMLButtonElement>('div.center_btn > button:nth-child(2)');
	const selected = (el: HTMLElement) => !!el.querySelector('input:checked, .ivu-radio-checked, .ivu-checkbox-checked');
	const isCurrent = (n: number) => {
		const num = document.querySelector('.content-item [class*="-title-num"]')?.textContent?.trim().match(/^\d+/)?.[0];
		const active = document.querySelector('.list-box span.dqtm-active')?.textContent?.trim();
		return Number(num || active) === n && (!active || Number(active) === n);
	};

	// 页面会复用外层容器并替换内部节点，搜题前固定题干和选项，包括搜题延迟期间。
	function readQuestion(n: number, root: HTMLElement) {
		const title = titleTransform(Array.from(root.querySelectorAll<HTMLElement>(elements.title)));
		const options = Array.from(root.querySelectorAll<HTMLElement>(elements.options));
		const texts = options.map((el) => extractTextWithImages(el));
		const type = getType(options) as QuestionTypes;
		return {
			n,
			title,
			options,
			texts,
			type,
			signature: JSON.stringify([title.text, type, texts.map((t) => t.text)])
		};
	}

	let pending: ReturnType<typeof readQuestion>;
	// OCSWorker 会捕获回填异常。保留定位错误，避免外层继续翻页或误报整卷完成。
	let navigationError: Error | undefined;
	function stopAtQuestion(n: number, reason: string): never {
		navigationError = new Error(`第${n}题${reason}，已停止答题，请检查。`);
		throw navigationError;
	}

	const worker = new OCSWorker({
		root: '.content-item',
		elements,
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: () => pending.title,
			optionsTransform: () => ({
				text: pending.texts.map((r) => r.text).join('\n'),
				images: pending.texts.flatMap((r) => r.images)
			}),
			answererWrappers,
			period
		}),

		work: {
			/** 复用搜题前提取的选项文本，让图片 URL 也参与匹配，避免切题后读取到其他题的选项。 */
			optionText: (_, i) => pending.texts[i].text,
			type: () => pending.type,
			async handler(type, answer, original) {
				// 切题后原选项节点可能已失效。核对题干、题型和选项顺序后，按原下标取回当前节点。
				const index = pending.options.indexOf(original);
				const current = await showQuestion(pending.n, pending.signature);
				const option = current.options[index];
				if (!option?.isConnected || worker.isClose || !isCurrent(pending.n)) {
					stopAtQuestion(pending.n, '选项已变化');
				}
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					// 检查原生选中状态和组件的单选、多选标记。重复点击已勾选的多选项会取消勾选。
					if (!selected(option)) {
						option.click();
						await Promise.resolve();
						if (!selected(option)) stopAtQuestion(pending.n, '未能选中选项');
					}
				} else if (type === 'completion' && answer.trim() && option instanceof HTMLInputElement) {
					option.focus();
					option.value = answer.trim();
					option.dispatchEvent(new Event('input', { bubbles: true }));
					option.blur();
					await $.sleep(100);
				}
			}
		},

		// 检测到题目时按卷面题号占位，避免相同题干的不同题目互相覆盖。
		onQuestionDetected(currentResult) {
			const index = pending.n - 1;
			// 保存搜题时的题干文本，后续更新结果时无需重新读取页面。
			const title = pending.title.text;
			positions.set(currentResult, { index, title });
			panel.cfg.currentResultIndex = index;
			return panel.methods.update(
				index,
				simplifyWorkResult(currentResult, () => title)
			);
		},
		async onResultsUpdate(currentResult): Promise<void> {
			// 搜题中、等待回填、答题成功或失败都更新同一条记录。
			const position = positions.get(currentResult);
			if (worker.isClose || !position) return;
			return panel.methods.update(
				position.index,
				simplifyWorkResult(currentResult, () => position.title)
			);
		}
	});

	// 首题渲染完成前，doWork 还没有注册关闭和暂停事件。
	worker.once('close', () => {
		worker.isClose = true;
		worker.isStop = false;
	});
	worker.on('stop', () => (worker.isStop = true));
	worker.on('continuate', () => (worker.isStop = false));

	async function waitForResume() {
		while (worker.isStop && !worker.isClose && location.href === exam) await $.sleep(100);
		if (worker.isClose || location.href !== exam) throw new Error('已离开当前作业。');
	}

	async function showQuestion(n: number, signature?: string): Promise<ReturnType<typeof readQuestion>> {
		for (let attempt = 0; attempt < 50; attempt++) {
			await waitForResume();
			const root = document.querySelector<HTMLElement>('.content-item');
			if (root && isCurrent(n)) {
				const q = readQuestion(n, root);
				if (q.title.text && q.options.length && (!signature || q.signature === signature)) return q;
			} else if (attempt % 10 === 0) {
				card(n)?.click();
			}
			await $.sleep(100);
		}
		stopAtQuestion(n, '加载失败或内容已变化');
	}

	(async () => {
		pending = await showQuestion(1);
		const total = cards().length;
		if (!total) throw new Error('未找到答题卡，请等待页面加载后重试。');
		for (let n = 1; n <= total; n++) {
			if (n > 1) pending = await showQuestion(n);
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			if (worker.isClose) return;
			if (navigationError) throw navigationError;
			await $.sleep(1000);
			await waitForResume();
			if (n === total) break;
			// 仅在原题上点“下一题”，手动浏览过其他题时直接定位到待答题。
			const next = getNextBtn();
			if (isCurrent(n) && next && !next.disabled && next.textContent?.trim() === '下一题') next.click();
			else if (!isCurrent(n + 1)) card(n + 1)?.click();
			await $.sleep(1000);
		}

		$message.success({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
		worker.emit('done');
		// 整卷完成后才允许点击结果序号跳题。运行和暂停期间只查看搜题结果。
		panel.cfg.questionPositionSyncHandlerType = 'icve-ai';
	})().catch((err) => {
		if (worker.isClose) return;
		$message.warn({ content: err.message, duration: 0 });
		worker.emit('done');
	});

	return worker;
}

/**
 * 等待弹出的答题框，并点击确定
 */
function waitForPopupQuestion(dom: Document) {
	return new Promise<void>((resolve) => {
		const interval = setInterval(() => {
			const el = $el('.popup-test', dom);
			if (el) {
				clearInterval(interval);
				const right_answer = $el<HTMLInputElement>('#right_answer', el)?.value || 'A';
				for (const answer of right_answer.split('')) {
					const item = $el(`li.test-item-cell[curval="${answer}"]`, el);
					item?.click();
				}

				$el('[name="save_btn"]', el)?.click();
				setTimeout(() => {
					$el('[name="continue_btn"]', el)?.click();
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
			const el = document.querySelector<HTMLElement>('.layui-layer-btn0');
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
