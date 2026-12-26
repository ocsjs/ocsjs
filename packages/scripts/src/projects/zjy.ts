import { $, OCSWorker } from '@ocsjs/core';
import { Project, Script, $ui, $qs, $qsa, $message, $modal, h } from 'easy-us';
import { volume } from '../utils/configs';
import { waitForMedia, waitForElement, waitFor } from '../utils/study';
import { $msgwc, CommonWorkOptions, playMedia } from '../utils';
import { createSteps } from '../utils/ui';
import { $console, BackgroundProject } from './background';
import { CommonProject } from './common';
import { commonWork, createCommonAnswerer, extractTextWithImages, simplifyWorkResult } from '../utils/work';

type CourseType = {
	levelName: string;
	fileType: string;
	id: string;
	courseDesignId: string;
	name: string;
};

const state = {
	studying: false,
	studyingId: '',
	media: null as HTMLMediaElement | null
};

const work_pages: [string, string][] = [
	// 暂时不知道为什么资源库作业有两个不一样的链接
	['资源库keep作业页面', 'study/spockeepTest'],
	['资源库job作业页面', 'study/spocjobTest'],
	['资源库考试', 'study/spoctest'],
	['课堂测试作业界面', 'study/courseteaching/test/homeWork'],

	['作业页面', 'icve-study/coursePreview/jobTes'],
	['考试页面', 'icve-study/coursePreview/test'],
	['考试页面', 'icve-study/test'],
	['资源库测验页面', 'icve-study/coursePreview/keepTest']
];

const isWork = () => {
	return (
		window.location.href.includes('icve-study/coursePreview/jobTes') ||
		window.location.href.includes('icve-study/coursePreview/keepTest') ||
		window.location.href.includes('study/spockeepTest') ||
		window.location.href.includes('study/spocjobTest') ||
		window.location.href.includes('study/courseteaching/test/homeWork')
	);
};
const isExam = () => {
	return (
		window.location.href.includes('icve-study/coursePreview/test') ||
		window.location.href.includes('icve-study/test') ||
		window.location.href.includes('study/spoctest')
	);
};

/**
 * 职教云网课
 *
 * 因为存在子 iframe 并且 ppt 跨域的情况
 * 所以采用新建小窗口的形式，通过子 window 以及 opener 的形式进行互相回调调用
 * 所以核心逻辑代码可能会比较绕。
 *
 * 为什么不在学习页面写脚本，而是 课程学习 和 学习页面 两个脚本进行交互运行？
 * 因为学习页面无法获取学习进度，这样可能导致已学课程重复学习。
 *
 */
