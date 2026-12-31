import { $ui, Project, Script, $qs, h, $qsa, $message, $, $modal, MessageElement, $store, $gm } from 'easy-us';
import { RemotePage, OCSWorker, createDefaultQuestionResolver } from '@ocsjs/core';
import { CommonProject } from './common';
import { definition, volume, restudy } from '../utils/configs';
import {
	playbackRate as studyPlaybackRate,
	reloadWhenError,
	workCenterConfigs,
	studyCenterConfigs,
	stopTime,
	switchMode,
	skipStudyTimeWarnDialog,
	hikePlaybackRate
} from '../utils/zhs.configs';
import {
	migrateZhsStudyConfigs,
	migrateZhsWorkConfigs,
	zhsStudyNamespace,
	zhsWorkNamespace
} from '../utils/config-migrate';
import {
	commonWork,
	createCommonAnswerer,
	dynamicWorkTips,
	extractTextWithImages,
	removeRedundantWords,
	simplifyWorkResult,
	updateDynamicResult
} from '../utils/work';
import { $msgwc, CommonWorkOptions, playMedia } from '../utils';
import { createSteps } from '../utils/ui';
import { $console, BackgroundProject } from './background';
import { waitForMedia, waitForElement, waitFor } from '../utils/study';
import { $playwright } from '../utils/app';
import { RenderScript } from '../render';
import { $modalq, ModalHandle } from '../utils/modal-queue';

const state = {
	study: {
		/**
		 * 学习是否暂停
		 */
		stop: false,
		currentMedia: undefined as HTMLMediaElement | undefined,
		stopInterval: 0 as any,
		stopMessage: undefined as MessageElement | undefined
	},
	loading_msg: undefined as MessageElement | undefined
};

/**
 * 不需要软件辅助的掌握度页面
 */
const remote_not_required_pages = [
	'fusioncourseh5.zhihuishu.com',
	'studywisdomh5.zhihuishu.com',
	'wisdom-mooc.zhihuishu.com'
];

const gxk_read_notes = [
	'⚠️ 如果未开始答题，请尝试刷新页面。',
	'⚠️ 禁止同时打开多个作业/考试页面。',
	['⚠️ 答题中请勿进行任何操作，如需暂停答题', '请等待全部题目搜索完成并执行自动保存功能后才能操作。'],
	['⚠️ 暂停后手动操作请确保每个题目都点击下一题', '进行答案保存（不然不会保存，提交没分）']
];

/**
 * 2024 下半年智慧树更新至两个版本，其中一个改进了部分UI，所以这里使用两个处理器 StudyVideoH5,FusionCourseH5 对不同UI进行处理
 */
interface VideoProcessor {
	switchPlaybackRate(rate: number, remotePage?: RemotePage): void | Promise<void>;
	switchLine(definition: 'line1bq' | 'line1gq', remotePage?: RemotePage): void | Promise<void>;
	waitForDialogClosed(): Promise<any>;
}
interface ZHSProcessor extends VideoProcessor {
	remotePage: RemotePage | undefined | void;
	init?(): void;
	getCourseName(): string;
	getChapterName(root: HTMLElement): string;
	hasJob(): boolean;
	getNext(opts: { restudy: boolean }): HTMLElement | undefined;
	// 获取当前的任务切换元素，点击后可开始当前的任务运行
	getCurrentHandel(): HTMLElement | undefined;
	hideDialog(): void | Promise<any>;
	handleTestDialog(remotePage?: RemotePage): void | Promise<void>;
	waitForDialogClosed(): Promise<any>;
}

class StudyVideoH5 implements ZHSProcessor {
	remotePage: RemotePage | undefined = undefined;
	dialogHandling: boolean = false;
	async init() {
		this.remotePage = await BackgroundProject.scripts.dev.methods.getRemotePlaywrightCurrentPage();
		// 检查是否为软件环境
		if (!this.remotePage) {
			throw $playwright.showError();
		}
	}

	async waitForDialogClosed() {
		return await waitFor(() => this.dialogHandling === false, { timeout_seconds: 60 }).catch((e) =>
			$msgwc.error('弹窗处理超时：' + String(e))
		);
	}

	getCourseName() {
		return $qs('.source-name')?.textContent || '无名称';
	}

	getChapterName(root: HTMLElement): string {
		return root.querySelector('.catalogue_title')?.textContent || '未知章节';
	}

	getNext(opts: { restudy: boolean }) {
		const videoItems = $qsa('.clearfix.video');
		const current_index = videoItems.findIndex((item) => item.classList.contains('current_play'));
		return videoItems.find((item, index) => {
			const is_finish = !!item.querySelector('.time_icofinish');
			return (
				index > current_index &&
				// 找到从当前节点的下一个任务，并且满足： 开启复习模式 或者 未完成
				(opts.restudy || !is_finish)
			);
		});
	}

	getCurrentHandel() {
		const videoItems = $qsa('.clearfix.video');
		return videoItems.find((item) => item.classList.contains('current_play'));
	}

	async switchPlaybackRate(rate: number) {
		try {
			await waitForElement('.speedList', { timeout_seconds: 3 });
		} catch {
			$msgwc.warn('找不到切换按钮、倍速切换功能将跳过');
			return;
		}
		const controlsBar = $qs('.controlsBar');
		const sl = $qs('.speedList');
		if (controlsBar && sl) {
			controlsBar.style.display = 'block';
			sl.style.display = 'block';
			/**
			 * 兼容 1.0 和 1 的两个属性值匹配
			 */
			const rate_parsed = parseFloat(String(rate));
			const selector = `.speedList [rate="${rate_parsed === 1 ? '1.0' : rate}"],.speedList [rate="${
				rate_parsed === 1 ? '1' : rate
			}"]`;
			if (this.remotePage) {
				await this.remotePage.click(selector);
			} else {
				$qs(selector)?.click();
			}
		}
	}

	async switchLine(definition: 'line1bq' | 'line1gq') {
		try {
			await waitForElement('.definiLines', { timeout_seconds: 3 });
		} catch {
			$msgwc.warn('找不到切换按钮、倍速切换功能将跳过');
			return;
		}
		const controlsBar = $qs('.controlsBar');
		const dl = $qs('.definiLines');

		if (controlsBar && dl) {
			controlsBar.style.display = 'block';
			dl.style.display = 'block';
			// :not(.active) ： 如果已经是激活状态则不点击
			const selector = `.definiLines .${definition}:not(.active)`;
			const el = $qs(selector);
			if (el) {
				if (this.remotePage) {
					await this.remotePage.click(selector);
				} else {
					el.click();
				}
			}
		}
	}

	hasJob() {
		return $qsa('.clearfix.video')?.length > 0;
	}

	async hideDialog() {
		this.dialogHandling = true;
		await waitForElement('.el-dialog__wrapper', { timeout_seconds: 3 })
			.then(() => {
				/** 隐藏通知弹窗 */
				$qsa('.el-dialog__wrapper').forEach((dialog) => {
					dialog.remove();
				});
			})
			.catch(() => {})
			.finally(() => {
				this.dialogHandling = false;
			});
	}

	async handleTestDialog() {
		this.dialogHandling = true;
		const selector = '#playTopic-dialog .el-pager .number';
		await waitForElement(() => $qs(selector))
			.then(async () => {
				const items = $qsa('#playTopic-dialog .el-pager .number');
				if (items.length) {
					this.dialogHandling = true;
					try {
						for (const item of items) {
							if (item.classList.contains('active') === false) {
								item.click();
								await $.sleep(500);
							}

							const options = $qsa('#playTopic-dialog ul .topic-item');
							if (options.length !== 0) {
								await waitForCaptcha();
								// 最小化脚本窗口
								RenderScript.methods.minimizeToEdge();
								// 随机选
								const random = Math.floor(Math.random() * options.length);
								await $.sleep(1000);
								// nth-child 从1开始
								const btn_selector = `#playTopic-dialog .topic .radio ul > li:nth-child(${random + 1})`;
								if (this.remotePage) {
									await this.remotePage.click(btn_selector);
								} else {
									$qs(btn_selector)?.click();
								}

								await $.sleep(1000);
							}
						}
						await $.sleep(1000);
						// 关闭弹窗
						const close_btn_selector = '#playTopic-dialog .close-btn,#playTopic-dialog .btn';
						if (this.remotePage) {
							await this.remotePage.click(close_btn_selector);
						} else {
							$qs(close_btn_selector)?.click();
						}
					} catch (e) {
						$msgwc.error('处理弹窗测验时报错：' + String(e));
					} finally {
						this.dialogHandling = false;
					}
				}
			})
			.catch(() => {})
			.finally(() => {
				this.dialogHandling = false;
			});

		/**
		 * 递归检测是否有弹窗
		 */
		await $.sleep(1000);
		await this.handleTestDialog();
	}
}

/**
 * AI 助教课程，为智慧课程分类中的新课程
 */
class FusionCourseH5 extends StudyVideoH5 implements ZHSProcessor {
	getCourseName() {
		// 无法读取课程名称
		return '智慧课程-AI';
	}

	getChapterName(root: HTMLElement): string {
		// AI 助教课有两种进度模式，一个是百分百，一个是必学项目进度条
		const is_resource_box_mode = !!$qs('.resource-box');
		if (is_resource_box_mode) {
			// 小节名称
			const card_name = root.querySelector('.file-name');
			if (card_name) {
				return card_name.textContent || '未知章节';
			}
		}
		return super.getChapterName(root);
	}

	getNext(opts: { restudy: boolean }) {
		// AI 助教课有两种进度模式，一个是百分百，一个是必学项目进度条
		const is_resource_box_mode = !!$qs('.resource-box');
		if (is_resource_box_mode) {
			// 检测小节

			const getNextCard = () => {
				const cards = $qsa('.resources-item');

				let target_el;
				let start = false;
				for (let index = 0; index < cards.length; index++) {
					const card = cards[index];
					if (start) {
						if (opts.restudy) {
							target_el = card;
							break;
						} else {
							if (card.querySelector('.isFinish')) {
								continue;
							}
							target_el = card;
							break;
						}
					}
					if (card.className.includes('active')) {
						start = true;
					}
				}

				return target_el;
			};

			const next_card = getNextCard();
			if (next_card) {
				return next_card as HTMLElement;
			}
		}

		let videoItems = $qsa('.clearfix.video').filter((el) => {
			if (is_resource_box_mode) {
				return !!el.querySelector('.resource-box');
			}
			return true;
		});

		console.log(videoItems);

		// 如果不是复习模式，则排除掉已经完成的任务
		if (!opts.restudy) {
			if (is_resource_box_mode) {
				videoItems = videoItems.filter((el) => {
					const text = el.querySelector('.resource-text')?.textContent || '';
					const [progress, total] = text
						.replace('必学', '')
						.trim()
						.split('/')
						.map((s) => parseInt(s));
					return progress < total;
				});
			} else {
				videoItems = videoItems.filter((el) => {
					const num_el = el.querySelector('.progress-num');
					return num_el === null || num_el.textContent !== '100%';
				});
			}
		}

		for (let i = 0; i < videoItems.length; i++) {
			const item = videoItems[i];

			if (is_resource_box_mode) {
				if (item.classList.contains('activeNode')) {
					return videoItems[i + 1];
				}
			} else {
				if (item.classList.contains('current_play')) {
					return videoItems[i + 1];
				}
			}
		}
		return videoItems[0];
	}
}

/**
 * 新共享课页面，为智慧课程分类中的新课程
 */
class StudyPlusH5 extends StudyVideoH5 implements ZHSProcessor {
	getCourseName() {
		return $qs('.top-back-box > span:nth-child(2)')?.textContent?.match(/课程名称：(.+)/)?.[1] || '无名称';
	}

	getChapterName(item: HTMLElement): string {
		return item.parentElement?.textContent || '未知章节';
	}

	hasJob() {
		return $qsa('.child-main')?.length > 0;
	}

	getNext(opts: { restudy: boolean }) {
		let videoItems = $qsa('.child-main').filter((el) => el.parentElement?.querySelector('.child-time'));
		console.log(videoItems);
		// 如果不是复习模式，则排除掉已经完成的任务
		if (!opts.restudy) {
			videoItems = videoItems.filter((el) => {
				if (el.parentElement?.querySelector('.finish-icon')) {
					return false;
				}
				return true;
			});
		}

		for (let i = 0; i < videoItems.length; i++) {
			const item = videoItems[i];
			if (item.classList.contains('current')) {
				return videoItems[i + 1];
			}
		}
		return videoItems[0];
	}

	async handleTestDialog(remotePage?: RemotePage) {
		const question_box = $qs('.ai-test-question-wrapper');
		const done = $qs('.ai-test-question-wrapper .done');
		if (question_box) {
			$message.info('正在关闭弹窗测验...（随机选择，不接入题库）');
			const close_btn = $qs(question_box, '.close-box');
			if (done) {
				if (close_btn) {
					if (remotePage) {
						await remotePage.click(close_btn);
					} else {
						close_btn.click();
					}
				}
			} else {
				const options = $qsa(question_box, '.options .option');
				if (options.length !== 0) {
					await waitForCaptcha();
					// 最小化脚本窗口
					RenderScript.methods.minimizeToEdge();
					// 随机选
					const random = Math.floor(Math.random() * options.length);
					await $.sleep(1000);
					if (remotePage) {
						await remotePage.click(options[random]);
					} else {
						options[random].click();
					}

					await $.sleep(1000);
				}
				await $.sleep(1000);
				const submit_btn = $qs('.submit-btn .submits');
				if (submit_btn) {
					if (remotePage) {
						await remotePage.click(submit_btn);
					} else {
						submit_btn.click();
					}
				}
				await $.sleep(1000);

				if (close_btn) {
					if (remotePage) {
						await remotePage.click(close_btn);
					} else {
						close_btn.click();
					}
				}
			}
		}

		/**
		 * 每过三秒递归检测是否有弹窗
		 */
		await $.sleep(3000);
		await this.handleTestDialog(remotePage);
	}
}

/**
 * 2025-9月份新智慧学习页面，为智慧课程分类中的新课程
 */
class WishdomH5 extends StudyVideoH5 implements ZHSProcessor {
	getCourseName() {
		return $qs('.course-name')?.textContent?.match(/课程名称：(.+)/)?.[1] || '无名称';
	}

	getChapterName(item: HTMLElement): string {
		return item.textContent || '未知章节';
	}

	hasJob() {
		return $qsa('.chapter-content .chapter-content-second')?.length > 0;
	}

	getNext(opts: { restudy: boolean }) {
		let jobs = $qsa('.chapter-content .chapter-item');

		jobs = jobs
			.map((el) => {
				const children = el.querySelectorAll<HTMLElement>('.chapter-content-second');
				if (children.length > 0) {
					return Array.from(children);
				} else {
					return [el];
				}
			})
			.flat();

		console.log(jobs);
		// 如果不是复习模式，则排除掉已经完成的任务
		if (!opts.restudy) {
			jobs = jobs.filter((el) => {
				if (el.querySelector('.finish-icon')) {
					return false;
				}
				return true;
			});
		}

		for (let i = 0; i < jobs.length; i++) {
			const item = jobs[i];
			if (item.classList.contains('current')) {
				return jobs[i + 1];
			}
		}
		return jobs[0];
	}

	async handleTestDialog(remotePage?: RemotePage) {
		this.dialogHandling = true;
		await waitForElement(() => $qs('.ai-class-exercise-dialog, .el-dialog'))
			.then(async () => {
				const close = async () => {
					const close_btn = $qs('.ai-class-exercise-dialog .header-icon');
					if (close_btn) {
						if (remotePage) {
							await remotePage.hover('.ai-class-exercise-dialog .header-icon');
							await remotePage.click('.ai-class-exercise-dialog .header-icon');
						} else {
							close_btn.click();
						}
					}
				};

				// 已经提交的弹窗不回答，直接关闭
				if ($qs('.ai-class-exercise-dialog button.is-finish')) {
					await close();
					return;
				}

				const options = $qsa('.ques-list .item .option');
				if (options.length === 0) {
					await close();
					return;
				}

				$message.info('正在关闭弹窗测验...（随机选择，不接入题库）');
				if (options.length !== 0) {
					await waitForCaptcha();
					// 最小化脚本窗口
					BackgroundProject.scripts.render.methods.minimize();
					BackgroundProject.scripts.render.methods.setPosition(100, 200);
					// 随机选
					const random = Math.floor(Math.random() * options.length);
					await $.sleep(1000);
					if (remotePage) {
						await remotePage.click(options[random]);
					} else {
						options[random].click();
					}

					await $.sleep(1000);
				}
				await $.sleep(1000);

				const submit_btn = $qs('.ai-class-exercise-dialog .el-dialog__footer .el-button.btn');
				if (submit_btn) {
					if (remotePage) {
						await remotePage.hover('.ai-class-exercise-dialog .el-dialog__footer .el-button.btn');
						await remotePage.click('.ai-class-exercise-dialog .el-dialog__footer .el-button.btn');
					} else {
						submit_btn.click();
					}
				}

				await close();

				// 如果无法关闭弹窗，后续版本只能强制删除
				// await $.sleep(1000);
				// $qs('.components-box.has-compoent')?.remove();
				// $qs('.transparent-mask')?.remove();
				$message.info('弹窗测验已关闭');
			})
			.catch(() => {})
			.finally(() => {
				this.dialogHandling = false;
			});

		/**
		 *  递归检测是否有弹窗
		 */
		await $.sleep(1000);
		await this.handleTestDialog(remotePage);
	}
}

/**
 * 2025-9月份教学空间-AI智慧学习页面，新系统
 */
class Hike extends StudyVideoH5 implements ZHSProcessor {
	getCourseName() {
		return '无名称';
	}

	getChapterName(item: HTMLElement): string {
		return item.textContent || '未知章节';
	}

	hasJob() {
		return $qsa('.source-icon').length > 0;
	}

	getNext(opts: { restudy: boolean }) {
		let jobs = $qsa('.source-icon').map((el) => el.parentElement?.parentElement as HTMLElement);
		console.log(jobs);
		// 如果不是复习模式，则排除掉已经完成的任务
		if (!opts.restudy) {
			jobs = jobs.filter((el) => {
				if (el.querySelector('i.select')) {
					return false;
				}
				return true;
			});
		}

		for (let i = 0; i < jobs.length; i++) {
			const item = jobs[i];
			if (item.querySelector('.active-file')) {
				return jobs[i + 1];
			}
		}
		return jobs[0];
	}
}

class HikeV2 extends StudyVideoH5 implements ZHSProcessor {
	getCourseName() {
		return $qs('.header-title-wrap')?.textContent || '无名称';
	}

	getChapterName(): string {
		return $qs('.el-tree-node.is-current .file-name')?.textContent || '未知章节';
	}

	hasJob() {
		return $qsa('.el-tree-node').length > 0;
	}

	getJobs() {
		return $qsa('.el-tree-node').filter((e) => e.querySelector('.el-tree-node__children')?.children.length === 0);
	}

	getNext(opts: { restudy: boolean }) {
		const jobs = this.getJobs();
		const current_index = jobs.findIndex((job) => job.classList.contains('is-current'));
		return jobs.find((job, i) => {
			const is_finish = job.querySelector('label.success');
			return i > current_index && (opts.restudy || !is_finish);
		});
	}

	override getCurrentHandel(): HTMLElement | undefined {
		const jobs = this.getJobs();
		const current_index = jobs.findIndex((job) => job.classList.contains('is-current'));
		return jobs[current_index];
	}
}