export const ZJYProject = Project.create({
	name: '职教云',
	domains: ['icve.com.cn', 'zjy2.icve.com.cn', 'zyk.icve.com.cn'],
	scripts: {
		guide: new Script({
			name: '🖥️ 使用提示',
			matches: [
				['学习页面', 'zjy2.icve.com.cn/study'],
				['资源库', 'zyk.icve.com.cn/icve-study/']
			],
			namespace: 'zjy.study.guide',
			configs: {
				notes: {
					defaultValue: createSteps(['登录网课平台', '点击任意章节进入学习', '等待脚本自动运行']).outerHTML
				}
			}
		}),
		v2: new Script({
			name: '旧版切换器',
			matches: [['新版智慧职教', 'zjy2.icve.com.cn/study/v2/']],
			hideInPanel: true,
			oncomplete() {
				$msgwc.info('脚本只支持旧版职教云，即将跳转到旧版职教云页面...');
				$modal.alert({
					title: '提示',
					content: '脚本只支持旧版职教云，即将跳转到<b>旧版</b>职教云页面...',
					maskCloseable: false,
					onConfirm: () => {
						// 立即跳转
						location.href = '/study/index';
					}
				});
				setTimeout(() => {
					location.href = '/study/index';
				}, 5000);
			}
		}),
		dispatcher: new Script({
			name: '调度器',
			matches: [
				['学习页面', 'zjy2.icve.com.cn/study'],
				['资源库', 'zyk.icve.com.cn/icve-study/'],
				/**
				 * 这个页面需要手动选择时间查找并进入，课程里面无连串课程查找，只能在当前页面整理
				 */
				['内容资源页面', 'zjy2.icve.com.cn/study/studentFast/classroomNow'],
				['在线课堂学习页面', 'zjy2.icve.com.cn/study/studentFast/courseware'],
				['课堂作业测试界面', 'zjy2.icve.com.cn/study/courseteaching/test/homeWork']
			],
			hideInPanel: true,
			methods() {
				return {
					dispatch: async () => {
						if (['zjy2.icve.com.cn/study/studentFast/classroomNow'].some((i) => window.location.href.includes(i))) {
							/**
							 * 先在在线课堂内容获取课程数据，然后用户进入课程后看完视频读取数据进行下一章
							 */
							await waitForElement('.classroom_activities .active_list');
							const courseData = getCourseDataInClassroomNowPage();
							console.log(courseData);
							// @ts-ignore
							const courseId = ($qs('.teacherLayout') as any)?.__vue__?.courseInfo?.id || '';
							if (!courseData || !courseId) {
								return;
							}
							ZJYProject.scripts.study.cfg.currentCourseId = courseId;
							ZJYProject.scripts.study.cfg.courseList = courseData;
							$message.success('课程数据获取成功，请点击课程章节开始学习');
						} else if (
							[
								'zyk.icve.com.cn/icve-study/coursePreview/courseware',
								'zjy2.icve.com.cn/study/coursePreview/spoccourseIndex/courseware',
								'zjy2.icve.com.cn/study/studentFast/courseware'
							].some((i) => window.location.href.includes(i))
						) {
							const isClassroomNowStudy = location.href.includes('zjy2.icve.com.cn/study/studentFast/courseware');
							ZJYProject.scripts.study.methods.main(isClassroomNowStudy ? 'classroomNow' : 'normal');
						} else if (work_pages.map(([_, p]) => p).some((i) => window.location.href.includes(i))) {
							ZJYProject.scripts.work.methods.main();
						}
					}
				};
			},
			/**
			 *
			 * 新版职教云采用VUE技术路由，所以这里需要使用 onhistorychange 监听路由变化，然后脚本中自行判断相应的路由执行情况
			 */
			onhistorychange(type) {
				if (type === 'push') {
					this.methods.dispatch();
				}
			},
			oncomplete() {
				this.methods.dispatch();
			}
		}),
		study: new Script({
			matches: [
				['学习页面', 'zjy2.icve.com.cn/study/coursePreview/spoccourseIndex/courseware'],
				/** classroomNow */
				['在线课堂学习页面', 'zjy2.icve.com.cn/studentFast/courseware'],
				['资源库学习页面', 'zyk.icve.com.cn/icve-study/coursePreview/courseware']
			],
			name: '✍️ 课程学习',
			namespace: 'zjy.study.main',
			configs: {
				notes: {
					defaultValue: $ui.notes([
						['如果脚本卡死或者您不想学习，', '可以点击其他任意章节继续进行学习。'],
						'提示：职教云无法使用倍速。'
					]).outerHTML
				},
				volume: volume,
				playbackRate: {
					label: '视频倍速',
					tag: 'select',
					options: [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 6, 8].map((rate) => [
						rate.toString(),
						rate + ' x'
					]),
					defaultValue: '1'
				},
				pptReadPeriod: {
					label: 'PPT 阅读每页停留时间（秒）',
					defaultValue: 1,
					attrs: { type: 'number', min: 1, step: 1, max: 10 }
				},
				currentCourseId: {
					defaultValue: ''
				},
				courseList: {
					defaultValue: [] as CourseType[]
				}
			},
			methods() {
				return {
					main: async (type: 'classroomNow' | 'normal') => {
						const id = new URL(window.location.href).searchParams.get(type === 'classroomNow' ? 'activityId' : 'id');

						if (!id) {
							return;
						}
						if (state.studying && id === state.studyingId) {
							return;
						}

						state.studyingId = id;
						state.studying = true;

						this.onConfigChange('volume', (val) => {
							if (state.media) {
								state.media.volume = parseFloat(val.toString());
							}
						});

						this.onConfigChange('playbackRate', (val) => {
							if (state.media) {
								state.media.playbackRate = parseFloat(val.toString());
							}
						});

						await waitForLoad();

						setTimeout(() => {
							// 删除是否继续学习的弹窗
							$qs('.el-message-box__wrapper')?.remove();
							$qs('.v-modal')?.remove();
						}, 3000);

						await waitForLoad();
						let courseData: CourseType[] = ZJYProject.scripts.study.cfg.courseList;
						// 加载课程数据
						if (type === 'normal') {
							const courseId = await waitFor(() => getUniqueCourseId(), { timeout_seconds: 10 }).catch(() => {
								$message.error({ content: '获取课程数据失败，请手动刷新页面' });
							});
							if (!courseId) {
								return;
							}
							const not_same_class =
								!ZJYProject.scripts.study.cfg.currentCourseId ||
								ZJYProject.scripts.study.cfg.currentCourseId !== courseId;

							// 如果课程不一致，或者没有课程数据，则重新获取课程数据
							if (
								not_same_class ||
								!ZJYProject.scripts.study.cfg.courseList ||
								ZJYProject.scripts.study.cfg.courseList.length === 0
							) {
								courseData = (await getCourseData()) || [];
								if (!courseData) {
									return;
								}
								ZJYProject.scripts.study.cfg.currentCourseId = courseId;
								ZJYProject.scripts.study.cfg.courseList = courseData;
							}
						}

						const courseInfo = courseData.find((i) => i.id === id);
						console.log('CourseData: ', courseData);
						console.log('CourseInfo: ', courseInfo);
						if (!courseInfo) {
							const btn = h('button', { className: 'base-style-button' }, '修复数据');
							btn.onclick = async () => {
								const courseId = getUniqueCourseId();
								if (!courseId) {
									$message.error({ content: '获取课程数据失败！' });
									return;
								}
								const courseData = await getCourseData();
								if (!courseData) {
									return;
								}
								ZJYProject.scripts.study.cfg.currentCourseId = courseId;
								ZJYProject.scripts.study.cfg.courseList = courseData;
								$modal.simple({
									title: '提示',
									content: '数据已修复完毕，请刷新页面重新尝试运行。'
								});
							};
							const err = '获取课程信息失败，请手动刷新页面，或者尝试修复数据：';
							$message.error({ content: h('span', [err, btn]), duration: 0 });
							$console.error(err);
							return;
						}

						/**
						 * courseType 在类型为文件夹+附件形式（附件为视频）时，显示混乱类型比如：courseType: 知识点讲解
						 * 此时从页面获取的 curType 反而是正确的 video 类型
						 */
						const vue = getVueBindElement();
						const courseType = vue.curType === 'video' ? 'video' : courseInfo?.fileType || '';

						const started_url = window.location.href;
						let msg = '开始学习：' + courseType + '-' + courseInfo.name;
						$message.success(msg);
						$console.info(msg);
						if (
							['ppt', 'doc', 'pptx', 'docx', 'pdf', 'txt', 'ppt文档', 'xls', 'xlsx', 'office'].some(
								(i) => courseType === i
							)
						) {
							await watchFile(this.cfg.pptReadPeriod);
						} else if (
							['video', 'audio', 'mp4', 'mp3', 'flv', 'wav', '视频', '知识点讲解'].some((i) => courseType === i)
						) {
							const text = $qs('.guide')?.textContent || '';
							msg = `任务点 ${courseInfo.name}，不支持播放。`;
							if (text.includes('很抱歉，您的浏览器不支持播放此类文件') || text.includes('此视频暂无法播放')) {
								msg = `任务点 ${courseInfo.name}，不支持播放。`;
								$message.error(msg);
								$console.error(msg);
							} else {
								await watchMedia();
							}
						} else if (['png', 'jpg', '图片', 'img'].some((i) => courseType === i)) {
							msg = `已查看图片任务点 ${courseInfo.name}，即将跳过。`;
							$message.info(msg);
							$console.info(msg);
						} else {
							msg = `未知的任务点 ${courseInfo.name}，类型 ${courseType}，请跟作者进行反馈。`;
							$message.error(msg);
							$console.error(msg);
						}
						if (started_url === window.location.href) {
							msg = '任务点结束，五秒后下一章';
							$message.warn('如果职教云一直卡在显示：“资源类型无法学习，请核对数据！” 请手动切换下一章。');
							$message.info(msg);
							$console.info(msg);
							await $.sleep(5000);
							await next(type);
						}
					}
				};
			}
		}),
		work: new Script({
			matches: work_pages,
			name: '✍️ 作业考试脚本',
			namespace: 'zjy.work.main',
			configs: {
				notes: {
					defaultValue: $ui.notes([
						'自动答题前请在 “通用-全局设置” 中设置题库配置。',
						'可以搭配 “通用-在线搜题” 一起使用。',
						'请手动进入作业考试页面才能使用自动答题。'
					]).outerHTML
				}
			},
			methods() {
				return {
					main: async () => {
						if (isWork() || isExam()) {
							await waitForQuestions();
							BackgroundProject.scripts.render.methods.pin(this);
							commonWork({
								mount_script: this,
								workerProvider: (opt) => workOrExam(isWork() ? 'work' : 'exam', opt)
							});
						}
					}
				};
			}
		})
	}
});