/** 工程导出 */
export const ZHSProject = Project.create({
	name: '知到智慧树',
	domains: [
		'zhihuishu.com',
		// 2025下半学期新系统: AI智慧课程
		'polymas.com'
	],
	scripts: {
		guide: new Script({
			name: '💡 使用提示',
			matches: [
				['学习首页', 'https://onlineweb.zhihuishu.com/onlinestuh5'],
				['首页', 'https://www.zhihuishu.com/']
			],
			namespace: 'zhs.guide',
			configs: {
				notes: {
					defaultValue:
						createSteps(['登录网课平台', '进入任意视频、作业/考试界面', '等待脚本自动运行']).outerHTML +
						$ui.notes(['兴趣课会自动下一个，所以不提供脚本。']).outerHTML
				}
			},
			oncomplete() {
				// 置顶
				BackgroundProject.scripts.render.methods.pin(this);
			},
			onrender({ panel }) {
				// 仅在油猴环境中显示设置跳转按钮（桌面软件等环境的脚本设置在其他平台/界面中显示）
				if ($gm.isInGMContext()) {
					/** 跳转到指定设置中心面板 */
					const gotoPanel = (scriptKey: 'study-center' | 'work-center') => {
						const target = ZHSProject.scripts[scriptKey];
						// projectName 仅在面板渲染过时才被框架赋值，首次跳转需要手动补齐，
						// 否则 pin 会退化为按 namespace 匹配，可能选中到被隐藏的脚本面板
						target.projectName = ZHSProject.name;
						BackgroundProject.scripts.render.methods.pin(target);
					};
					panel.body.replaceChildren(
						h('hr'),
						$ui.button('👉 前往学习设置', {}, (btn) => {
							btn.style.marginRight = '12px';
							btn.onclick = () => gotoPanel('study-center');
						}),
						$ui.button('👉 前往作业设置', {}, (btn) => {
							btn.onclick = () => gotoPanel('work-center');
						})
					);
				}
			}
		}),
		/**
		 * 智慧树学习设置中心。
		 *
		 * 作为所有学习脚本的唯一可见入口，集中展示统一的使用提示与学习配置。
		 * 实际的学习逻辑仍由下方被 hideInPanel 的各个学习脚本处理。
		 */
		'study-center': new Script({
			name: '🖥️ 自动学习',
			matches: [
				['共享课学习页面', 'studyvideoh5.zhihuishu.com'],
				['新共享课学习页面', 'studyplush5.zhihuishu.com'],
				['新版AI课页面', 'fusioncourseh5.zhihuishu.com/stuStudy'],
				['2025-9月新智慧共享课学习页面', 'studywisdomh5.zhihuishu.com/study/index'],
				['新形态课程学习页面', 'smartcoursestudent.zhihuishu.com/learnPage'],
				['新形态课程新域名学习页面', 'ai-smart-course-student-pro.zhihuishu.com/learnPage'],
				['新形态课程首页', 'smartcoursestudent.zhihuishu.com/singleCourse'],
				['新形态课程新域名课程首页', 'ai-smart-course-student-pro.zhihuishu.com/singleCourse'],
				['校内课学习页面', 'zhihuishu.com/aidedteaching/sourceLearning'],
				['新智慧学习页面', 'wisdom-mooc.zhihuishu.com/study/index'],
				['AI教学空间学习首页', 'hike-teaching-center.polymas.com/stu-hike/agent-course-hike/ai-course-center'],
				['AI教学空间学习页面', 'tools-hike/studentStudyResource'],
				['AI教学空间学习首页(v2)', /polymas.com\/stu-hike\/agent-course-full\/.*\/stu\/(course-home|study)/],
				['AI教学空间学习页面(v2)', '/stu/study/resource-detail']
			],
			namespace: zhsStudyNamespace,
			configs: studyCenterConfigs,
			onrender({ panel }) {
				//  （仅共享课显示）
				if ($gm.isInGMContext() && location.origin.includes('studyvideoh5.zhihuishu.com')) {
					panel.body.replaceChildren(
						h('hr'),
						$ui.button('⏰检测是否需要规律学习', {}, (btn) => {
							btn.style.marginRight = '12px';
							btn.onclick = () => {
								const href = $qs('[href*=stuLearnReportNew]')?.getAttribute('href') || '';
								if (href) {
									$modal.alert({
										title: '规律学习检测',
										content: `自动检测功能已失效，<a href="${href}"> -> 点击此处 <- </a> 前往成绩分析页面，点击 <b>"学习习惯"</b> 即可查看习惯分详情。`
									});
								} else {
									$modal.alert({
										title: '提示',
										content: '自动检测功能已失效，请自行前往成绩分析页面，点击学习习惯即可查看习惯分详情。'
									});
								}
							};
						}),
						$ui.button('📘查看学习记录', {}, (btn) => {
							btn.onclick = () => {
								$modal.alert({
									title: '学习记录',
									content: $ui.notes(
										ZHSProject.scripts['gxk-study'].cfg.studyRecord.map((r) => {
											const date = new Date(r.date);
											return [
												`${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date
													.getDate()
													.toString()
													.padStart(2, '0')}`,
												$ui.notes(r.courses.map((course) => `${course.name} - ${optimizeSecond(course.time)}`))
											];
										})
									)
								});
							};
						})
					);
				}
			},
			oncomplete() {
				// 迁移旧命名空间配置
				migrateZhsStudyConfigs();
				// 置顶设置中心，作为用户主要交互入口
				BackgroundProject.scripts.render.methods.pin(this);

				//  （仅共享课显示）检测学习/视频界面分辨率，过小则提示用户自动调整缩放
				if (location.origin.includes('studyvideoh5.zhihuishu.com')) {
					adjustViewportScale();
				}
			}
		}),
		/**
		 * 智慧树作业考试中心。
		 *
		 * 作为所有作业/考试/掌握度脚本的唯一可见入口，集中展示统一的使用提示与作业考试配置。
		 * 实际的答题逻辑仍由下方被 hideInPanel 的各个作业考试脚本处理。
		 */
		'work-center': new Script({
			name: '📝 作业考试',
			matches: [
				['共享课作业页面', 'zhihuishu.com/stuExamWeb.html#/webExamList/dohomework'],
				['共享课考试页面', 'zhihuishu.com/stuExamWeb.html#/webExamList/doexamination'],
				['作业考试列表', 'zhihuishu.com/stuExamWeb.html#/webExamList\\?'],
				['新形态课程作业页面', 'smartcourseexam.zhihuishu.com/ReviewExam'],
				['新形态课程-掌握提升页面', 'studentexamcomh5.zhihuishu.com/studentReviewTestOrExam'],
				['新形态课程-AI助教掌握度', 'fusioncourseh5.zhihuishu.com/exam'],
				['新形态课程-新AI助教掌握度', 'studywisdomh5.zhihuishu.com/exam'],
				// ========== 新AI学伴掌握度 ==========
				['新形态课程-新AI学伴掌握度', 'wisdom-mooc.zhihuishu.com/exam'],
				['新形态课程-新AI学伴掌握度首页', 'wisdom-mooc.zhihuishu.com/study/analysis'],
				['新形态课程-考试界面', 'examloop.zhihuishu.com/exam'],
				['校内课作业页面', 'zhihuishu.com/atHomeworkExam/stu/homeworkQ/exerciseList'],
				['校内课考试页面', 'zhihuishu.com/atHomeworkExam/stu/examQ/examexercise'],
				['AI教学中心-作业任务页面', '/stu-hike/stuHomeworkDo'],
				['AI教学中心-题目作业', '/stu/answer-homework'],
				['AI教学中心-考试页面', '/stu-exam/answer-exam']
			],
			namespace: zhsWorkNamespace,
			configs: workCenterConfigs,
			oncomplete() {
				// 迁移旧命名空间配置
				migrateZhsWorkConfigs();
				// 置顶设置中心
				BackgroundProject.scripts.render.methods.pin(this);

				if (location.href.includes('wisdom-mooc.zhihuishu.com/study/analysis')) {
					return $message.info({ content: '请手动进入掌握度进行自动答题。', duration: 10 });
				}
			}
		}),
		'gxk-study': new Script({
			name: '🖥️ 共享课-学习脚本',
			hideInPanel: true,
			matches: [
				['共享课学习页面', 'studyvideoh5.zhihuishu.com'],
				['新共享课学习页面', 'studyplush5.zhihuishu.com'],
				['新版AI课页面', 'fusioncourseh5.zhihuishu.com/stuStudy'],
				['2025-9月新智慧共享课学习页面', 'studywisdomh5.zhihuishu.com/study/index']
			],
			namespace: zhsStudyNamespace,
			configs: {
				/** 学习记录 []  */
				studyRecord: {
					defaultValue: [] as {
						/** 学习日期 */
						date: number;
						courses: {
							/** 课程名 */
							name: string;
							/** 学习时间 */
							time: number;
						}[];
					}[],
					extra: {
						appConfigSync: false
					}
				},
				stopTime,
				restudy: restudy,
				volume: volume,
				definition: definition,
				playbackRate: studyPlaybackRate
			},

			methods() {
				return {
					/**
					 * 增加学习时间
					 * @param courseName 课程名
					 * @param val 增加的时间
					 */
					increaseStudyTime: (courseName: string, val: number) => {
						const records = this.cfg.studyRecord;
						// 查找是否存在今天的记录
						const record = records.find(
							(r) => new Date(r.date).toLocaleDateString() === new Date().toLocaleDateString()
						);
						let courses: {
							name: string;
							time: number;
						}[] = [];
						if (record) {
							courses = record.courses;
						} else {
							records.push({ date: Date.now(), courses: courses });
						}

						// 查找是否存在课程记录
						const course = courses.find((c) => c.name === courseName);
						if (course) {
							// 存在则累加时间
							course.time = course.time + val;
							// 历史遗留问题，之前的倍速没有转换为数字，导致可能显示为字符串
							if (typeof course.time === 'string') {
								course.time = parseFloat(course.time);
							}
						} else {
							// 不存在则新建
							courses.push({ name: courseName, time: 0 });
						}

						this.cfg.studyRecord = records;
					}
				};
			},
			onactive() {
				// 重置时间
				this.cfg.stopTime = '0';
				if (this.cfg.playbackRate) {
					// 转换为数字
					this.cfg.playbackRate = parseFloat(this.cfg.playbackRate.toString());
				}

				state.loading_msg = $message.info({ content: '等待视频加载中...，如果加载卡顿请刷新界面。', duration: 60 });
			},
			async oncomplete() {
				state.loading_msg?.remove();
				// 迁移旧命名空间下的用户配置到统一的 zhs.study 命名空间（幂等，可安全重复调用）
				migrateZhsStudyConfigs();

				const type = location.href.includes('fusioncourseh5')
					? 'AI课程'
					: location.href.includes('studyplush5')
					? '新共享课'
					: location.href.includes('studywisdomh5')
					? '新智慧共享课'
					: '共享课';

				const ProcessorConstructor = location.href.includes('fusioncourseh5')
					? FusionCourseH5
					: location.href.includes('studyplush5') || location.href.includes('studywisdomh5')
					? StudyPlusH5
					: StudyVideoH5;

				const processor = new ProcessorConstructor();

				// 10秒后还没加载出来，则结束
				setTimeout(() => {
					if (processor.hasJob() === false) {
						finishAlert();
					}
				}, 10 * 1000);

				const waitForVideoJob = () => {
					return new Promise<void>((resolve, reject) => {
						if (processor.hasJob()) {
							resolve();
						} else {
							setTimeout(() => {
								resolve(waitForVideoJob());
							}, 200);
						}
					});
				};

				await waitForVideoJob();

				// 初始化处理器
				await processor.init();

				// 监听定时停止
				this.onConfigChange('stopTime', (stopTime) => {
					if (stopTime === '0') {
						$message.info({ content: '定时停止已关闭' });
					} else {
						autoStop(stopTime);
					}
				});

				// 监听音量
				this.onConfigChange('volume', (curr) => {
					state.study.currentMedia && (state.study.currentMedia.volume = curr);
				});

				// 监听速度
				this.onConfigChange('playbackRate', (curr) => {
					if (typeof curr === 'string') {
						this.cfg.playbackRate = parseFloat(curr);
					}
					processor.switchPlaybackRate(curr);
				});

				// 监听清晰度
				this.onConfigChange('definition', (curr) => {
					processor.switchLine(curr);
				});

				// 循环记录学习时间
				const recordStudyTimeLoop = () => {
					this.methods.increaseStudyTime(processor.getCourseName(), this.cfg.playbackRate);
					setTimeout(recordStudyTimeLoop, 1000);
				};

				// 检测是否需要学前必读
				closeDialogRead();
				// 循环记录学习时间
				recordStudyTimeLoop();
				// 自动暂停任务
				autoStop(this.cfg.stopTime);
				// 自动隐藏弹窗
				processor.hideDialog();
				// 自动过弹窗测验
				processor.handleTestDialog(processor.remotePage);

				setInterval(async () => {
					// 删除遮罩层
					$qsa('.v-modal,.mask').forEach((modal) => {
						modal.remove();
					});
					// 定时显示进度条，防止消失
					fixProcessBar();
				}, 3000);

				$message.info({ content: '3秒后开始学习', duration: 3 });

				const remotePage = processor.remotePage;

				const study = async () => {
					// 适配AI助教课程PPT跳过
					if (type === 'AI课程' && $qs('.preview-warp .doc-box,.preview-warp .ppt-box')) {
						$message.info({ content: '检测到PPT资源，即将跳过...' });
						await $.sleep(2000);
						return;
					}

					const media = await waitForMedia({ timeout: 30 * 1000 });
					media.pause();

					const current_handle = processor.getCurrentHandel();
					// 获取当前视频进度
					const percent = parseInt(current_handle?.querySelector('.progress-num')?.textContent?.split('%')[0] || '');

					const completed = !!current_handle?.querySelector('.time_icofinish') || percent >= 100;

					if (completed && !this.cfg.restudy) {
						const { next } = await new Promise<{ next: boolean }>((resolve) => {
							const timeout = setTimeout(() => {
								modal?.remove();
								resolve({ next: true });
							}, 5 * 1000);
							const modal = $modal.confirm({
								content: '当前视频已播放完毕，重新播放还是智能跳转下一节？',
								cancelButtonText: '重新播放',
								confirmButtonText: '自动跳转（5s）',
								onClose: () => resolve({ next: true }),
								onConfirm: () => resolve({ next: true }),
								onCancel() {
									clearTimeout(timeout);
									resolve({ next: false });
								}
							});
						});
						if (next) {
							return;
						}
					}

					await watch(
						processor,
						{
							volume: this.cfg.volume,
							playbackRate: this.cfg.playbackRate,
							definition: this.cfg.definition,
							targetVideoTime: !completed && percent > 0 ? media.duration * ((percent - 1) / 100) : 0
						},
						{
							onreplay() {
								study();
							}
						}
					);
				};
				// 当页面初始化时无需切换下一个视频，直接播放当前的。

				const loop = async () => {
					if (state.study.stop === false) {
						const item = processor.getNext({ restudy: this.cfg.restudy });
						if (item) {
							try {
								$msgwc.info('即将学习：' + processor.getChapterName(item));

								await $.sleep(3000);
								// 最小化脚本窗口
								RenderScript.methods.minimizeToEdge();
								// 点击侧边栏任务
								if (remotePage) {
									if (type === '新共享课') {
										await remotePage.click('.title-box');
										await $.sleep(200);
									}
									await remotePage.click(item);
									await $.sleep(1000);
								} else {
									item.click();
								}

								await study();
								await loop();
							} catch (e) {
								$msgwc.error(String(e));
							}
						} else {
							finishAlert();
						}
					} else {
						const msg = '检测到当前视频全部播放完毕，如果还有未完成的视频请刷新重试，或者打开复习模式。';
						$message.warn({ content: msg });
						CommonProject.scripts.settings.methods.notificationBySetting(msg, {
							duration: 0,
							extraTitle: '知道智慧树学习脚本'
						});
					}
				};

				setTimeout(() => {
					study()
						.then(() => {
							loop();
						})
						.catch((err) => $msgwc.error(String(err)));
				}, 3000);
			}
		}),
		'gxk-work': new Script({
			name: '✍️ 共享课-作业考试脚本',
			hideInPanel: true,
			matches: [
				['共享课作业页面', 'zhihuishu.com/stuExamWeb.html#/webExamList/dohomework'],
				['共享课考试页面', 'zhihuishu.com/stuExamWeb.html#/webExamList/doexamination'],
				['作业考试列表', 'zhihuishu.com/stuExamWeb.html#/webExamList\\?']
			],
			namespace: zhsWorkNamespace,
			configs: {
				workDelay: {
					label: '作业答题开始时间延迟（秒）',
					defaultValue: 3,
					attrs: { type: 'number', min: 1, step: 1, max: 10 }
				},
				readNotes: {
					defaultValue: false
				}
			},
			methods() {
				async function getWorkInfo(remotePage: RemotePage) {
					const isExam = location.href.includes('doexamination');
					let url = '';
					if (isExam) {
						url = '/taurusExam/gateway/t/v1/student/doExam';
					} else {
						url = '/studentExam/gateway/t/v1/student/doHomework';
					}
					return JSON.parse((await remotePage.waitForResponse(url)).body);
				}

				return {
					getWorkInfo: getWorkInfo,
					work: async () => {
						// 检查是否为软件环境
						const remotePage = await BackgroundProject.scripts.dev.methods.getRemotePlaywrightCurrentPage();
						// 检查是否为软件环境
						if (!remotePage) {
							return $playwright.showError();
						}

						// 等待试卷加载
						const isExam = location.href.includes('doexamination');
						const isWork = location.href.includes('dohomework');

						if (isExam || isWork) {
							const workInfo = await getWorkInfo(remotePage);

							// 移动到边缘
							RenderScript.methods.minimizeToEdge();
							BackgroundProject.scripts.render.methods.normal();
							// 固定脚本
							BackgroundProject.scripts.render.methods.pin(this);

							// 阅读须知
							if (this.cfg.readNotes === false) {
								const notes = $ui.notes(gxk_read_notes).outerHTML;
								const start = await new Promise<boolean>((resolve, reject) => {
									$modal.confirm({
										title: isExam ? '脚本考前须知' : '脚本作业须知',
										content: notes,
										confirmButtonText: '我已知晓，开始自动答题',
										cancelButtonText: '取消答题',
										maskCloseable: false,
										onConfirm: () => {
											this.cfg.readNotes = true;
											resolve(true);
										},
										onCancel() {
											resolve(false);
										}
									});
								});
								if (!start) {
									$message.info({ content: '已取消答题，如需答题请刷新页面重新开始。' });
									return;
								}
							}

							setTimeout(() => {
								$message.info({ content: `开始${isExam ? '考试' : '作业'}` });
								commonWork({
									mount_script: ZHSProject.scripts['work-center'],
									workerProvider: (opts) => gxkWorkAndExam(workInfo, opts),
									start_delay_seconds: this.cfg.workDelay ?? 3
								});
							}, 1000);
						} else {
							$message.info({ content: '📢 请手动进入作业/考试，如果未开始答题，请尝试刷新页面。', duration: 0 });

							BackgroundProject.scripts.render.methods.pin(this);
						}
					}
				};
			},
			async onactive() {
				this.methods.work();
				/**
				 * 当页面从作业考试列表跳转到作业考试页面时，触发的是onhistorychange事件，而不是oncomplete事件。
				 */
				this.on('historychange', () => {
					this.methods.work();
				});
			}
		}),
		'smart-study': new Script({
			name: '🖥️ 新形态课程-学习脚本',
			hideInPanel: true,
			matches: [
				['新形态课程学习页面', 'smartcoursestudent.zhihuishu.com/learnPage'],
				['新形态课程新域名学习页面', 'ai-smart-course-student-pro.zhihuishu.com/learnPage'],
				['新形态课程首页', 'smartcoursestudent.zhihuishu.com/singleCourse'],
				['新形态课程新域名课程首页', 'ai-smart-course-student-pro.zhihuishu.com/singleCourse']
			],
			namespace: zhsStudyNamespace,
			configs: {
				switchMode,
				restudy: restudy,
				volume: volume,
				definition: definition,
				playbackRate: studyPlaybackRate
			},
			oncomplete() {
				// 迁移旧命名空间下的用户配置到统一的 zhs.study 命名空间（幂等，可安全重复调用）
				migrateZhsStudyConfigs();
				this.methods.start();
			},
			onhistorychange(type, ...args) {
				if (type === 'push') {
					this.methods.start();
				}
			},
			methods() {
				return {
					start: async () => {
						if (location.href.includes('singleCourse')) {
							$message.info({ content: '请点击任意章节开始进行自动学习', duration: 60 });
							return;
						}
						const processor = new StudyVideoH5();

						const getInfos = () => $qsa('.section-item-collapse-info');
						const getChapterName = () =>
							($qs('.point-title-text')?.textContent || '未知章节') +
							'-' +
							($qs('[class*="card-container"].active .video-title')?.textContent || '未知小节');

						// 需点击的任务点，其他是是外部链接或者未知任务点
						const include_jobs = ['video', 'book', /** 一般是PPT */ 'other', /** 一般是文档 */ 'text'];

						const getNextJob = () => {
							const cards = $qsa('[class*="card-container"]');

							// 如果没有正在选中的章节，证明第一个就是外链模式，此时默认点击第一个
							if (cards.some((card) => card.classList.contains('active')) === false) {
								return cards[0];
							}

							let target_el;
							const start_index = cards.findIndex((c) => c.classList.contains('active')) || 0;
							for (let index = start_index + 1; index < cards.length; index++) {
								const card = cards[index];

								// 智能模式下跳过章内选学资源
								if (this.cfg.switchMode === 'job') {
									const section = card.closest('.resources-section');
									if (section?.querySelector('.resources-detail-title')?.textContent?.includes('选学')) {
										continue;
									}
								}

								if (this.cfg.restudy) {
									target_el = card;
									break;
								} else {
									if (card.querySelector('.finished-icon')?.textContent?.includes('已完成')) {
										continue;
									}
									target_el = card;
									break;
								}
							}
							return target_el;
						};
						const getNext = () => {
							const infos = getInfos();

							const works: { info: HTMLElement; progress: number; total: number }[] = [];

							for (let index = 0; index < infos.length; index++) {
								const info = infos[index];
								const text = info.querySelector('.collapse-info-progress .progress-text')?.textContent || '';

								if (this.cfg.switchMode === 'all') {
									works.push({
										info,
										progress: 0,
										total: 1
									});
								} else {
									const [progress, total] = text
										.replace('必学', '')
										.trim()
										.split('/')
										.map((s) => parseInt(s));
									if (progress < total) {
										works.push({ progress, total, info });
									}
								}
							}
							let start = false;
							for (let index = 0; index < works.length; index++) {
								const work = works[index];
								if (start) {
									if (work.progress < work.total) {
										return works[index].info;
									}
								}
								if (work.info.classList.contains('active')) {
									if (this.cfg.switchMode === 'all') {
										return works[index + 1].info;
									} else {
										start = true;
									}
								}
							}
							return works[0]?.info;
						};

						// 监听音量
						this.onConfigChange('volume', (curr) => {
							state.study.currentMedia && (state.study.currentMedia.volume = curr);
						});

						// 监听速度
						this.onConfigChange('playbackRate', (curr) => {
							if (typeof curr === 'string') {
								this.cfg.playbackRate = parseFloat(curr);
							}
							processor.switchPlaybackRate(curr);
						});

						// 监听清晰度
						this.onConfigChange('definition', (curr) => {
							processor.switchLine(curr);
						});

						const doWork = async () => {
							await $.sleep(5 * 1000);

							const next = async () => {
								const nextJob = getNextJob();

								if (nextJob) {
									const nextJobTitle = nextJob.querySelector('.common-text') as HTMLElement;

									if (include_jobs.some((job) => nextJob.querySelector('.icon-box')?.classList.contains(job))) {
										nextJobTitle.click();
										await doWork();
									}
									// 链接任务
									else {
										/**
										 * 链接任务点不会自动取消 active 样式，导致无法获取下一个任务点
										 * 这里手动移除 active 样式，避免影响获取下一个任务点
										 */
										document
											.querySelectorAll('[class*="card-container"].active')
											.forEach((el) => el.classList.remove('active'));

										// 链接任务点不会自动附加 active 样式，这里手动添加
										nextJob?.classList.add('active');

										await $.sleep(1000);

										const _open = $gm.unsafeWindow.open;
										$gm.unsafeWindow.open = () => null;
										nextJobTitle.click();

										const msg = '链接任务完成，即将自动下一节！';
										$message.info(msg);
										setTimeout(async () => {
											$gm.unsafeWindow.open = _open;
											// 直接下一个
											await next();
										}, 3000);
									}
									return;
								}

								const nextEl = getNext();
								if (nextEl) {
									nextEl.click();
								} else {
									finishAlert();
								}
							};

							try {
								const wrapper = $qs('.video-player-wrapper');
								if (!wrapper || wrapper.style.display === 'none') {
									throw new Error('视频加载失败');
								}
								await waitForMedia({
									timeout: 5 * 1000,
									filter: (m) => m.src.length !== 0
								});
							} catch {
								const msg = '未找到学习视频，即将自动下一节！';
								$message.warn(msg);
								$console.warn(msg);
								await $.sleep(3000);
								await next();
								return;
							}

							const set = async () => {
								// 上面操作会导致元素刷新，这里重新获取视频
								try {
									// 设置清晰度
									await processor.switchLine(this.cfg.definition || 'line1bq');
									await $.sleep(1000);
									// 设置播放速度
									await processor.switchPlaybackRate(this.cfg.playbackRate);
									await $.sleep(1000);
									const media = await waitForMedia({ timeout: 5 * 1000, filter: (m) => m.src.length !== 0 });
									await $.sleep(1000);
									state.study.currentMedia = media;
									if (media) {
										// 如果已经播放完了，则重置视频进度
										media.currentTime = 1;
										// 音量
										media.volume = this.cfg.volume;
									}
									return state.study.currentMedia;
								} catch (e) {
									$console.log('视频加载失败，请尝试刷新页面！：' + e);
									$message.error({ content: '视频加载失败，请尝试刷新页面！：' + e, duration: 0 });
								}
							};

							const video = await set();
							if (!video) {
								return;
							}

							playMedia(() => video?.play()).then(() => {
								const cn = getChapterName();
								$message.info({ content: '正在学习：' + cn });
								$console.log('正在学习：' + cn);
							});

							video.onpause = async () => {
								if (!video?.ended && state.study.stop === false) {
									await $.sleep(1000);
									video?.play();
								}
							};

							video.onended = async () => {
								$message.info({ content: '即将自动跳转下一节' });
								await $.sleep(3000);

								await next();
							};
						};

						doWork();
					}
				};
			}
		}),
		'smart-work': new Script({
			name: '✍️ 新形态课程-作业/考试/掌握度脚本',
			hideInPanel: true,
			matches: [
				['新形态课程作业页面', 'smartcourseexam.zhihuishu.com/ReviewExam'],
				['新形态课程-掌握提升页面', 'studentexamcomh5.zhihuishu.com/studentReviewTestOrExam'],
				['新形态课程-AI助教掌握度', 'fusioncourseh5.zhihuishu.com/exam'],
				['新形态课程-新AI助教掌握度', 'studywisdomh5.zhihuishu.com/exam'],
				['新形态课程-新AI学伴掌握度', 'wisdom-mooc.zhihuishu.com/exam']
			],
			namespace: zhsWorkNamespace,
			configs: {
				workDelay: {
					label: '作业答题开始时间延迟（秒）',
					defaultValue: 3,
					attrs: { type: 'number', min: 1, step: 1, max: 10 }
				}
			},
			methods() {
				return {
					start: async () => {
						// 检查是否为软件环境
						let remotePage: RemotePage | undefined;
						// 掌握度
						const remote_not_required = remote_not_required_pages.some((domain) => location.href.includes(domain));

						remote_not_required ? await waitForElement('.exam-item') : await waitForElement('.questionContent');

						if (remote_not_required) {
							// 这几个页面不需要软件辅助
						} else {
							remotePage = await BackgroundProject.scripts.dev.methods.getRemotePlaywrightCurrentPage();
							// 检查是否为软件环境
							if (!remotePage) {
								return $playwright.showError();
							}
							// 移动到左上角
							RenderScript.methods.minimizeToEdge();
							$message.warn({ content: '答题完毕之前请勿操作页面！', duration: 0 });
						}

						commonWork({
							mount_script: ZHSProject.scripts['work-center'],
							workerProvider: (opts) => {
								if (remote_not_required) {
									return fusioncourseWork(remotePage, opts);
								} else {
									return smartWork(remotePage, opts);
								}
							},
							start_delay_seconds: this.cfg.workDelay ?? 3
						});
					}
				};
			},
			oncomplete() {
				this.methods.start();
			},
			onhistorychanged(type, ...args) {
				if (type === 'pushed') {
					this.methods.start();
				}
			}
		}),
		'smart-exam': new Script({
			name: '✍️ 新形态课程-考试脚本',
			hideInPanel: true,
			matches: [['新形态课程-考试界面', 'examloop.zhihuishu.com/exam']],
			namespace: zhsWorkNamespace,
			configs: {} as any,
			methods() {
				return {
					start: async () => {
						// 检查是否为软件环境
						BackgroundProject.scripts.render.methods.pin(this);
						await waitForElement('.question-area-content');

						// 考完后的试卷预览
						if ($qs('[mode="REVIEW_MODE"]')) {
							$message.info('当前试卷状态已完成、脚本将停止运行。');
							return;
						}

						commonWork({
							mount_script: ZHSProject.scripts['work-center'],
							workerProvider: (opts) => {
								return smartExam(undefined, opts);
							}
						});
					}
				};
			},
			oncomplete() {
				// 迁移旧命名空间下的用户配置到统一的 zhs.work 命名空间（幂等，可安全重复调用）
				migrateZhsWorkConfigs();
				this.methods.start();
			}
		}),
		'xnk-study': new Script({
			name: '🖥️ 校内课（翻转课）-学习脚本',
			hideInPanel: true,
			matches: [['校内课学习页面', 'zhihuishu.com/aidedteaching/sourceLearning']],
			namespace: zhsStudyNamespace,
			configs: {
				restudy: restudy,
				volume: volume
			},
			oncomplete() {
				// 迁移旧命名空间下的用户配置到统一的 zhs.study 命名空间（幂等，可安全重复调用）
				migrateZhsStudyConfigs();

				const finish = () => {
					$modal.alert({
						content: '检测到当前视频全部播放完毕，如果还有未完成的视频请刷新重试，或者打开复习模式。'
					});
					CommonProject.scripts.settings.methods.notificationBySetting(
						'检测到当前视频全部播放完毕，如果还有未完成的视频请刷新重试，或者打开复习模式。',
						{ duration: 0, extraTitle: '知道智慧树学习脚本' }
					);
				};

				// 监听音量
				this.onConfigChange('volume', (curr) => {
					state.study.currentMedia && (state.study.currentMedia.volume = curr);
				});

				const nextElement = () => {
					const list = $qsa('.file-item');

					let passActive = false;
					for (let index = 0; index < list.length; index++) {
						const item = list[index];
						const finish = !!item.querySelector('.icon-finish');
						// 判断是否需要学习
						const needsStudy = !finish || (finish && this.cfg.restudy);

						if (item.classList.contains('active')) {
							if (needsStudy) {
								return list[index + 1];
							} else {
								passActive = true;
							}
						}

						if (passActive && needsStudy) {
							return item;
						}
					}
				};

				const interval = setInterval(async () => {
					/** 查找任务 */
					const next = nextElement();

					if (next) {
						clearInterval(interval);

						if ($qs('#mediaPlayer')) {
							$qs('.file-item.active')?.scrollIntoView();
							const name = next.querySelector('#sourceTit')?.textContent || '未知视频';
							$message.info('正在学习：' + name);
							watchXnk({ volume: this.cfg.volume }, () => {
								$message.info('视频完成播放，正在自动跳转下一节！');
								setTimeout(() => {
									/** 下一章 */
									const next = nextElement();
									if (next) next.click();
								}, 3000);
							});
						} else {
							setTimeout(() => {
								const msg = '未找到学习视频，即将自动下一节！';
								$message.warn(msg);
								$console.warn(msg);
								/** 下一章 */
								const next = nextElement();
								if (next) next.click();
							}, 3000);
						}
					}
				}, 1000);

				setTimeout(() => {
					if (!nextElement()) {
						finish();
						clearInterval(interval);
					}
				}, 10 * 1000);
			}
		}),
		'xnk-work': new Script({
			name: '✍️ 校内课-作业考试脚本',
			hideInPanel: true,
			matches: [
				['校内课作业页面', 'zhihuishu.com/atHomeworkExam/stu/homeworkQ/exerciseList'],
				['校内课考试页面', 'zhihuishu.com/atHomeworkExam/stu/examQ/examexercise']
			],
			namespace: zhsWorkNamespace,
			configs: {},
			onhistorychanged(type) {
				if (type === 'pushed') {
					this.oncomplete?.();
				}
			},
			async oncomplete() {
				// 迁移旧命名空间下的用户配置到统一的 zhs.work 命名空间（幂等，可安全重复调用）
				migrateZhsWorkConfigs();
				commonWork({
					mount_script: ZHSProject.scripts['work-center'],
					workerProvider: xnkWork
				});
			}
		}),
		'wisdom-study': new Script({
			name: '🖥️ 新智慧学习-学习脚本',
			hideInPanel: true,
			matches: [['2025-12月新智慧学习页面', 'wisdom-mooc.zhihuishu.com/study/index']],
			namespace: zhsStudyNamespace,
			configs: {
				restudy: restudy,
				skipStudyTimeWarnDialog,
				reloadWhenError,
				volume: volume,
				definition: definition,
				playbackRate: studyPlaybackRate
			},
			async oncomplete() {
				// 迁移旧命名空间下的用户配置到统一的 zhs.study 命名空间（幂等，可安全重复调用）
				migrateZhsStudyConfigs();
				const processor = new WishdomH5();

				// // 点击显示进度条，否则无法进行倍速，清晰度等操作
				// const showControlBar = async () => {
				// 	await processor.remotePage?.hover('.videoArea');
				// 	await processor.remotePage?.click('.videoArea', { button: 'middle' });
				// 	await processor.remotePage?.hover('.speedBox');
				// 	// 需要点击一下屏幕中心，否则视频控制菜单无法正常弹出
				// 	await processor.remotePage?.click('.speedBox', { button: 'middle' });
				// };

				// 监听音量
				this.onConfigChange('volume', (curr) => {
					state.study.currentMedia && (state.study.currentMedia.volume = curr);
				});

				// 监听速度
				this.onConfigChange('playbackRate', async (curr) => {
					if (typeof curr === 'string') {
						this.cfg.playbackRate = parseFloat(curr);
					}
					fixProcessBar();
					processor.switchPlaybackRate(curr);
				});

				// 监听清晰度
				this.onConfigChange('definition', async (curr) => {
					fixProcessBar();
					processor.switchLine(curr);
				});

				const next = async () => {
					const hidden = $qs('.chapter-wrapper.hidden');
					if (hidden) {
						if (processor.remotePage) {
							await processor.remotePage.click('.collapse-box');
						} else {
							await hidden.click();
						}
					}

					// 全部章节下拉展开
					$qsa('.el-collapse-item__wrap').forEach((e) => (e.style.display = ''));
					await $.sleep(200);

					const nextJob = processor.getNext({ restudy: this.cfg.restudy });
					if (nextJob) {
						if (!this.cfg.skipStudyTimeWarnDialog && hasStudyTimeWarnDialog()) {
							$message.warn({
								content:
									'检测到习惯分弹窗，当天学习时间已满，如需继续学习，请手动关闭后，刷新页面重新运行脚本！（如想强制学习请前往脚本设置忽略弹窗）',
								duration: 0
							});
							return;
						} else {
							await closeStudyTimeWarnDialog();
						}
						await waitForMasteryLevelDialogClose();
						// 展开章节
						await processor.remotePage?.click(nextJob);
						nextJob.scrollIntoView({ behavior: 'smooth', block: 'center' });
						doWork();
					} else {
						finishAlert();
					}
				};

				// 实时检测关闭掌握度页面
				const closeMasteryLevelDialog = () => {
					return new Promise<void>((resolve, reject) => {
						const check = () => {
							if ($qs('.masterylevel-body')) {
								processor.remotePage?.click('.header-box .close-box');
								$message.info('掌握度页面已关闭，即将继续学习！');
							}
							setTimeout(check, 3000);
						};
						check();
					});
				};

				const hasStudyTimeWarnDialog = () => {
					return !!$qsa('.el-overlay .content').find((el) => el.textContent?.includes('保持良好的学习习惯'));
				};

				const closeStudyTimeWarnDialog = () => {
					return new Promise<void>((resolve, reject) => {
						const interval = setInterval(() => {
							const dialog = $qsa('.el-overlay').find((el) => el.textContent?.includes('保持良好的学习习惯'));
							if (dialog) {
								const btn = dialog.querySelector('.el-dialog__header img');
								if (btn) processor.remotePage?.click(btn);
								clearInterval(interval);
								resolve();
							}
						}, 1000);

						// 3秒后自动结束
						setTimeout(() => {
							clearInterval(interval);
							resolve();
						}, 3 * 1000);
					});
				};

				const waitForMasteryLevelDialogClose = async () => {
					return new Promise<void>((resolve, reject) => {
						const check = () => {
							if (!$qs('.masterylevel-body')) {
								resolve();
							} else {
								setTimeout(check, 200);
							}
						};
						check();
					});
				};

				const waitForLoad = () => {
					return new Promise<void>((resolve, reject) => {
						const check = () => {
							if ($qs('.video-play')) {
								resolve();
							} else {
								setTimeout(check, 1000);
							}
						};
						check();
					});
				};

				await waitForLoad();
				await $.sleep(1000);
				closeMasteryLevelDialog();
				// 自动隐藏弹窗
				await processor.hideDialog();
				// 初始化处理器
				await processor.init();
				// 自动过弹窗测验
				processor.handleTestDialog(processor.remotePage);

				setInterval(() => {
					// 定时显示进度条，防止消失
					fixProcessBar();
				}, 200);

				$message.success({ content: '即将开始自动学习！' });

				const reload = async (e: any) => {
					$console.error(e);
					if (this.cfg.reloadWhenError) {
						const msg = '视频加载失败，即将刷新页面。';
						const reload_count = await $store.getTab('reload-count');
						if (reload_count && reload_count > 3) {
							const msg = '视频加载失败/黑屏导致重新加载页面次数超过3次，请尝试关闭页面重新打开，或者检查网络连接！';
							await $store.setTab('reload-count', 0);
							$message.error({ content: msg, duration: 0 });
							$console.log(msg);
							CommonProject.scripts.settings.methods.notificationBySetting(msg, {
								duration: 0,
								extraTitle: '知道智慧树学习脚本'
							});
							return;
						}
						await $store.setTab('reload-count', (reload_count ?? 0) + 1);
						$message.error(msg);
						$console.log(msg);
						setTimeout(() => {
							location.reload();
						}, 3000);
					} else {
						const msg = '视频加载失败，即将跳过。';
						$message.error(msg);
						$console.log(msg);
						next();
					}
				};

				const doWork = async () => {
					await waitForCaptcha();
					await processor.waitForDialogClosed();
					// 自动隐藏弹窗
					await processor.hideDialog();

					const set = async () => {
						// 上面操作会导致元素刷新，这里重新获取视频
						try {
							await $.sleep(1000);
							// 设置清晰度
							await processor.switchLine(this.cfg.definition || 'line1bq');
							await $.sleep(1000);
							// 设置播放速度
							await processor.switchPlaybackRate(this.cfg.playbackRate);
							await $.sleep(1000);
							const media = await waitForMedia({ timeout: 5 * 1000, filter: (m) => m.src.length !== 0 });
							await $.sleep(1000);
							state.study.currentMedia = media;
							if (media) {
								// 如果已经播放完了，则重置视频进度
								media.currentTime = 1;
								// 音量
								media.volume = this.cfg.volume;
							}
							return state.study.currentMedia;
						} catch (e) {
							reload(e);
						}
					};

					// 部分用户视频加载很慢，这里等待一下
					try {
						const media = await waitForMedia({
							timeout: 10 * 1000,
							filter: (m) => m.src.length !== 0
						});
						media.pause();
						// 固定进度条便于下方点击音量等按钮
						fixProcessBar();
					} catch (e) {
						reload(e);
						return;
					}

					await waitForCaptcha();
					await processor.waitForDialogClosed();
					// 自动隐藏弹窗
					await processor.hideDialog();
					const video = await set();
					if (!video) {
						return;
					}

					// 如果视频元素无法访问，证明已经切换了视频
					const videoCheckInterval = setInterval(async () => {
						if (!video?.isConnected) {
							clearInterval(videoCheckInterval);
							$message.info({ content: '检测到视频切换中...' });
							/**
							 * 元素无法访问证明用户切换视频了
							 * 所以不往下播放视频，而是重新播放用户当前选中的视频
							 */
							doWork();
						}
					}, 3000);

					$message.info('开始播放');
					playMedia(() => video?.play()).then(() => {
						const current = $qs('.chapter-item.current , .chapter-content-second.current');
						const cn = current ? processor.getChapterName(current) : '未知章节';
						$message.info({ content: '正在学习：' + cn });
						$console.log('正在学习：' + cn);
					});

					video.onpause = async () => {
						if (!video?.isConnected) return;
						if (!video?.ended && state.study.stop === false) {
							await $.sleep(1000);
							video?.play();
						}
					};

					video.onended = async () => {
						if (!video?.isConnected) return;
						$message.info('即将自动跳转下一节');
						$console.info('即将自动跳转下一节');
						clearInterval(videoCheckInterval);
						await $.sleep(3000);
						await next();
					};
				};

				doWork();
			}
		}),
		hike: new Script({
			name: '🖥️ 教学空间-AI智慧课程-学习脚本',
			hideInPanel: true,
			matches: [
				['学习首页', 'hike-teaching-center.polymas.com/stu-hike/agent-course-hike/ai-course-center'],
				['学习页面', 'tools-hike/studentStudyResource']
			],
			namespace: zhsStudyNamespace,
			configs: {
				restudy: restudy,
				reloadWhenError,
				volume: volume,
				definition: definition,
				playbackRate: studyPlaybackRate
			},
			async oncomplete(...args) {
				// 迁移旧命名空间下的用户配置到统一的 zhs.study 命名空间（幂等，可安全重复调用）
				migrateZhsStudyConfigs();
				if (location.href.includes('stu-hike/agent-course-hike/ai-course-center')) {
					$message.info({ content: '请手动进入视频、作业、考试页面，脚本会自动运行。', duration: 60 });
					return;
				}
				const processor = new Hike();
				// 监听音量
				this.onConfigChange('volume', (curr) => {
					state.study.currentMedia && (state.study.currentMedia.volume = curr);
				});

				// 监听速度
				this.onConfigChange('playbackRate', async (curr) => {
					if (typeof curr === 'string') {
						this.cfg.playbackRate = parseFloat(curr);
					}
					fixProcessBar();
					processor.switchPlaybackRate(curr);
				});

				// 监听清晰度
				this.onConfigChange('definition', async (curr) => {
					fixProcessBar();
					processor.switchLine(curr);
				});

				const getChapterName = () => $qs('.active-file')?.textContent?.trim() || '未知章节';

				const next = async () => {
					const nextJob = processor.getNext({ restudy: this.cfg.restudy });
					if (nextJob) {
						nextJob.click();
						await $.sleep(3000);
						doWork();
					} else {
						finishAlert();
					}
				};
				const waitForLoad = () => {
					return new Promise<void>((resolve, reject) => {
						const check = () => {
							if (processor.hasJob()) {
								resolve();
							} else {
								setTimeout(check, 1000);
							}
						};
						check();
					});
				};

				await waitForLoad();

				await $.sleep(3000);

				setInterval(() => {
					// 定时显示进度条，防止消失
					fixProcessBar();
				}, 1000);

				$message.success({ content: '即将开始自动学习！' });

				const reload = async (e: any) => {
					$console.error(e);
					if (this.cfg.reloadWhenError) {
						const msg = '视频加载失败，即将刷新页面。';
						const reload_count = await $store.getTab('reload-count');
						if (reload_count && reload_count > 3) {
							const msg = '视频加载失败/黑屏导致重新加载页面次数超过3次，请尝试关闭页面重新打开，或者检查网络连接！';
							await $store.setTab('reload-count', 0);
							$message.error({ content: msg, duration: 0 });
							$console.log(msg);
							CommonProject.scripts.settings.methods.notificationBySetting(msg, {
								duration: 0,
								extraTitle: '知道智慧树学习脚本'
							});
							return;
						}
						await $store.setTab('reload-count', (reload_count ?? 0) + 1);
						$message.error(msg);
						$console.log(msg);
						setTimeout(() => {
							location.reload();
						}, 3000);
					} else {
						const msg = '视频加载失败，即将跳过。';
						$message.error(msg);
						$console.log(msg);
						next();
					}
				};

				const doWork = async () => {
					await waitForCaptcha();

					if (!$qs('.active-file')?.parentElement?.parentElement?.querySelector('.icon-movie')) {
						$message.warn('当前章节不支持学习，即将跳转下一节');
						await $.sleep(3000);
						await next();
						return;
					}

					const set = async () => {
						// 上面操作会导致元素刷新，这里重新获取视频
						try {
							// 设置清晰度
							await processor.switchLine(this.cfg.definition || 'line1bq');
							await $.sleep(1000);
							// 设置播放速度
							await processor.switchPlaybackRate(this.cfg.playbackRate);
							await $.sleep(1000);
							const media = await waitForMedia({ timeout: 5 * 1000, filter: (m) => m.src.length !== 0 });
							await $.sleep(1000);
							state.study.currentMedia = media;
							if (media) {
								// 如果已经播放完了，则重置视频进度
								media.currentTime = 1;
								// 音量
								media.volume = this.cfg.volume;
							}
							return state.study.currentMedia;
						} catch (e) {
							reload(e);
						}
					};

					$message.info('开始播放');
					// 部分用户视频加载很慢，这里等待一下
					try {
						const media = await waitForMedia({
							timeout: 10 * 1000,
							filter: (m) => m.src.length !== 0
						});
						media.pause();
						// 固定进度条便于下方点击音量等按钮
						fixProcessBar();
					} catch (e) {
						reload(e);
						return;
					}

					await waitForCaptcha();
					const video = await set();
					if (!video) {
						return;
					}

					// 如果视频元素无法访问，证明已经切换了视频
					const videoCheckInterval = setInterval(async () => {
						if (!video?.isConnected) {
							clearInterval(videoCheckInterval);
							$message.info({ content: '检测到视频切换中...' });
							/**
							 * 元素无法访问证明用户切换视频了
							 * 所以不往下播放视频，而是重新播放用户当前选中的视频
							 */
							doWork();
						}
					}, 3000);

					playMedia(() => video?.play()).then(() => {
						const cn = getChapterName();
						$message.info({ content: '正在学习：' + cn });
						$console.log('正在学习：' + cn);
					});

					video.onpause = async () => {
						if (!video?.isConnected) return;
						if (!video?.ended && state.study.stop === false) {
							await $.sleep(1000);
							video?.play();
						}
					};

					video.onended = async () => {
						if (!video?.isConnected) return;
						$message.info('即将自动跳转下一节');
						$console.info('即将自动跳转下一节');
						clearInterval(videoCheckInterval);
						await $.sleep(3000);
						await next();
					};
				};

				doWork();
			}
		}),
		hike_v2: new Script({
			name: '🖥️ 教学空间-AI智慧课程-学习脚本',
			hideInPanel: true,
			matches: [
				['学习首页', /polymas.com\/stu-hike\/agent-course-full\/.*\/stu\/(course-home|study)/],
				['学习页面', '/stu/study/resource-detail']
			],
			namespace: zhsStudyNamespace,
			configs: {
				hikePlaybackRate,
				restudy: restudy,
				reloadWhenError,
				volume: volume
			},
			oncomplete(...args) {
				this.onhistorychanged?.('pushed', ...args);
			},
			async onhistorychanged(type) {
				// 迁移旧命名空间下的用户配置到统一的 zhs.study 命名空间（幂等，可安全重复调用）
				migrateZhsStudyConfigs();
				if (type !== 'pushed') {
					return;
				}

				// 置顶当前脚本
				if (!location.href.includes('stu/study/resource-detail')) {
					$message.info({ content: '请手动进入视频、作业、考试页面，脚本会自动运行。', duration: 60 });
					return;
				}
				const processor = new HikeV2();
				// 监听音量
				this.onConfigChange('volume', (curr) => {
					state.study.currentMedia && (state.study.currentMedia.volume = curr);
				});

				const next = async () => {
					// 打开章节列表
					$qs('.drawer-panel')?.classList.add('active');
					await $.sleep(1000);

					const nextJob = processor.getNext({ restudy: this.cfg.restudy });
					if (nextJob) {
						nextJob.scrollIntoView({ behavior: 'smooth', block: 'center' });
						await $.sleep(1000);
						nextJob.click();
						await $.sleep(3000);
						doJob();
					} else {
						finishAlert();
					}
				};
				const waitForLoad = () => {
					return new Promise<void>((resolve, reject) => {
						const check = () => {
							if (processor.hasJob()) {
								resolve();
							} else {
								setTimeout(check, 1000);
							}
						};
						check();
					});
				};

				await waitForLoad();
				await $.sleep(3000);

				$msgwc.info('即将开始自动学习：' + processor.getChapterName());

				const reload = async (e: any) => {
					$console.error(e);
					if (this.cfg.reloadWhenError) {
						const msg = '视频加载失败，即将刷新页面。';
						const reload_count = await $store.getTab('reload-count');
						if (reload_count && reload_count > 3) {
							const msg = '视频加载失败/黑屏导致重新加载页面次数超过3次，请尝试关闭页面重新打开，或者检查网络连接！';
							await $store.setTab('reload-count', 0);
							$message.error({ content: msg, duration: 0 });
							$console.log(msg);
							CommonProject.scripts.settings.methods.notificationBySetting(msg, {
								duration: 0,
								extraTitle: '知道智慧树学习脚本'
							});
							return;
						}
						await $store.setTab('reload-count', (reload_count ?? 0) + 1);
						$message.error(msg);
						$console.log(msg);
						setTimeout(() => {
							location.reload();
						}, 3000);
					} else {
						const msg = '视频加载失败，即将跳过。';
						$message.error(msg);
						$console.log(msg);
						next();
					}
				};

				const doJob = async () => {
					await waitForCaptcha();

					const [isTopVideoJob, isIframeJob] = [$qs('.video-js'), $qs('iframe[src*="/online/preview"]')];

					if (!isTopVideoJob && !isIframeJob) {
						$message.warn('当前章节不支持学习，即将跳转下一节');
						await $.sleep(3000);
						await next();
						return;
					}

					if (isIframeJob) {
						const type = await waitFor(() => $store.get('hikev2_polymas_type'), {
							timeout_seconds: 10,
							timeout_message: '等待任务时长信息超时'
						});

						if (type === 'media') {
							try {
								const duration = await waitFor(() => $store.get('hikev2_polymas_video_duration'), {
									timeout_seconds: 10,
									timeout_message: '等待视频时长信息超时'
								});
								// 等待视频完成
								await Promise.race([
									$.sleep((parseFloat(duration || '3') + 3) * 1000),
									waitFor(() => $store.get('hikev2_polymas_video') === 'end')
								]);
								await waitFor(() => $store.get('hikev2_polymas_video') === 'end', {
									timeout_seconds: 10,
									timeout_message: '等待视频播放完成超时'
								});
							} catch (e) {
								// waitFor 超时现在会抛异常：播放状态信号可能丢失，不能直接卡住，提示后继续跳转下一节
								$message.warn('视频播放状态等待超时，直接跳转下一节（' + String(e) + '）');
							}
							await $.sleep(3000);
							$message.info('即将自动跳转下一节');
							// 再次点击右侧当前小节，更新完整状态，防止下一章被锁无法切换
							processor.getCurrentHandel()?.click();
						} else {
							await $.sleep(3000);
							$message.info('当前任务无视频任务、即将自动跳转下一节');
						}

						await $.sleep(3000);
						await next();
					} else if (isTopVideoJob) {
						const set = async () => {
							// 上面操作会导致元素刷新，这里重新获取视频
							try {
								await $.sleep(1000);
								const media = await waitForMedia({
									timeout: 5 * 1000,
									filter: (m) => m.src.length !== 0
								});
								await $.sleep(1000);
								state.study.currentMedia = media;
								if (media) {
									// 如果已经播放完了，则重置视频进度
									media.currentTime = 1;
									// 音量
									media.volume = this.cfg.volume;
								}
								return state.study.currentMedia;
							} catch (e) {
								reload(e);
							}
						};

						$message.info('开始播放');
						await waitForCaptcha();
						const video = await set();
						if (!video) {
							return;
						}
						const video_src = video.src;

						// 如果视频元素无法访问，证明已经切换了视频
						const videoCheckInterval = setInterval(async () => {
							if (!video?.isConnected || video.src !== video_src) {
								clearInterval(videoCheckInterval);
								$message.info({ content: '检测到视频切换中...' });
								/**
								 * 元素无法访问证明用户切换视频了
								 * 所以不往下播放视频，而是重新播放用户当前选中的视频
								 */
								doJob();
							}
						}, 3000);

						playMedia(() => video?.play()).then(() => {
							const cn = processor.getChapterName();
							$message.info({ content: '正在学习：' + cn });
							$console.log('正在学习：' + cn);
						});

						video.onpause = async () => {
							if (!video?.isConnected) return;
							if (!video?.ended && state.study.stop === false) {
								await $.sleep(1000);
								video?.play();
							}
						};

						video.onended = async () => {
							if (!video?.isConnected) return;
							$message.info('即将自动跳转下一节');
							clearInterval(videoCheckInterval);
							await $.sleep(3000);
							await next();
						};
					}
				};

				doJob();
			}
		}),
		hike_polymas_video: new Script({
			name: 'AI教学中心视频脚本',
			hideInPanel: true,
			matches: [['AI教学中心视频', '/resource/online/preview']],
			async oncomplete(...args) {
				// 确保字符串顺序和下方 [xxx] 解构顺序一致。
				const jobs = ['.pdf-preview', '.media-preview'];
				await waitForElement(jobs.join(', '));
				const [pdf, media] = jobs.map((j) => $qs(j));
				$store.set('hikev2_polymas_type', pdf ? 'pdf' : media ? 'media' : 'unknown');
				$store.set('hikev2_polymas_video', '');
				$store.set('hikev2_polymas_video_duration', '');

				const changePlaybackRate = async (val: string) => {
					const getRateMenu = () => $qs('.media-preview__rate-menu');
					if (getRateMenu() === null) {
						$qs('[title="切换倍速"]')?.click();
					}
					await $.sleep(1000);
					getRateMenu();
					if (getRateMenu() === null) {
						$message.warn('当前视频不支持倍速！');
						return;
					}
					const btn = $qsa('.media-preview__rate-menu [class="pl-button"]').find((el) =>
						el.textContent?.trim().includes(String(val))
					);
					btn?.click();
				};

				ZHSProject.scripts.hike_v2.onConfigChange('hikePlaybackRate', async (curr) => {
					changePlaybackRate(curr);
				});

				waitForMedia()
					.then(async (media) => {
						await watch(
							{
								switchLine() {},
								switchPlaybackRate() {},
								async waitForDialogClosed() {}
							},
							{ ...ZHSProject.scripts.hike_v2.cfg, playbackRate: 1 },
							{
								onplay() {
									$store.set('hikev2_polymas_video_duration', media.duration.toString());
									changePlaybackRate(ZHSProject.scripts.hike_v2.cfg.hikePlaybackRate);
								},
								onreplay() {
									location.reload();
								}
							}
						).catch((e) => $msgwc.error(String(e)));
						$msgwc.success('视频播放完毕！');
						$store.set('hikev2_polymas_video', 'end');
						$store.set('hikev2_polymas_video_duration', '');
					})
					.catch((e) => {
						$store.set('hike_polymas_video', 'end');
					});
			}
		}),
		'hike-work': new Script({
			matches: [['AI教学中心-作业任务页面', '/stu-hike/stuHomeworkDo']],
			name: '✍️ 教学空间-AI智慧课程-作业考试脚本',
			hideInPanel: true,
			namespace: zhsWorkNamespace,
			configs: {
				workDelay: {
					label: '作业答题开始时间延迟（秒）',
					defaultValue: 3,
					attrs: { type: 'number', min: 1, step: 1, max: 10 }
				}
			},
			async oncomplete() {
				// 迁移旧命名空间下的用户配置到统一的 zhs.work 命名空间（幂等，可安全重复调用）
				migrateZhsWorkConfigs();
				// 检查是否为软件环境
				BackgroundProject.scripts.render.methods.pin(this);

				await waitForElement('.q_main');

				commonWork({
					mount_script: ZHSProject.scripts['work-center'],
					workerProvider: (opts) => {
						return hikeWork(undefined, opts);
					},
					start_delay_seconds: this.cfg.workDelay ?? 3
				});
			}
		}),
		'hike-homework': new Script({
			matches: [
				['AI教学中心-题目作业', '/stu/answer-homework'],
				['AI教学中心-作业任务页面', '/stu-exam/answer-exam'],
				['AI教学中心-随堂练习', /exam-hub\/.+\/stu\/answer-training/]
			],
			name: '✍️ 教学空间-AI智慧课程-题目作业脚本',
			hideInPanel: true,
			namespace: zhsWorkNamespace,
			configs: {
				workDelay: {
					label: '作业答题开始时间延迟（秒）',
					defaultValue: 3,
					attrs: { type: 'number', min: 1, step: 1, max: 10 }
				}
			},
			oncomplete() {
				this.onhistorychanged?.('pushed');
			},
			async onhistorychanged(type) {
				if (type !== 'pushed') return;
				// 迁移旧命名空间下的用户配置到统一的 zhs.work 命名空间（幂等，可安全重复调用）
				migrateZhsWorkConfigs();

				BackgroundProject.scripts.render.methods.pin(this);
				const msg = $message.info({ duration: 0, content: '等待界面加载中...' });
				await waitForElement('.question-item');
				// 等待公式加载完毕
				await waitFor(
					async () => {
						await $.sleep(1000);
						const items = $qsa('.question-item');
						items.at(-1)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
						await $.sleep(items.length * 100);
						items.at(0)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
						await $.sleep(items.length * 100);
						return $qsa('.question-item').every((e) => !e.textContent?.includes('公式加载中'));
					},
					{ timeout_seconds: 60 * 3, timeout_message: '界面公式加载失败，请刷新界面尝试' }
				);
				await $.sleep(1000);
				$message.success('界面加载完毕');
				msg?.remove();

				commonWork({
					mount_script: ZHSProject.scripts['work-center'],
					workerProvider: (opts) => {
						return hikeHomework(undefined, opts);
					},
					start_delay_seconds: this.cfg.workDelay ?? 3
				});
			}
		})
	}
});