async function watchMedia() {
	const media = await waitForMedia();
	media.volume = parseFloat(ZJYProject.scripts.study.cfg.volume.toString());
	media.playbackRate = parseFloat(ZJYProject.scripts.study.cfg.playbackRate.toString());
	state.media = media;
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
					media.volume = parseFloat(ZJYProject.scripts.study.cfg.volume.toString());
					media.playbackRate = parseFloat(ZJYProject.scripts.study.cfg.playbackRate.toString());
				}
			}, 1000);
		});
	});
}

async function watchFile(pptReadPeriod: number) {
	const vue = getPPTVueBindElement();
	if (!vue) {
		return;
	}

	while (true) {
		const [current, total] =
			document
				.querySelector('.preview .page')
				?.textContent?.trim()
				// 旧版PPT任务，新版没有上一页和下一页
				.replace('上一页', '')
				.replace('下一页', '')
				.split('/')
				.map((i) => parseInt(i.trim())) || [];
		if (!current || !total) {
			break;
		}
		if (current >= total) {
			break;
		}
		// 旧版PPT任务，新版使用 skip
		try {
			vue.next && vue.next();
		} catch {}
		try {
			vue.skip && vue.skip();
		} catch {}

		await $.sleep(pptReadPeriod * 1000);
	}
}