/**
 * 观看视频
 * @param setting
 * @returns
 */
function watch(
	processor: VideoProcessor,
	options: { volume: number; playbackRate: number; definition?: 'line1bq' | 'line1gq'; targetVideoTime?: number },
	actions: {
		onplay?: () => void;
		onreplay?: () => void;
	}
) {
	return new Promise<void>((resolve) => {
		// eslint 禁止 async 的 Promise executor，这里改为立即执行的异步函数
		(async () => {
			$message.info('开始播放');

			let media: HTMLMediaElement;

			try {
				// 部分用户视频加载很慢，这里等待一下 30 秒超时
				media = await waitForMedia({ timeout: 10 * 1000 });
				// =========== 设置清晰度 ===========
				await $.sleep(1000);
				fixProcessBar();
				await processor.switchLine(options.definition || 'line1bq');
				// =========== 设置播放速度 ===========
				await $.sleep(1000);
				fixProcessBar();
				await processor.switchPlaybackRate(options.playbackRate);
				// =========== 重新获取视频 ===========
				await $.sleep(1000);
				media = await waitForMedia({ timeout: 30 * 1000 });
				await $.sleep(1000);
				state.study.currentMedia = media;
				media.volume = options.volume;

				// 同步视频进度
				media.currentTime = options.targetVideoTime || 0;
			} catch (e) {
				$msgwc.error('视频加载失败，即将跳过：' + String(e));
				resolve();
				return;
			}

			if (!media) {
				$msgwc.error('视频加载失败，即将跳过');
				resolve();
				return;
			}

			const videoCheckInterval = setInterval(async () => {
				// 如果视频元素无法访问，证明已经切换了视频
				if (media?.isConnected === false) {
					clearInterval(videoCheckInterval);
					$message.info({ content: '检测到视频切换中...' });
					/**
					 * 元素无法访问证明用户切换视频了
					 * 所以不往下播放视频，而是重新播放用户当前选中的视频
					 */
					actions.onreplay?.();
				}
			}, 3000);

			playMedia(() => media?.play()).then(() => {
				actions.onplay?.();
			});

			media.onpause = async () => {
				if (!media?.ended && state.study.stop === false) {
					await waitForCaptcha();
					await $.sleep(1000);
					media?.play();
				}
			};

			media.onended = () => {
				clearInterval(videoCheckInterval);
				// 正常切换下一个视频
				resolve();
			};
		})();
	});
}