// 资源库和新职教云的数据都一样的
// 资源库的课程可直接获取
// 新职教云的课程数据需要每个列表展开才能读取到
function getUniqueCourseId(): string {
	// @ts-ignore
	return ($qs('.coursePreviewIndex') as any)?.__vue__?.list?.[0]?.courseId || '';
}

function isZyk() {
	return location.href.includes('zyk.icve.com.cn');
}

function getVueBindElement() {
	return ($qs('.guide') as any)?.__vue__ || ($qs('.teach') as any)?.__vue__;
}

function getPPTVueBindElement() {
	/**
	 * 2025/11月新PPT，使用 FilePreview 获取
	 */

	return ($qs('.FilePreview') as any)?.__vue__ || ($qs('.guide') as any)?.__vue__ || ($qs('.teach') as any)?.__vue__;
}

async function next(type: 'classroomNow' | 'normal') {
	/**
	 * activityId 属于老师在线课堂 classroomNow 页面跳转参数
	 */
	const field = type === 'classroomNow' ? 'activityId' : 'id';
	const id = new URL(window.location.href).searchParams.get(field);
	let nextObject: CourseType | undefined;
	const data = ZJYProject.scripts.study.cfg.courseList;
	const start_index = data.findIndex((i) => i.id === id);
	for (let index = start_index + 1; index < data.length; index++) {
		const item = data[index];
		// 跳过讨论
		if (['测验', '讨论'].some((i) => item.fileType === i)) {
			continue;
		}
		nextObject = item;
		break;
	}

	if (id && nextObject) {
		// .teach 是新职教云思维导图任务点页面的VUE数据绑定点，无法通过 .guide 获取
		const vue = getVueBindElement();
		// 如果有 nextObj 数据则代表可以点击下一节按钮，否则需要根据全局数据去进行查找跳转
		// 使用自带的跳转功能更加兼容，防止数据错乱（使用url跳转学习记录可能会不一致）
		// 这里根据判断ID是否相同，否则强制跳过讨论或者测验
		if (vue?.nextObj?.id && nextObject.id === vue.nextObj.id) {
			vue.preNext(vue.nextObj);
			return;
		}

		await $.sleep(3000);
		const url = new URL(window.location.href);
		if (nextObject.courseDesignId) {
			url.searchParams.set('courseDesignId', nextObject.courseDesignId);
		}
		url.searchParams.set(field, nextObject.id);
		window.location.replace(url.href);
	} else {
		$message.success({
			duration: 0,
			content: '全部任务已完成。'
		});
		$console.info('全部任务已完成。');
		CommonProject.scripts.settings.methods.notificationBySetting('全部任务点已完成！', {
			duration: 0,
			extraTitle: '职教云学习脚本'
		});
		state.studying = false;
	}
}

function getCourseDataInClassroomNowPage() {
	// @ts-ignore
	const list = ($qs('.classroom_activities') as any)?.__vue__?.activeList || [];
	const data: CourseType[] = [];
	const temp = JSON.parse(JSON.stringify(list));
	while (temp.length > 0) {
		const item = temp.shift();

		if (item?.children?.length > 0) {
			temp.unshift(...item.children);
		} else {
			data.push({
				name: item.title,
				id: item.activityId,
				fileType: item.fileType,
				courseDesignId: item.courseDesignId,
				levelName: item.levelName || ''
			});
		}
	}
	return data;
}

async function getCourseData() {
	const getDataList = () => {
		// @ts-ignore
		const list = ($qs('.coursePreviewIndex') as any)?.__vue__?.list || [];
		const data: CourseType[] = [];
		const temp = JSON.parse(JSON.stringify(list));
		while (temp.length > 0) {
			const item = temp.shift();
			if (item?.children?.length > 0) {
				temp.unshift(...item.children);
			}

			// 底部信息遍历中使用 slice ，这里必须保留每个数据防止跳过子节点

			data.push({
				name: item.name,
				id: item.id,
				fileType: item.fileType,
				levelName: item.levelName || '',
				courseDesignId: item.courseDesignId || ''
			});
		}
		return data;
	};

	// 资源库的课程可直接获取
	// 新职教云的课程数据需要每个列表展开才能读取到
	if (isZyk() === false) {
		const progress = h('div');
		const modal_content = h('div', [
			h('div', { className: 'notes card' }, [
				$ui.notes([
					'职教云由于大章节之间无自动下一节按钮，需要在课程开始前',
					'由程序读取全部章节数据，这样才能自动运行',
					'数据只需读取一遍即可，后续无需重新读取'
				])
			]),
			progress
		]);
		let force_pause = false;
		const modal = $modal.confirm({
			content: modal_content,
			maskCloseable: false,
			title: '正在获取课程数据中，请勿操作...',
			confirmButton: null,
			cancelButtonText: '强制暂停',
			onCancel() {
				force_pause = true;
			}
		});

		const kejianListEl = await waitForElement('.kejianList', { timeout_seconds: 10 }).catch(() => {
			$message.error({ content: '获取课程数据失败，请手动刷新页面' });
		});
		if (!kejianListEl) {
			return undefined;
		}
		if (kejianListEl.style.display === 'none') {
			$qsa('.courseBtn div.customBtn')
				.find((el) => el.textContent?.includes('课件目录'))
				?.click();
			await $.sleep(1000);
		}

		// 持续递归获取课程数据，直到获取完成为止
		const clicked_list: HTMLElement[] = [];
		let i = 0;
		while (true) {
			if (force_pause) {
				const err = '已强制暂停，请手动刷新页面后才能重新运行';
				$message.error({ content: err, duration: 0 });
				$modal.alert({ content: err });
				return undefined;
			}
			if (modal) {
				// iChild 为资源库类
				// fIteml 为职教云类
				progress.innerHTML = '<br><b>当前已获取 ' + $qsa('.fIteml,.iChild').length + ' 个小节</b>';
			}

			const itemsElList = $qsa('.items');
			const unclick = itemsElList.find((item) => clicked_list.includes(item) === false);
			const unclick_name = unclick?.textContent?.trim().replace(/\s/g, '') || '';
			if (!unclick) {
				break;
			}
			clicked_list.push(unclick);

			const course_info = getDataList()
				// slice 防止数据存在同名
				.slice(i)
				.filter((info) => ['父节点', '子节点'].includes(info.fileType))
				.find((info) => `${info.levelName || ''}${info.name}`.replace(/\s/g, '') === unclick_name);
			console.log({ unclick, unclick_name, course_info });
			// 找不到过滤后的节点，说明此节点不是文件夹，防止点击到类似考试的节点。
			if (!course_info) {
				continue;
			}
			unclick.scrollIntoView({ behavior: 'smooth', block: 'center' });
			unclick.click();
			i++;
			await $.sleep(3000);
		}
		modal?.remove();
	}

	return getDataList();
}