/**
 * 观看校内课
 */
async function watchXnk(options: { volume: number }, onended: () => void) {
	// 部分用户视频加载很慢，这里等待一下
	const media = await waitForMedia();
	media.volume = options.volume;
	media.currentTime = 1;
	state.study.currentMedia = media;

	playMedia(() => media?.play());

	media.onpause = async () => {
		if (!media?.ended) {
			await $.sleep(1000);
			media?.play();
		}
	};

	media.onended = () => {
		// 正常切换下一个视频
		onended();
	};
}
/**
 * 检测是否有验证码，并等待验证
 */

function checkForCaptcha(update: (hasCaptcha: boolean) => void) {
	let modal: ModalHandle | undefined;
	let notified = false;
	return setInterval(() => {
		if ($qs('.yidun_popup')) {
			update(true);
			// 如果弹窗不存在，则显示（接入全局队列，与其他弹窗互斥展示，排队中/已关闭时不重复弹出）
			if (modal === undefined) {
				modal = $modalq.alert(
					{ content: '当前检测到验证码，请输入后方可继续运行。' },
					{ id: 'zhs-captcha', priority: 10 }
				);
			}
			// 如果没有通知过，则通知
			if (!notified) {
				notified = true;
				CommonProject.scripts.settings.methods.notificationBySetting(
					'智慧树脚本：当前检测到验证码，请输入后方可继续运行。',
					{ duration: 0 }
				);
			}
		} else {
			if (modal) {
				update(false);
				// 关闭弹窗（排队中则直接取消展示）
				modal.close();
				modal = undefined;
			}
		}
	}, 1000);
}

function waitForCaptcha(): void | Promise<void> {
	const popup = getPopupCaptcha();
	if (popup) {
		const message = $message.warn({ content: '当前检测到验证码，请输入后方可继续运行。', duration: 0 });
		CommonProject.scripts.settings.methods.notificationBySetting(
			'智慧树脚本：当前检测到验证码，请输入后方可继续运行。',
			{ duration: 0 }
		);

		return new Promise<void>((resolve, reject) => {
			const interval = setInterval(() => {
				const popup = getPopupCaptcha();
				if (popup === null) {
					message?.remove();
					clearInterval(interval);
					resolve();
				}
			}, 1000);
		});
	}
}

function getPopupCaptcha() {
	return $qs('.yidun_popup');
}

/**
 * 共享课的作业和考试
 */
function gxkWorkAndExam(
	workInfo: any,
	{ answererWrappers, period, thread, stopSecondWhenFinish, redundanceWordsText, answerSeparators }: CommonWorkOptions
) {
	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'zhs-gxk'
	});

	/**
	 * workExamParts 是个列表
	 * 里面包括一个题目类型的列表，第一个是单选，第二个是多选，第三个是判断
	 * 所以这里直接扁平化数组方便处理
	 */
	const allExamParts =
		((workInfo?.rt?.examBase?.workExamParts as any[]) || [])?.map((p) => p.questionDtos).flat() || [];

	const titleTransform = (_: any, index: number): { text: string; images: string[] } => {
		const div = h('div');

		div.innerHTML = allExamParts[index]?.name || '题目读取失败';
		const extracted = extractTextWithImages(div);
		return {
			text: removeRedundantWords(extracted.text || '', redundanceWordsText.split('\n')),
			images: extracted.images
		};
	};
	/** 仅供 simplifyWorkResult 等只需文本的调用方使用 */
	const titleText = (_: any, index: number) => titleTransform(_, index).text;
	/**
	 * 选项内容提取：zhs 选项按钮也是图片，仅采集 .node_detail 内的图片；
	 * 同时将 data-src 提升为 src（懒加载），替代旧 createUnVisibleTextOfImage 注入。
	 */
	const optionExtract = (o: HTMLElement) =>
		extractTextWithImages(o, {
			imgFilter: (img) => {
				if (img.dataset.src) img.src = img.dataset.src;
				return !!img.closest('.node_detail');
			}
		});
	let request_index = 0;
	/** 新建答题器 */
	const worker = new OCSWorker({
		root: '.examPaper_subject',
		elements: {
			/**
			 * .subject_describe > div: 选择题题目
			 * .smallStem_describe > div:nth-child(2): 阅读理解小题题目
			 */
			titles: '.subject_describe > div,.smallStem_describe > div:nth-child(2)',
			// 选项元素：data-src→src 懒加载提升与图片过滤移入 work.optionText，不在选择器中改造 DOM
			options: '.subject_node .nodeLab'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: () => titleTransform(undefined, request_index++),
			optionsTransform: (elements, ctx) => {
				if (ctx.type === 'completion') return '';
				const optResults = (ctx.elements.options ?? []).filter(Boolean).map((o: any) => optionExtract(o));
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
			optionText: (o: HTMLElement) => optionExtract(o).text,
			type(ctx) {
				const type = ctx.elements.titles[0].parentElement?.parentElement
					?.querySelector('.subject_type')
					?.textContent?.trim();
				if (type?.includes('单选题')) {
					return 'single';
				} else if (type?.includes('多选题')) {
					return 'multiple';
				} else if (type?.includes('判断题')) {
					return 'judgement';
				} else if (type?.includes('填空题')) {
					return 'completion';
				} else {
					return undefined;
				}
			},
			/** 自定义处理器 */
			async handler(type, answer, option) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					if (!option.querySelector('input')?.checked) {
						option.click();
						await $.sleep(200);
					}
				} else if (type === 'completion' && answer.trim()) {
					const text = option.querySelector('textarea');
					if (text) {
						text.value = answer;
						await $.sleep(200);
					}
				}
			}
		},
		/** 元素准备完毕后回调（仅一次）：填充全部题目，面板立即显示全部题目 */
		async onResultsInit(_curr, _index, res) {
			await CommonProject.scripts.workResults.methods.fillAll(res.map((r, i) => simplifyWorkResult(r, titleText, i)));
		},
		/** 完成答题后 */
		async onResultsUpdate(curr, index, res) {
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(curr, titleText, index));
		}
	});

	checkForCaptcha((hasCaptcha) => {
		if (hasCaptcha) {
			worker.emit('stop');
		} else {
			worker.emit('continuate');
		}
	});

	worker
		.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug })
		.then(async (res) => {
			// 如果被强制关闭，则不进行保存操作
			if (worker.isClose === true) {
				return;
			}
			$message.success({ content: `答题完成，将等待 ${stopSecondWhenFinish} 秒后进行保存或提交。` });
			await $.sleep(stopSecondWhenFinish * 1000);
			// @ts-ignore
			if (worker.isClose === true) {
				return;
			}
			/**
			 * 保存题目，不在选择答案后保存的原因是，如果答题线程大于3会导致题目错乱，因为 resolverIndex 并不是顺序递增的
			 */
			for (let index = 0; index < worker.totalQuestionCount; index++) {
				// @ts-ignore
				if (worker.isClose === true) {
					return;
				}
				const modal = $modal.alert({
					title: '⚠️提示',
					content: `正在自动保存题目中，不然填写的答案将无效，<br>当前进度 ${index}/${worker.totalQuestionCount}<br>保存完毕前请勿操作...`,
					confirmButton: null,
					maskCloseable: false
				});
				await waitForCaptcha();
				await $.sleep(2000);
				// 跳转到该题目，防止用户在保存时切换题目
				$qsa('.answerCard_list ul li')[index]?.click();
				await $.sleep(200);
				// 下一页
				const next = $qs('div.examPaper_box > div.switch-btn-box > button:nth-child(2)');
				if (next) {
					next.click();
				} else {
					$console.error('未找到下一页按钮。');
				}
				modal?.remove();
			}
			$message.info({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
			worker.emit('done');
		})
		.catch((err) => {
			$message.error({ content: '答题程序发生错误 : ' + err.message, duration: 0 });
		});

	return worker;
}

/**
 * 校内学分课的作业
 */
function xnkWork({ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions) {
	$message.info({ content: '开始作业' });

	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({ dynamic: true });

	const titleTransform = (titles: (HTMLElement | null)[]) => {
		return titles
			.filter((t) => t?.innerText)
			.map((t) => (t ? extractTextWithImages(t).text : ''))
			.join(',');
	};

	const worker = new OCSWorker({
		// .questionBox 有两个同样的，这里选择具有直接子元素questionContent的div元素，保证题目唯一
		root: 'div:has(> .questionContent)' /** .questionBox */,
		elements: {
			titles: '.questionContent',
			options: '.optionUl label, .questiontextarea, .ShortAnswer-textarea',
			questionTit: '.questionTit'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements) => titleTransform(elements.titles),
			answererWrappers,
			period
		}),
		work: {
			type(ctx) {
				const type = ctx.elements.questionTit[0]?.textContent || '';
				return type.includes('单选')
					? 'single'
					: type.includes('多选')
					? 'multiple'
					: type.includes('判断')
					? 'judgement'
					: type.includes('填空') || type.includes('问答') || type.includes('名词解释')
					? 'completion'
					: undefined;
			},
			/** 自定义处理器 */
			async handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					if (option.querySelector('input')?.checked === false) {
						option.click();
						await $.sleep(200);
					}
				} else if (type === 'completion' && answer.trim()) {
					const text =
						option.tagName === 'TEXTAREA' ? (option as HTMLTextAreaElement) : option.querySelector('textarea');
					if (text) {
						text.focus();
						await $.sleep(100);
						text.value = answer;
						await $.sleep(100);
						text.dispatchEvent(new Event('input', { bubbles: true }));
						await $.sleep(100);
						text.blur();
						await $.sleep(100);
					}
				}
			}
		},

		/**
		 * 因为校内课的考试和作业都是一题一题做的，不像其他自动答题一样可以获取全部试卷内容。
		 * 所以只能根据自定义的状态进行搜索结果的显示。
		 */
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(current) {
			updateDynamicResult(current, titleTransform);
		},
		onResultsUpdate(current, _, res) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(current, titleTransform);
		}
	});

	const getBtn = () => $qs('span.Topicswitchingbtn:nth-child(2)');
	let next = getBtn();

	(async () => {
		while (next && worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			await $.sleep(1000);
			next = getBtn();
			next?.click();
			await $.sleep(1000);
		}

		$message.info({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
		worker.emit('done');
		// 答题完成后，题库选项点击才会同步题目，否则会导致题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'zhs-xnk';
	})();

	dynamicWorkTips(worker);
	return worker;
}

/**
 * 智慧课程的作业
 */
function smartWork(
	remotePage: RemotePage | undefined,
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions
) {
	$message.info({ content: '开始作业' });

	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({ dynamic: true });

	const titleTransformWithImages = (titles: (HTMLElement | null)[]) => {
		const results = titles
			.filter((t) => t?.innerText)
			.map((t) => (t ? extractTextWithImages(t) : { text: '', images: [] as string[] }));
		return {
			text: results.map((r) => r.text).join(','),
			images: results.flatMap((r) => r.images)
		};
	};
	const titleTransform = (titles: (HTMLElement | null)[]) => titleTransformWithImages(titles).text;

	const worker = new OCSWorker({
		root: '.questionContent',
		elements: {
			titles: '.questionName .centent-pre',
			options: '.radio-view li.clearfix, .checkbox-views label.el-checkbox, .fillAnswer'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements) => titleTransformWithImages(elements.titles),
			optionsTransform: (elements, ctx) => {
				if (ctx.type === 'completion') return '';
				const optResults = (ctx.elements.options ?? []).filter(Boolean).map((o: any) => extractTextWithImages(o));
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
			type(ctx) {
				const type = ctx.elements.titles[0]?.parentElement?.querySelector('.letterSortNum')?.textContent;
				if (type?.includes('单选题')) {
					return 'single';
				} else if (type?.includes('多选题')) {
					return 'multiple';
				} else if (type?.includes('判断题')) {
					return 'judgement';
				} else if (type?.includes('填空')) {
					return 'completion';
				} else {
					return undefined;
				}
			},
			/** 自定义处理器 */
			async handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					const opt = option.querySelector<HTMLElement>(
						'.el-checkbox__input:not(.is-checked),i.iconfont:not(.checkedIcon)'
					);

					if (opt) {
						if (remotePage) {
							await remotePage.click(opt);
						} else {
							opt.click();
						}
						await $.sleep(200);
					}
				} else if (type === 'completion') {
					const opt = option.querySelector<HTMLInputElement>('input');
					if (opt && answer.trim()) {
						if (remotePage) {
							await remotePage.click(opt);
							opt.value = '';
							await remotePage['keyboard.type'](answer, { delay: Math.floor(Math.random() * 100) });
						} else {
							opt.value = answer;
						}
						await $.sleep(200);
					}
				}
			}
		},
		/**
		 * 作业都是一题一题做的，不像其他自动答题一样可以获取全部试卷内容。
		 * 所以只能根据自定义的状态进行搜索结果的显示。
		 */
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(current) {
			updateDynamicResult(current, titleTransform);
		},
		onResultsUpdate(current, _, res) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(current, titleTransform);
		}
	});

	const getNextBtn = () => $qs('.next-topic.next-t');
	let next = null as HTMLElement | null;

	(async () => {
		// 从第一题开始
		const first = $qs('[role="treeitem"] .font-sec-style-node');
		if (first) {
			if (remotePage) await remotePage.click(first);
			else first.click();
			await $.sleep(3000);
		}
		let count = 0;
		while (worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			next = getNextBtn();
			if (!next) {
				break;
			}

			await $.sleep(1000);
			if (remotePage) await remotePage.click(next);
			else next.click();
			// 等待题目加载
			await $.sleep(1000);
			count++;
		}

		$message.info({
			content: '作业/考试完成，请自行检查后保存或提交。',
			duration:
				// 题目过多则不自动关闭
				count > 10 ? 0 : 30
		});
		worker.emit('done');
		// 答题完成后，题库选项点击才会同步题目，否则会导致题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'zhs-smart';
	})();
	dynamicWorkTips(worker);
	return worker;
}