function waitForLoad() {
	return waitForElement(() => getVueBindElement());
}

/**
 * 等待试卷作业加载
 */
async function waitForQuestions() {
	return waitForElement(
		[
			// 一般选择器
			'.subjectList',
			// 课堂作业（study/courseteaching/test/homeWork）的特殊选择器
			'.subjectListTest'
		].join(',')
	);
}

function workOrExam(
	workType: 'work' | 'exam',
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions
) {
	$message.info({ content: '开始作业' });
	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'zjy'
	});

	const titleTransform = (titles: (HTMLElement | null)[]) => {
		return titles
			.filter((t) => !!t && (!!t.textContent?.trim() || !!t.querySelector('img')))
			.map((t) => (t ? extractTextWithImages(t).text.replace(/\s+/g, ' ').trim() : ''))
			.filter(Boolean)
			.join(',');
	};

	const worker = new OCSWorker({
		root: '.subjectDet',
		elements: {
			titles: workType === 'work' ? 'h2,h3,h4,h5,h6' : '.titleTest span:not(.xvhao)',
			options: '.optionList > div, .tkInput .el-input, .tkInput .el-textarea'
		},
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements, _ctx) => titleTransform(elements.titles),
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
			optionText: (o) => extractTextWithImages(o).text.replace(/\s+/g, ' ').trim(),
			type(ctx) {
				const typeText = $qs(ctx.root, '.titleTwo')?.innerText || '单选';
				return typeText.includes('单选')
					? 'single'
					: typeText.includes('判断')
					? 'judgement'
					: typeText.includes('多选')
					? 'multiple'
					: ['填空', '问答', '客观'].some((s) => typeText.includes(s))
					? 'completion'
					: undefined;
			},
			/** 自定义处理器 */
			handler(type, answer, option, ctx) {
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					// 这里只用判断多选题是否选中，如果选中就不用再点击了，单选题是 radio，所以不用判断。
					if (option.querySelector('input')?.checked !== true) {
						option.querySelector('label')?.click();
					}
				} else if (type === 'completion' && answer.trim()) {
					const text = option.querySelector<HTMLInputElement>('input[type="text"]');
					const textarea = option.querySelector<HTMLTextAreaElement>('textarea');
					if (text) {
						text.value = answer;
						text.dispatchEvent(new Event('input', { bubbles: true }));
					} else if (textarea) {
						textarea.value = answer;
						textarea.dispatchEvent(new Event('input', { bubbles: true }));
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
		async onResultsUpdate(curr, index, res) {
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(curr, titleTransform, index));
		}
	});

	worker
		.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug })
		.then(() => {
			$message.info({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
			worker.emit('done');
		})
		.catch((err) => {
			$message.error({ content: `作业/考试失败: ${err}`, duration: 0 });
		});

	return worker;
}