function smartExam(
	remotePage: RemotePage | undefined,
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions
) {
	$message.info({ content: '开始作业' });

	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({ dynamic: true });

	const titleTransformWithImages = (titles: (HTMLElement | null)[]) => {
		const results = titles.map((t) => (t ? extractTextWithImages(t) : { text: '', images: [] as string[] }));
		return {
			text: results.map((r) => r.text).join(','),
			images: results.flatMap((r) => r.images)
		};
	};
	const titleTransform = (titles: (HTMLElement | null)[]) => titleTransformWithImages(titles).text;

	const worker = new OCSWorker({
		root: '.question-area-content',
		elements: {
			type: 'div.flex.items-center.mb-\\[16px\\]',
			titles: 'div.flex-1 .mb-\\[32px\\] .text-mainText.font-medium',
			options: 'label.user-select.group,div.real-editor'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements) => titleTransformWithImages(elements.titles),
			optionsTransform: (elements, ctx) => {
				if (ctx.type === 'completion') return '';
				const optResults = (ctx.elements.options ?? []).filter(Boolean).map((o: any) => extractTextWithImages(o));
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
			type(ctx) {
				const type = ctx.elements.type[0].textContent;
				if (type?.includes('单选')) {
					return 'single';
				} else if (type?.includes('多选题')) {
					return 'multiple';
				} else if (type?.includes('判断')) {
					return 'judgement';
				} else if (type?.includes('填空') || type?.includes('问答')) {
					return 'completion';
				} else {
					return undefined;
				}
			},
			/** 自定义处理器 */
			async handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					// mainBg 为已经选择的选项的背景色，未选择的选项没有这个类
					if (option.querySelector<HTMLElement>('div.bg-mainBg') === null) {
						if (remotePage) {
							await remotePage.click(option);
						} else {
							option.click();
						}
						await $.sleep(200);
					}
				} else if (type === 'completion') {
					// 简答
					if (option.classList.contains('real-editor')) {
						// @ts-ignore
						option.ckeditorInstance.data.set(answer);
					} else {
						const input = option.querySelector<HTMLInputElement>('input');
						if (input) {
							input.value = answer;
							Reflect.set(input, 'composition', true);
							input.dispatchEvent(new Event('input', { bubbles: true }));
						}
					}

					await $.sleep(200);
				}
			}
		},
		/**
		 * 作业都是一题一题做的，不像其他自动答题一样可以获取全部试卷内容。
		 * 所以只能根据自定义的状态进行搜索结果的显示。
		 */
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(current) {
			updateDynamicResult(current, titleTransform);
		},
		onResultsUpdate(current, _, res) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(current, titleTransform);
		}
	});

	const getNextBtn = () => $qsa('button').find((btn) => btn.textContent?.includes('下一题')) as HTMLElement | null;
	let next = null as HTMLElement | null;

	(async () => {
		// 从第一题开始
		const first = $qs('.grid.grid-cols-7 > button');
		if (first) {
			if (remotePage) await remotePage.click(first);
			else first.click();
			await $.sleep(3000);
		}
		let count = 0;
		while (worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			next = getNextBtn();
			if (!next) {
				break;
			}

			await $.sleep(1000);
			if (remotePage) await remotePage.click(next);
			else next.click();
			// 等待题目加载
			await $.sleep(1000);
			count++;
		}

		$message.info({
			content: '作业/考试完成，请自行检查后保存或提交。',
			duration:
				// 题目过多则不自动关闭
				count > 10 ? 0 : 30
		});
		worker.emit('done');
		// 答题完成后，题库选项点击才会同步题目，否则会导致题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'zhs-smart';
	})();
	dynamicWorkTips(worker);
	return worker;
}

function fusioncourseWork(
	remotePage: RemotePage | undefined,
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions
) {
	$message.info({ content: '开始作业' });

	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'zhs-fusion'
	});

	const titleTransform = (titles: (HTMLElement | null)[]) => {
		return (
			titles
				.filter((t) => !!t && (!!t.textContent?.trim() || !!t.querySelector('img,mjx-container')))
				.map((t) => {
					// 题干真实内容在 .quest-title 内（<p class="option-name"> 因内含 div 被浏览器提前闭合为空标签），
					// 克隆后移除题号再提取，避免污染搜题文本
					const clone = t!.cloneNode(true) as HTMLElement;
					clone.querySelector('.option-index')?.remove();
					return extractTextWithImages(clone).text;
				})
				// 折叠 math-block 公式与块级元素引入的换行噪声，提升搜题命中率
				.map((text) => text.replace(/\s+/g, ' ').trim())
				.filter(Boolean)
				.join(',')
		);
	};

	const worker = new OCSWorker({
		root: '.exam-item',
		// 元素观察器：页面 hash 跳转/任务点切换导致作业 iframe 重建、
		// 题目容器脱离文档时，自动关闭答题并警告（3 秒阈值覆盖正常切题重渲染）
		rootObserver: {
			enabled: true,
			onRootLost: () => {
				// 关闭答题的同时清空搜索结果面板，避免残留过期结果
				CommonProject.scripts.workResults.methods.clearResults();
			}
		},
		elements: {
			type: '.quest-type',
			// .option-name 的 p 标签被浏览器提前闭合为空标签，题干真实内容直接在 .quest-title 内
			titles: '.quest-title',
			options: 'label'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements) => titleTransform(elements.titles),
			// 选项含 MathJax 公式（innerText 为空），需结构化线性化后参与搜题
			optionsTransform: (elements) => {
				const cacheOptions = (elements.options ?? [])
					.filter(Boolean)
					.map((o: HTMLElement) => extractTextWithImages(o).text.replace(/\s+/g, ' ').trim());
				return { text: cacheOptions.join('\n'), cacheOptions };
			},
			answererWrappers,
			period
		}),
		work: {
			// 作答匹配同样取线性化文本（公式选项 innerText 为空，无法匹配答案）
			optionText: (o) => extractTextWithImages(o).text.replace(/\s+/g, ' ').trim(),
			type(ctx) {
				const type = ctx.elements.type[0].textContent;
				if (type?.includes('单选题')) {
					return 'single';
				} else if (type?.includes('多选题')) {
					return 'multiple';
				} else if (type?.includes('判断题')) {
					return 'judgement';
				} else if (type?.includes('填空题')) {
					return 'completion';
				} else {
					return undefined;
				}
			},
			/** 自定义处理器 */
			async handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					const opt = option.querySelector<HTMLElement>(
						'.el-checkbox__input:not(.is-checked),.el-radio__input:not(.is-checked)'
					);

					if (opt) {
						if (remotePage) {
							await remotePage.click(opt);
						} else {
							opt.click();
						}
						await $.sleep(200);
					}
				}
			}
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
		.then(async (res) => {
			// 如果被强制关闭，则不进行保存操作
			if (worker.isClose === true) {
				return;
			}

			// @ts-ignore
			if (worker.isClose === true) {
				return;
			}

			$message.info({
				content: '作业/考试完成，请自行检查后保存或提交。',
				// 题目过多则不自动关闭
				duration: res.length > 10 ? 0 : 30
			});
			worker.emit('done');
		})
		.catch((err) => {
			$message.error({ content: '答题程序发生错误 : ' + err.message, duration: 0 });
		});

	return worker;
}

function hikeWork(
	remotePage: RemotePage | undefined,
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions
) {
	$message.info({ content: '开始作业' });

	// 一题一题动态作答，结果逐题累积，标记为动态答题器以显示手动清空按钮
	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'zhs-hike',
		dynamic: true
	});

	const titleTransform = (titles: (HTMLElement | null)[]) => {
		return titles
			.filter((t) => t?.innerText)
			.map((t) => (t ? extractTextWithImages(t).text : ''))
			.join(',');
	};

	const worker = new OCSWorker({
		root: '.q_main',
		elements: {
			type: '.question_score',
			titles: '.question-topic',
			options: 'label'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements) => titleTransform(elements.titles),
			answererWrappers,
			period
		}),
		work: {
			type(ctx) {
				const type = ctx.elements.type[0].textContent;
				if (type?.includes('单选题')) {
					return 'single';
				} else if (type?.includes('多选题')) {
					return 'multiple';
				} else if (type?.includes('判断题')) {
					return 'judgement';
				} else if (type?.includes('填空题')) {
					return 'completion';
				} else {
					return undefined;
				}
			},
			/** 自定义处理器 */
			async handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					const opt = option.querySelector<HTMLElement>(
						'.el-checkbox__input:not(.is-checked),.el-radio__input:not(.is-checked)'
					);

					if (opt) {
						if (remotePage) {
							await remotePage.click(opt);
						} else {
							opt.click();
						}
						await $.sleep(200);
					}
				}
			}
		},

		/**
		 * 作业都是一题一题做的，不像其他自动答题一样可以获取全部试卷内容。
		 * 所以只能根据自定义的状态进行搜索结果的显示。
		 */
		// 检测到题目即在结果面板占位（等待搜索中），随后状态推进原地更新
		onQuestionDetected(current) {
			updateDynamicResult(current, titleTransform);
		},
		onResultsUpdate(current, _, res) {
			// 逐题更新搜索结果面板（等待搜索中→等待答题中→已答题/失败）
			updateDynamicResult(current, titleTransform);
		}
	});

	const getNextBtn = () => $qs('.check_btn:not(.is-disabled)');
	let next = getNextBtn();
	let count = 0;

	(async () => {
		// 从第一题开始
		const first = $qs('.card_ul .card_li');
		if (first) {
			if (remotePage) await remotePage.click(first);
			else first.click();
			await $.sleep(3000);
		}

		while (next && worker.isClose === false) {
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			next = getNextBtn();
			if (next) {
				await $.sleep(1000);
				if (remotePage) await remotePage.click(next);
				else next.click();
				// 等待题目加载
				await $.sleep(1000);
				count++;
			}
		}

		$message.info({ content: '作业/考试完成，请自行检查后保存或提交。', duration: count > 10 ? 0 : 30 });
		worker.emit('done');
		// 答题完成后，题库选项点击才会同步题目，否则会导致题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'zhs-hike';
	})();

	dynamicWorkTips(worker);
	return worker;
}

function hikeHomework(
	remotePage: RemotePage | undefined,
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions
) {
	$message.info({ content: '开始作业' });
	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'zhs-hike-answer-training'
	});

	const titleTransform = (titles: (HTMLElement | null)[]) => {
		return (
			titles
				// 纯公式题干 innerText 为空（mjx-container 为 SVG 渲染），不能过滤，
				// 公式会由 extractTextWithImages 线性化为纯文本参与搜题
				.filter((t) => !!t && (!!t.textContent?.trim() || !!t.querySelector('img,mjx-container')))
				.map((t) => (t ? extractTextWithImages(t).text.replace(/\s+/g, ' ').trim() : ''))
				.filter(Boolean)
				.join(',')
		);
	};

	const getType = (text: string) => {
		if (text?.includes('单选')) {
			return 'single';
		} else if (text?.includes('多选')) {
			return 'multiple';
		} else if (text?.includes('判断')) {
			return 'judgement';
		} else if (['填空', '问答', '证明', '计算', '分析'].some((s) => (text || '').includes(s))) {
			return 'completion';
		} else {
			return undefined;
		}
	};

	const worker = new OCSWorker({
		// hide随堂测验：点击选项后会立刻判题并出具参考答案
		// 过滤掉已经包含参考答案（存在参考答案即为答题完毕） 的题目
		root: '.question-item:not(:has(.stu-score-show))',
		elements: {
			type: '.title-box,.combination-title',
			// 具体查询到 markdown-latex-container 类元素，防止 question-content 出现 understand-box 等问号图标，导致搜题出现图片题
			titles: '.qeustion-content .markdown-latex-container, .combination-content  .markdown-latex-container',
			// 具体查询到 markdown-latex-container 类元素，防止 option-content 出现 lou 等漏题图标，导致搜题出现图片题
			options: '.option-item .markdown-latex-container'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements, ctx) => {
				ctx.type = getType(ctx.elements.type[0].textContent || '');
				return titleTransform(elements.titles);
			},
			// 选项含 MathJax 公式（innerText 为空），需结构化线性化后参与搜题
			optionsTransform: (elements) => {
				const cacheOptions = (elements.options ?? [])
					.filter(Boolean)
					.map((o: HTMLElement) => extractTextWithImages(o).text.replace(/\s+/g, ' ').trim());
				return { text: cacheOptions.join('\n'), cacheOptions };
			},
			answererWrappers,
			period
		}),
		async work(ctx) {
			const { elements, searchInfos } = ctx;
			const type = ctx.type;
			// 在非预览模式下会出现多个干扰项 type，这里提取正确的
			if (type && (type === 'completion' || type === 'multiple' || type === 'judgement' || type === 'single')) {
				const resolver = createDefaultQuestionResolver(ctx, (o) =>
					// 作答匹配同样取线性化文本（公式选项 innerText 为空，无法匹配答案）
					extractTextWithImages(o).text.replace(/\s+/g, ' ').trim()
				)[type];

				return await resolver(
					searchInfos,
					(elements.options as HTMLElement[]).concat(
						// 填空题元素
						...$qsa(ctx.root, '.vditor-content, .polymas-editor-container-component')
					),
					async (type, answer, optionOrEditor) => {
						if (type === 'judgement' || type === 'single' || type === 'multiple') {
							// 如果存在已经选择的选项
							const option = optionOrEditor;
							if (remotePage) {
								await remotePage.click(option);
							} else {
								option.click();
							}
							await $.sleep(200);
						} else if (type === 'completion' && answer.trim()) {
							const editor = optionOrEditor;
							const tiptap = $qs(editor, '.tiptap');
							const vditor = $qs(editor, '.vditor-reset');
							if (tiptap) {
								if (remotePage) {
									await remotePage.click(editor);
									await remotePage['keyboard.type'](answer.trim(), { delay: 10 });
									tiptap.blur();
								} else {
									tiptap.innerHTML = `<p>${answer.trim()}</p>`;
								}
								await $.sleep(1000);
							} else if (vditor) {
								vditor.innerHTML = `<p data-block="0">${answer.trim()}</p>`;
							}
						}
					}
				);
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

	worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug }).then(() => {
		$message.info({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
		worker.emit('done');
		// 答题完成后，题库选项点击才会同步题目，否则会导致题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'zhs-hike';
	});

	return worker;
}

/**
 * 将秒数转换为小时或分钟
 * @param second 秒
 */
function optimizeSecond(second: number) {
	if (second > 3600) {
		return `${Math.floor(second / 3600)}小时${Math.floor((second % 3600) / 60)}分钟`;
	} else if (second > 60) {
		return `${Math.floor(second / 60)}分钟${second % 60}秒`;
	} else {
		return `${second}秒`;
	}
}

function autoStop(stopTime: string) {
	clearInterval(state.study.stopInterval);
	state.study.stopMessage?.remove();
	if (stopTime !== '0') {
		let stopCount = parseFloat(stopTime) * 60 * 60;
		state.study.stopInterval = setInterval(() => {
			if (stopCount > 0) {
				// 如果有弹窗验证码则暂停自动停止的计时
				if (getPopupCaptcha() === null) {
					stopCount--;
				}
			} else {
				clearInterval(state.study.stopInterval);
				state.study.stop = true;
				$qs<HTMLVideoElement>('video')?.pause();
				$modal.alert({ content: '脚本暂停，已获得今日平时分，如需继续观看，请刷新页面。' });
			}
		}, 1000);
		// 从配置的 options 中校验当前定时值是否合法（keep 与 stopTime.options 定义同步）
		const val =
			((ZHSProject.scripts['gxk-study'].configs!.stopTime.options || []) as string[][]).find(
				(t) => t[0] === stopTime
			)?.[0] || '0';
		const date = new Date();
		date.setMinutes(date.getMinutes() + parseFloat(val) * 60);
		state.study.stopMessage = $message.info({
			duration: 0,
			content: `在 ${date.toLocaleTimeString()} 脚本将自动暂停`
		});
	}
}

/**
 * 通过 html 的 zoom 缩放样式，把界面调整到满足 1280x720 最小分辨率要求。
 * 缩放比例取宽、高两个方向所需缩放中的较大值，确保两个方向都满足最小要求。
 */
function adjustViewportScale() {
	/** 学习/视频界面所需的最小分辨率（宽 x 高） */
	const MIN_VIEWPORT_WIDTH = 1280;
	const MIN_VIEWPORT_HEIGHT = 720;

	const { innerWidth: width, innerHeight: height } = window;

	const scale = Math.min(1, Math.min(width / MIN_VIEWPORT_WIDTH, height / MIN_VIEWPORT_HEIGHT));
	if (scale >= 1) {
		return;
	}

	const style = document.createElement('style');
	document.head.append(style);
	style.innerText = `html { zoom: ${scale}; }`;
	$message.success({
		duration: 5,
		content: `已自动调整缩放至 ${Math.round(scale * 100)}%，以满足 1280x720 最小分辨率要求`
	});
}
/** 固定视频进度 */
function fixProcessBar() {
	const bar = $qs('.controlsBar');
	if (bar) {
		bar.style.display = 'block';
		// 适配 wisdomh5
		bar.style.zIndex = '2';
		bar.style.overflow = '';
	}
}

function closeDialogRead() {
	const div = $qs('.dialog-read');
	if (div) {
		div.style.display = 'none';
	}
}

function finishAlert() {
	$modal.alert({
		content: '检测到当前视频全部播放完毕，如果还有未完成的视频请刷新重试，或者打开复习模式。'
	});
}
