/** global Ext videojs getTeacherAjax jobs */

import {
	OCSWorker,
	$,
	StringUtils,
	createDefaultQuestionResolver,
	DefaultWork,
	splitAnswer,
	domSearch,
	SearchInformation,
	getOrderByChar,
	WorkContext,
	PrecomputedElements,
	WorkOptions,
	resolveSingle
} from '@ocsjs/core';
import { crackFont, collectChars, decryptElements, extractFontFromStyle, loadRefTable } from '../utils/font-decrypt';
import { $modal, h, $store, MessageElement, Project, Script, $qs, $gm, $qsa, $ui, cors, $message } from 'easy-us';

import { CommonEvents, CommonProject } from './common';
import { workNotes, volume, playbackRate, dropdownStyle } from '../utils/configs';
import {
	answerWrapperEmptyWarning,
	commonWork,
	createCommonAnswerer,
	extractTextWithImages,
	removeRedundantWords,
	simplifyWorkResult,
	updateDynamicResult
} from '../utils/work';
import { $console, BackgroundProject } from './background';
import { $msgwc, CommonWorkOptions, playMedia } from '../utils';
import {
	createSteps,
	loadingSpinSvg,
	isPopupBlocked,
	retryOpenWindow,
	showPopupBlockedGuide,
	createConfigResetBtn
} from '../utils/ui';
import { waitFor, waitForElement, waitForMedia } from '../utils/study';

/**
 * 超星 font-cxsecret 解密用的参考特征表（FRB2 位打包格式，wght 350/400 字重特征）。
 * 由官方 Source Han Sans Normal 字重离线生成（生成脚本见 .codebuddy/font_analysis/），
 * 与平台加密方式无关，无需随超星改字体而更新。
 */
const CX_SECRET_REF_TABLE_URL = 'https://cdn.ocsjs.com/resources/font/font_ref_cx.bin';

const HIGHT_PLAYBACK_RATE_WARNS = [
	'⚠️高倍速、夜间、白天大量运行 等情况\n可能导致学习记录清空/回退',
	'⚠️超星后台可以看到学习时长，请谨慎设置',
	'⚠️如已清空/回退，请降低倍速至1倍'
];

// @ts-ignore
let top: Window = globalThis.top;

try {
	// @ts-ignore 任务点
	top.jobs = top.jobs || [];

	// @ts-ignore 当前视频
	top.currentMedia = top.currentMedia || undefined;

	// 加 try 是因为跨域面板无法操作
} catch {}

const state = {
	study: {
		videojs: Object.create({}),
		hacked: false,
		answererWrapperUnsetMessage: undefined as MessageElement | undefined,
		playbackRateWarningListenerId: 0
	},
	jfk: {
		current_win: null as Window | null,
		/** 弹窗被浏览器拦截时的重试函数（必须在真实用户点击事件中调用才能绕过拦截） */
		retry_open: undefined as (() => void) | undefined,
		/** 是否已调度 3 秒后的自动学习（防止多个 goNext 并发执行） */
		auto_next_pending: false
	}
};

type VideoQuizStrategy = 'random' | 'ignore' | 'normal';

type Attachment = {
	/** 只有当 module 为 音视频（并且已经播放完成）时才会有这个属性 */
	isPassed: boolean | undefined;
	/** 是否为任务点（音视频播放完成后此属性不存在） */
	job: boolean | undefined;
	/** 这里注意，如果当前章节测试不是任务点，则没有 jobid 或者未空字符串 */
	jobid?: string;
	property: {
		mid: string;
		/** 任务点id，固定存在 */
		_jobid: string;
		module: 'insertbook' | 'insertdoc' | 'insertflash' | 'work' | 'insertaudio' | 'insertvideo';
		name?: string;
		author?: string;
		bookname?: string;
		publisher?: string;
		title?: string;
	};
};

type Job = {
	mid: string;
	attachment: Attachment;
	func: { (): Promise<void> } | undefined;
};

export const CXProject = Project.create({
	name: '超星学习通',
	domains: [
		'chaoxing.com',
		'edu.cn',
		'org.cn',
		// 学银在线
		'xueyinonline.com',
		/** 其他域名 */
		'hnsyu.net',
		'qutjxjy.cn',
		'ynny.cn',
		'hnvist.cn',
		'fjlecb.cn',
		'gdhkmooc.com',
		'cugbonline.cn',
		'zjelib.cn',
		'cqrspx.cn',
		'neauce.com',
		'zhihui-yun.com',
		'cqie.cn',
		'ccqmxx.com',
		'ccqmxx.cn',
		'jxgmxy.com',
		'jnzyjsxy.cn',
		'smjyxy.cn',
		// 超星学习通PPT，2025下半年更新的PTT图书新域名
		'sslibrary.com',
		// 26年新增官方域名
		'xuexi365.com',
		'xatzy.cn',
		// 26 年底新域名
		'xuexitong.com'
	],
	scripts: {
		/**
		 * 创建超星独立脚本防止污染其他脚本环境
		 */
		env: new Script({
			name: '环境准备脚本',
			matches: [['所有页面', /.*/]],
			hideInPanel: true,
			onstart() {
				/**
				 * 于 4.9.20 后更新，出现顶层套壳页面跨域 :
				 * top : zjelib.cn <body>
				 * iframe : mooc1.xxx.zjelib.cn/.../mycourse/studentstudy/...  <iframe src=....>
				 * 导致top指向zjelib跨域无法访问，所以这里尝试寻找真正的top窗口对象，只有域名中包含 /mycourse/studentstudy 才是可操作的 top
				 */
				try {
					let _self = self;
					let _try_count = 10;
					while (_self.parent !== undefined && _try_count > 0) {
						if (_self.location.href.includes('/mycourse/studentstudy')) {
							top = _self;
							console.log('[ocsjs] top change to ' + top.location.href);
							break;
						} else {
							_try_count--;
							// @ts-ignore
							_self = _self.parent;
						}
					}
				} catch (e) {
					console.warn('[ocsjs] fail of find top');
					console.warn(e);
					// @ts-ignore
					top = globalThis.top;
				}
			}
		}),
		guide: new Script({
			name: '💡 使用提示',
			matches: [
				['首页', 'https://www.chaoxing.com'],
				['旧版个人首页', 'chaoxing.com/space/index'],
				['新版个人首页', 'chaoxing.com/base'],
				['学习页面', 'chaoxing.com/mycourse'],
				['新版学习页面', 'chaoxing.com/mooc2-ans/mycourse']
			],
			namespace: 'cx.guide',
			configs: {
				notes: {
					defaultValue: createSteps(['登录网课平台', '进入任意视频、作业/考试界面', '等待脚本自动运行']).outerHTML
				}
			},
			oncomplete() {
				if (['mycourse/studentstudy'].some((path) => location.href.includes(path))) {
					$message.success('已进入学习页面，请等待自动运行...');
					return;
				}
				if (self !== top) return;
				$message.info('请手动进入视频、作业、考试页面，脚本会自动运行。');
			},
			onrender({ panel }) {
				// 仅在油猴环境中显示设置跳转按钮（桌面软件等环境的脚本设置在其他平台/界面中显示）
				if ($gm.isInGMContext()) {
					/** 跳转到指定脚本面板 */
					const gotoPanel = (scriptKey: 'study' | 'work') => {
						const target = CXProject.scripts[scriptKey];
						// projectName 仅在面板渲染过时才被框架赋值，首次跳转需要手动补齐，
						// 否则 pin 会退化为按 namespace 匹配，可能选中到被隐藏的脚本面板
						target.projectName = CXProject.name;
						BackgroundProject.scripts.render.methods.pin(target);
					};
					panel.body.replaceChildren(
						h('hr'),
						$ui.button('👉 前往学习设置', {}, (btn) => {
							btn.style.marginRight = '12px';
							btn.onclick = () => gotoPanel('study');
						}),
						$ui.button('👉 前往作业设置', {}, (btn) => {
							btn.onclick = () => gotoPanel('work');
						})
					);
				}
			}
		}),
		study: new Script({
			name: '🖥️ 课程学习',
			namespace: 'cx.new.study',
			matches: [
				['任务点页面', '/knowledge/cards'],
				['阅读任务点', '/readsvr/book/mooc']
				// 旧版浏览器好像不能识别二级 iframe ， 所以不能使用 'work/doHomeWorkNew' 以及其他二级 iframe 来触发路由
			],
			configs: {
				notes: {
					defaultValue: $ui.notes([
						['任务点不是顺序执行，如果某一个任务没有动', '请查看是否有其他任务正在学习，耐心等待即可。'],
						'闯关模式请注意题库如果没完成，需要自己完成才能解锁章节。',
						'请勿凌晨刷课，部分学校课程可能会清空进度。',
						['⚠️目前超星倍速风控严重，如果高倍速', '被平台清空进度，请调到1-2倍速学习！']
					]).outerHTML
				},
				playbackRate: { ...playbackRate, attrs: { title: HIGHT_PLAYBACK_RATE_WARNS.join('\n') } },
				volume: volume,
				videoQuizStrategy: {
					label: '视频内题目',
					tag: 'select',
					options: [
						['random', '随机答题'],
						['ignore', '忽略'],
						['normal', '自动答题（实验性）']
					],
					attrs: {
						title: [
							'- 随机答题：默认，大部分用户不需要理会视频题目，正常播放视频完成后会自动跳转',
							'- 自动答题：（实验性）通过全局题库匹配视频内弹题，未匹配或题型不支持时尝试随机答题。当前此功能可能不稳定，如遇到弹题卡住或视频无法继续播放，请切换为随机答题或忽略并手动作答'
						].join('\n')
					},
					defaultValue: 'random' as VideoQuizStrategy
				},
				mode: {
					label: '跳转模式',
					tag: 'select',
					options: [
						['next', '完成后跳转下一节', '完成小节后，自动点击下一节按钮'],
						['job', '智能模式', '自动寻找任务点完成'],
						['manually', '完成后暂停，等待手动跳转', '适用于自己手动运行']
					],
					defaultValue: 'job' as 'next' | 'job' | 'manually'
				},
				restudy: {
					label: '复习模式',
					attrs: { title: '已经完成的视频继续学习', type: 'checkbox' },
					defaultValue: false
				},
				enables: {
					...dropdownStyle,
					label: '高级设置',
					attrs: { type: 'checkbox' },
					defaultValue: false
				},
				autoJumpToUnFinishJob: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '自动前往首个任务点',
					attrs: {
						type: 'checkbox',
						title:
							'进入学习界面后自动前往未完成的任务点，如果关闭则从当前任务点往下学习 （积分课、智慧课程等课程 建议关闭）'
					},
					defaultValue: true
				},
				forceLearn: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '强制学习',
					attrs: {
						title: '视频一般分为：非任务点、任务点、和已完成任务点，当遇到“非任务点”时需要开启此选项才会进行学习',
						type: 'checkbox'
					},
					defaultValue: false
				},
				backToFirstWhenFinish: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '完成全部后重新学习',
					attrs: {
						type: 'checkbox',
						title: '当章节已经学习完成至最后一章时，跳转到第一个章节重新开始学习。'
					},
					defaultValue: false
				},
				showTextareaWhenEdit: {
					elementClassName: 'config-details',
					label: '编辑时显示自定义编辑框',
					showIf: 'cx.new.study.enables',
					attrs: {
						type: 'checkbox',
						title:
							'超星默认禁止在编辑框中复制粘贴，开启此选项可以在文本框编辑时生成一个自定义编辑框进行编辑，脚本会将内容同步到编辑框中。'
					},
					defaultValue: true
				},
				notifyWhenHasFaceRecognition: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '出现人脸识别时通知我',
					attrs: {
						type: 'checkbox'
					},
					defaultValue: true
				},
				/**
				 *
				 * 开启的任务点
				 *
				 * media : 音视频
				 * ppt : 文档和书籍翻阅
				 * test : 章节测试
				 * read : 阅读
				 * live : 直播课
				 *
				 */
				enableMedia: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '视频/音频自动播放',
					attrs: { type: 'checkbox', title: '开启：音频和视频的自动播放' },
					defaultValue: true
				},
				reloadWhenError: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '视频加载失败时自动刷新重试',
					attrs: {
						type: 'checkbox',
						title:
							'检测到视频网络/格式加载失败时，自动刷新页面重试（最多 3 次），并弹出提示消息；重试失败后跳过当前视频。'
					},
					defaultValue: true
				},
				enablePPT: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: 'PPT/书籍自动完成',
					attrs: { type: 'checkbox', title: '开启：PPT/书籍自动翻阅' },
					defaultValue: true
				},
				enableChapterTest: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '章节测试自动答题',
					attrs: { type: 'checkbox', title: '开启：章节测试自动答题' },
					defaultValue: true
				},
				enableHyperlink: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '链接任务自动完成',
					attrs: { type: 'checkbox', title: '开启：链接任务自动完成' },
					defaultValue: true
				},
				jobSearchTimeOut: {
					elementClassName: 'config-details',
					showIf: 'cx.new.study.enables',
					label: '任务加载等待时长',
					attrs: {
						type: 'number',
						title: '（单位：秒）， 不填写默认智能判断、如果网络较慢可自定义等待时长，例如30s/60s',
						placeholder: '根据任务数量智能判断'
					},
					defaultValue: undefined as undefined | number
				}
			},
			onrender({ panel }) {
				if (!CommonProject.scripts.settings.cfg.answererWrappers?.length) {
					answerWrapperEmptyWarning(10);
				}

				// 高倍速警告
				this.offConfigChange(state.study.playbackRateWarningListenerId);
				state.study.playbackRateWarningListenerId =
					this.onConfigChange('playbackRate', (playbackRate) => {
						if (playbackRate > 1) {
							$modal.alert({
								title: '⚠️高倍速警告 （倍速 > 1）',
								content: $ui.notes(HIGHT_PLAYBACK_RATE_WARNS),
								maskCloseable: false,
								confirmButtonText: '我已知晓风险'
							});
						}
					}) || 0;
			},
			// 这里不使用 oncompelete ，如果某个资源一直在加载中，就会导致 oncomplete 一直无法触发，导致脚本无法运行，所以改为 onactive 只要匹配上就会触发
			async onactive() {
				/** iframe 跨域问题， 必须在 iframe 中执行 ， 所以脱离学习脚本运行。 */
				if (/\/readsvr\/book\/mooc/.test(location.href)) {
					// 26年上半学期新阅读任务点，计时翻页，达到一定时间才能翻下一页，这里等待时间然后执行翻页完成任务。
					if ($qs('#reader')) {
						// @ts-ignore
						require(['reader'], (_reader) => {
							waitForElement('.readerPager').then(() => {
								setTimeout(async () => {
									const jumper = $qs<HTMLSelectElement>('#pagejump');
									if (_reader?.goPage && jumper) {
										// 等待时间
										const timing = parseInt(new URL(location.href).searchParams.get('timing')?.toString() || '60') + 3;
										console.log(timing);
										await $.sleep(timing * 1000);
										/**
											 *  1:书名页
												2:版权页
												3:前言页
												4:目录页
												5:正文275页
												7:封底页
											*/
										jumper.value = '5';
										jumper.dispatchEvent(new Event('change'));
										console.log('已跳转正文页');
										await $.sleep(timing * 1000);
										jumper.value = '7';
										jumper.dispatchEvent(new Event('change'));
										console.log('已跳转封底页');
										await $.sleep(timing * 1000);
										$qsa('.readerPager')
											.filter((el) => el.style.zIndex === '101')[0]
											.click();
										console.log('阅读完成');
									}
								}, 3000);
							});
						});
					}
					// 普通阅读任务点，id 是 #ReadWeb
					else {
						$console.log('正在完成书籍/PPT...');
						setTimeout(() => {
							// @ts-ignore
							// eslint-disable-next-line no-undef
							readweb.goto(epage);
						}, 5000);
					}
					return;
				}

				// 主要处理
				if (/\/knowledge\/cards/.test(location.href)) {
					const updateMediaState = () => {
						// @ts-ignore
						if (top.currentMedia) {
							const rate = parseFloat(this.cfg.playbackRate.toString());
							// 倍速设置：仅当开启自动答题、视频受限且超过 2 倍速时跳过，
							// 避免被平台判定为拖动进度导致进度重置（2 倍速及以下安全）
							if (
								rate <= 2 ||
								this.cfg.videoQuizStrategy !== 'normal' ||
								// @ts-ignore
								!hasVideoSeekRestriction(top.currentMedia.ownerDocument as Document)
							) {
								// @ts-ignore
								top.currentMedia.playbackRate = rate;
							}
							// @ts-ignore 音量设置
							top.currentMedia.volume = this.cfg.volume;
						}
					};

					this.onConfigChange('playbackRate', updateMediaState);
					this.onConfigChange('volume', updateMediaState);

					await study({
						...this.cfg,
						playbackRate: parseFloat(this.cfg.playbackRate.toString())
					});
				}
			}
		}),
		work: new Script({
			name: '✍️ 作业考试脚本',
			matches: [
				['作业页面', '/mooc2/work/dowork'],
				['考试整卷预览页面', '/mooc2/exam/preview'],
				['作业完成界面', '/work/view'],
				['作业预览界面', '/work/preview']
			],
			namespace: 'cx.new.work',
			configs: { notes: workNotes },
			async oncomplete() {
				if (location.href.includes('/work/view')) {
					return $message.success({ content: '当前作业已完成，脚本将不再运行。', duration: 0 });
				}
				if (location.href.includes('/work/preview')) {
					return $message.success({ content: '当前作业属于预览模式（可能作答时间已过），自动答题结束。', duration: 0 });
				}
				// 先等待字体解密完成，否则第一题会以密文搜题导致乱码
				await ensureCxFontDecrypted();

				// https://mooc1.xuexitong.com/exam-ans/mooc2/exam/webmonitor?courseId
				// 人脸版本不允许执行，只是多了一个嵌套iframe，但是有包含   '/mooc2/exam/preview' ，防止双重触发下面考试。
				if (location.pathname.endsWith('/exam/webmonitor')) {
					return;
				}

				const isExam = [/\/exam\/preview/].some((reg) => reg.test(location.pathname));
				commonWork({
					mount_script: this,
					workerProvider: (opts) => workOrExamInPreviewMode(isExam ? 'exam' : 'work', opts)
				});
			}
		}),
		mobilelearn: new Script({
			name: '✍️ 任务列表',
			matches: [
				['任务列表首页', '/page/active/stuActiveList'],
				// 随堂练习域名一般为 mobilelearn.chaoxing.com
				['随堂练习页面', '/page/quiz/stu/answerQuestion2'],
				['随堂练习页面', 'page/quiz/stu/answerQuestion'],
				['问卷答题', '/page/questionnaire']
			],
			namespace: 'cx.new.mobilelearn',
			configs: { notes: workNotes },
			async oncomplete() {
				// 随堂练习
				if (location.href.includes('/page/quiz/stu/')) {
					await waitForElement('.left-question-list');
					await $.sleep(1000);
					// 先等待字体解密完成，否则第一题会以密文搜题导致乱码
					await ensureCxFontDecrypted();
					CORSUtils.pinWorkPanel();
					commonWork({
						iframe_control: true,
						workerProvider: (opts) => mobilelearn(opts)
					});
					return;
				}
				// 问卷调查
				else if (location.href.includes('/page/questionnaire')) {
					await waitForElement('.question-list');
					await $.sleep(1000);
					// 先等待字体解密完成，否则第一题会以密文搜题导致乱码
					await ensureCxFontDecrypted();
					CORSUtils.pinWorkPanel();
					commonWork({
						iframe_control: true,
						workerProvider: (opts) => questionnaire(opts)
					});
				}

				// 子 iframe 移除后无法自动关闭 msg 气泡消息，这里进入任务列表手动触发一次，移除搜题气泡
				CommonEvents.emitWorkerStateChange('close');
			}
		}),
		autoRead: new Script({
			name: '🖥️ 自动阅读',
			matches: [
				['阅读页面', '/ztnodedetailcontroller/visitnodedetail'],
				['课程目录', /chaoxing.com\/course\/\d+\.html/],
				['课程目录', /chaoxing.com\/mooc-ans\/course\/\d+\.html/],
				['积分课阅读课程目录', '/mooc-ans/zt/portal']
			],
			namespace: 'cx.new.auto-read',
			configs: {
				notes: {
					defaultValue: $ui.notes(['点击任意章节开始自动阅读', '阅读任务次日才会统计阅读时长']).outerHTML
				},
				restartAfterFinish: {
					label: '无限阅读',
					attrs: { type: 'checkbox', title: '阅读完成最后一章后从头第一章继续阅读' },
					defaultValue: false
				}
			},
			oncomplete() {
				// 置顶
				BackgroundProject.scripts.render.methods.pin(this);
				$message.info('请手动点击任意章节开始自动阅读');

				// 自动进入章节功能，如果不是阅读页面则自动进入
				if (location.href.includes('/ztnodedetailcontroller/visitnodedetail') === false) {
					startAtFirst();
					return;
				}

				let top = 0;
				const interval = setInterval(() => {
					top += (document.documentElement.scrollHeight - window.innerHeight) / 60;
					window.scrollTo({
						behavior: 'smooth',
						top: top
					});
				}, 1000);

				setTimeout(() => {
					clearInterval(interval);
					// 下一页
					const next = $qs('.nodeItem.r i');
					if (next) {
						next.click();
					} else {
						if (this.cfg.restartAfterFinish) {
							setTimeout(() => startAtFirst(), 3000);
							$message.info({ content: '即将重新从头开始阅读', duration: 10 });
							$console.log('即将重新从头开始阅读');
						} else {
							$message.success({ content: '阅读任务已完成', duration: 0 });
							$console.log('未检测到下一页');
						}
					}
				}, (60 + 3) * 1000);

				// 点击第一个章节
				function startAtFirst() {
					const texts = $qsa('.course_section .chapterText');
					if (texts.length) {
						texts[0].click();
					}
				}
			}
		}),
		/**
		 * 有时候进入课程会默认在，任务页面，会出现任务为空，部分用户会以为没有章节任务，所以添加此脚本
		 */
		pageRedirect: new Script({
			name: '章节页面自动切换脚本',
			matches: [['课程任务页面', 'pageHeader=0']],
			hideInPanel: true,
			async oncomplete() {
				if (top === window) {
					const a = $qs('a[title="章节"]');
					if (a) {
						await $.sleep(1000);
						// 跳转到最新版本的超星
						a.click();
						$message.info({
							content: '已经为您自动切换到章节列表页面，手动进入任意章节即可开始自动学习！'
						});
					}
				}
			}
		}),
		versionRedirect: new Script({
			name: '版本切换脚本',
			matches: [
				['', 'mooc2=0'],
				['', 'mycourse/studentcourse'],
				['', 'work/getAllWork'],
				['', 'work/doHomeWorkNew'],
				['', 'exam/test\\?']
			],
			hideInPanel: true,
			async oncomplete() {
				if (top === window) {
					$message.warn({
						content:
							'OCS网课助手不支持旧版超星, 即将切换到超星新版, 如有其他第三方插件请关闭, 可能有兼容问题导致频繁切换。',
						duration: 0
					});
					// 跳转到最新版本的超星
					await $.sleep(2000);

					// 检测是否有人脸识别
					await waitForFaceRecognition();

					const experience = $qs('.experience');
					if (experience) {
						experience.click();
					} else {
						const newUrl = new URL(window.location.href);
						if (window.location.href.includes('mooc-ans/mycourse/studentstudy')) {
							newUrl.pathname = '/mycourse/studentstudy';
						}
						const params = newUrl.searchParams;
						let changed = false;
						if (params.get('mooc2') !== '1') {
							params.set('mooc2', '1');
							changed = true;
						}

						// 兼容考试切换
						if (params.get('newMooc') !== 'true') {
							params.set('newMooc', 'true');
							changed = true;
						}
						if (changed) window.location.replace(newUrl);
					}
				}
			}
		}),
		singlePageExam: new Script({
			name: '✍️ 考试脚本',
			hideInPanel: true,
			matches: [
				['新版考试页面', 'exam-ans/exam/test/reVersionTestStartNew'],
				// 2023/9月 新增
				['新版考试页面2', 'mooc-ans/exam/test/reVersionTestStartNew']
			],
			configs: {
				notes: workNotes,
				jumpPeriod: {
					label: '答题前后间隔（秒）',
					attrs: {
						type: 'number',
						min: 1,
						step: 1,
						max: 60,
						title: '答题完成前/后的等待时间，可控制答题速度，1即为最快。'
					},
					defaultValue: 3,
					suffixSlot: (_, el) => createConfigResetBtn(el)
				}
			},
			methods() {
				return {
					isSinglePageExamMode: () =>
						$qs($gm.unsafeWindow.document, '.mark_info')?.textContent?.includes('不允许整卷预览')
				};
			},
			onrender() {},
			async oncomplete() {
				// 在此界面运行时才显示脚本操作界面
				this.showPanel();

				if (this.methods.isSinglePageExamMode()) {
					this.setNotes(
						$ui.notes([
							['当前考试模式为【单题逐页】', '可手动点击右侧题号从任意位置自动答题'],
							['如果发现题目未完成请点击任意未完成题目，可重新答题']
						]).outerHTML
					);
					BackgroundProject.scripts.render.methods.pin(this);
					// 先等待字体解密完成，否则第一题会以密文搜题导致乱码
					await ensureCxFontDecrypted();
					commonWork({
						mount_script: this,
						// 因为超星是每个题目一个页面，这里加快开始速度，避免等待，默认5秒，这里加快为默认3秒间隔
						start_delay_seconds: this.cfg.jumpPeriod,
						workerProvider: (opts) => examSinglePage({ ...opts, ...{ period: this.cfg.jumpPeriod }, thread: 1 })
					});
					return;
				}

				// 跳转到 work 脚本自动答题
				$message.info({ content: '即将跳转到整卷预览页面进行考试。' });
				setTimeout(() => {
					// 没有 $gm.unsafeWindow.topreview 函数说明为人脸版本考试，人脸版本考试会附带两个 iframe，顶层是一个包含考试链接url的人脸嵌套界面。
					$gm.unsafeWindow.topreview?.();
				}, 3000);
			}
		}),
		rateHack: new Script({
			name: '屏蔽倍速限制',
			hideInPanel: true,
			matches: [['', '/ananas/modules/video/']],
			onstart() {
				rateHack();
			}
		}),
		copyHack: new Script({
			name: '屏蔽复制粘贴限制',
			hideInPanel: true,
			matches: [['所有页面', /.*/]],
			methods() {
				return {
					/** 解除输入框无法复制粘贴 */
					hackEditorPaste() {
						try {
							const instants = $gm.unsafeWindow?.UE?.instants || [];
							for (const key in instants) {
								const ue = instants[key];

								/**
								 * 新建一个文本框给用户编辑，然后同步到超星编辑器，防止http下浏览器无法读取剪贴板
								 */

								// eslint-disable-next-line no-proto
								if (ue?.textarea) {
									ue.body.addEventListener('click', async () => {
										// http 下无法读取剪贴板，通过弹窗让用户输入然后同步到编辑器
										if (CXProject.scripts.study.cfg.showTextareaWhenEdit) {
											const defaultText = ue.body.innerText;
											$modal.prompt({
												content:
													'请在此文本框进行编辑，防止超星无法复制粘贴。(如需关闭请前往设置: 课程学习-编辑时显示自定义编辑框)',
												width: 800,
												inputDefaultValue: defaultText || '',
												modalInputType: 'textarea',
												onConfirm: (val = '') => {
													const paragraph = document.createElement('p');
													paragraph.innerText = val;
													ue.setContent(paragraph.outerHTML);
												}
											});
										}
									});

									if ($gm.unsafeWindow.editorPaste) {
										ue.removeListener('beforepaste', $gm.unsafeWindow.editorPaste);
									}
									if ($gm.unsafeWindow.myEditor_paste) {
										ue.removeListener('beforepaste', $gm.unsafeWindow.myEditor_paste);
									}
								}
							}
						} catch {}
					}
				};
			},
			oncomplete() {
				const hackInterval = setInterval(() => {
					if (typeof $gm.unsafeWindow.UE !== 'undefined') {
						clearInterval(hackInterval);
						this.methods.hackEditorPaste();
						console.log('已解除输入框无法复制粘贴限制');
					}
				}, 500);
			}
		}),
		studyDispatcher: new Script({
			name: '课程学习调度器',
			matches: [['课程学习页面', '/mycourse/studentstudy']],
			namespace: 'cx.new.study-dispatcher',
			hideInPanel: true,
			async oncomplete() {
				let chapters = await CXAnalyses.waitForChapterInfos();

				const params = new URLSearchParams(window.location.href);
				const mooc = params.get('mooc2');
				/** 切换新版 */
				if (mooc === null) {
					params.set('mooc2', '1');
					window.location.replace(decodeURIComponent(params.toString()));
					return;
				}

				// 积分课不执行跳转和滚动
				if (CXProject.scripts.jfk.methods.isJFK(location.href)) {
					CXProject.scripts.jfk.cfg.study_status = 'studying';
					return;
				}

				// 寻找需要运行的任务
				if (CXProject.scripts.study.cfg.autoJumpToUnFinishJob) {
					// 过滤掉已完成的章节
					chapters = chapters.filter((chapter) => chapter.unFinishCount !== 0);

					if (chapters.length === 0) {
						$message.warn({ content: '页面任务点数量为空! 请刷新重试!' });
					} else {
						const params = new URLSearchParams(window.location.href);
						const courseId = params.get('courseId');
						const classId = params.get('clazzid');
						//  进入需要进行的章节，并且当前章节未被选中
						if ($qsa(`.posCatalog_active[id="cur${chapters[0].chapterId}"]`).length === 0) {
							$gm.unsafeWindow.getTeacherAjax(courseId, classId, chapters[0].chapterId);
						}
						await $.sleep(1000);
					}
				}

				// 自动滚动
				await $.sleep(1000);
				CXAnalyses.scrollToActiveChapter();
			}
		}),
		cxSecretFontRecognize: new Script({
			name: '繁体字识别',
			hideInPanel: true,
			matches: [
				['题目页面', 'work/doHomeWorkNew'],
				['考试整卷预览', '/mooc2/exam/preview'],
				['作业', '/mooc2/work/dowork']
			],
			onstart() {
				// 页面加载即预下载特征表到缓存（不等 DOM 渲染），破解时无需等待网络
				loadRefTable(CX_SECRET_REF_TABLE_URL).catch(() => undefined);
			},
			async oncomplete() {
				await ensureCxFontDecrypted();
			}
		}),
		// 积分课
		jfk: new Script({
			name: '🖥️ 积分课自动学习',
			matches: [
				['积分课页面', '/plaza/?'],
				['积分课列表界面', '/plaza/knowledge-all'],
				['已完成的积分课界面', 'nodedetailcontroller/visitnodedetail']
			],
			namespace: 'cx.jfk.study',
			configs: {
				notes: {
					defaultValue: $ui.notes([
						'点击下列任意积分课程，开始自动学习',
						['可切换到 “必学” 分类然后刷新界面', '即可自动学 "必学" 任务']
					]).outerHTML
				},
				// 积分课的课程ID记录，使用该字段可判断课程是否为积分课
				jfk_course_records: {
					defaultValue: [] as string[]
				},
				study_records: {
					defaultValue: {
						index: 0,
						knowledge_filters_id: ''
					}
				},
				study_status: { defaultValue: 'pending' as 'pending' | 'studying' | 'finish' | 'daily_finish' }
			},
			methods() {
				const getCourseList = () => {
					return [
						// 首页推荐积分课
						...$qsa('#recommend-knowledge li.list'),
						// 自选积分课
						...$qsa('#knowledgeList li.list')
					];
				};
				const getCourseName = (element?: HTMLElement) => {
					return element?.querySelector('.book-name')?.textContent || '未知课程';
				};
				const gotoCourse = (element?: HTMLElement) => element?.querySelector<HTMLElement>('.book-name')?.click();
				return {
					isJFK: (url: string) => {
						const search = new URL(url).searchParams;
						const courseId = search.get('courseId') || search.get('courseid') || '';
						return !!courseId && this.cfg.jfk_course_records.includes(courseId.toString());
					},
					getCourseList: getCourseList,
					getCourseName: getCourseName,
					gotoCourse: gotoCourse,
					isFinished: (item: HTMLElement) => !!item.querySelector('.finished'),
					getCurrentCourseName: () =>
						this.methods.getCourseName(this.methods.getCourseList().at(this.cfg.study_records.index)),
					renderCurrentJobName: async () => {
						await waitForElement(() => getCourseList()[0]);
						const curr = getCourseList().at(this.cfg.study_records.index);
						// 弹窗被拦截且当前没有学习窗口时，提供手动重试入口
						const blocked = !!state.jfk.retry_open && !state.jfk.current_win;
						this.panel?.body.replaceChildren(
							h('div', { className: 'card' }, [
								h('hr'),
								state.jfk.current_win ? h('span', { innerHTML: loadingSpinSvg }) : '',
								(state.jfk.current_win ? '正在学习' : '上次在学') + '：',
								h('br'),
								getCourseName(curr),
								...(state.jfk.current_win
									? [
											$ui.button('关闭', {
												style: { marginLeft: '12px' },
												onclick: () => {
													state.jfk.current_win?.close();
													$modal.alert({
														title: '提示',
														content: '学习窗口已关闭，脚本将无法继续自动学习。如需恢复自动学习，请刷新页面后重新运行。'
													});
												}
											})
									  ]
									: [
											...(blocked
												? [
														h('div', {
															style: { color: '#e6a23c', margin: '4px 0px' },
															innerText: '⚠️ 学习窗口被浏览器拦截'
														})
												  ]
												: []),
											blocked
												? $ui.button('重新打开', {
														style: { marginLeft: '12px' },
														onclick: () => state.jfk.retry_open?.()
												  })
												: // 自动学习已接管流程，不再提供 “继续学习” 按钮，防止与 3 秒自动调度并发执行 goNext
												state.jfk.auto_next_pending
												? h('div', {
														style: {
															margin: '8px 0px',
															padding: '4px',
															borderRadius: '4px',
															backgroundColor: '#ecf5ff',
															color: '#409eff',
															fontSize: '12px'
														},
														innerText: '⏳ 3S 后即将开始自动学习，无需手动操作'
												  })
												: h('div', {
														style: {
															margin: '8px 0px',
															padding: '4px',
															color: '#909399',
															fontSize: '12px'
														},
														innerText: '自动学习未在运行，刷新页面可重新开始'
												  })
									  ])
							])
						);
					}
				};
			},
			async onrender() {
				if (location.href.includes('nodedetailcontroller/visitnodedetail')) {
					return;
				}
				this.methods.renderCurrentJobName();
			},
			async oncomplete() {
				// 如果积分课程已完成，则会显示这个url ： https://mooc1-1.chaoxing.com/nodedetailcontroller/visitnodedetail?knowledgeId=xxxx&courseId=xxxx
				if (location.href.includes('nodedetailcontroller/visitnodedetail')) {
					// 直接标记已完成
					CXProject.scripts.jfk.cfg.study_status = 'daily_finish';
					return;
				}

				BackgroundProject.scripts.render.methods.pin(this);
				const courseId = new URL(location.href).searchParams.get('courseId');
				if (courseId) {
					this.cfg.jfk_course_records.push(courseId);
					this.cfg.jfk_course_records = Array.from(new Set(this.cfg.jfk_course_records));
				}

				/**
				 * 判断学习界面是否与上次一致，不一致则为切换分类，重置索引
				 */
				const knowledge_filters_id = $qs<any>('.filter-lists .active')?.value || 'homepage';
				if (knowledge_filters_id !== this.cfg.study_records.knowledge_filters_id) {
					this.cfg.study_records.knowledge_filters_id = knowledge_filters_id;
					this.cfg.study_records.index = 0;
				}

				this.cfg.study_status = 'pending';
				const _open = $gm.unsafeWindow.open;
				/** 通过 unsafeWindow 上的原始 open 打开窗口（站点 hook 的 open 可能已被覆盖） */
				const opener = (...args: any[]) => Reflect.apply(_open, $gm.unsafeWindow, args) as Window | null;
				/** 记录最近一次被拦截的 window.open 参数，用于面板 “重新打开” 按钮手动重试 */
				let blocked_args: any[] | undefined;

				/**
				 * 在真实用户点击事件中重试打开学习窗口。
				 * 真实点击会让浏览器进入用户激活（transient activation）状态，可绕过弹窗拦截。
				 */
				const retryOpen = () => {
					if (!blocked_args) {
						return;
					}
					const win = retryOpenWindow({ openArgs: blocked_args, opener });
					if (win) {
						blocked_args = undefined;
						state.jfk.retry_open = undefined;
						state.jfk.current_win = win;
					}
					this.methods.renderCurrentJobName();
				};

				/** 弹窗被拦截时自动弹出引导弹窗，引导用户允许弹窗或手动重试 */
				const showBlockedModal = () => {
					if (!blocked_args) {
						return;
					}
					showPopupBlockedGuide({
						openArgs: blocked_args,
						opener,
						siteName: 'chaoxing.com',
						confirmText: '重新打开',
						cancelText: '取消自动学习'
					}).then((result) => {
						if (result.action === 'retry-success') {
							blocked_args = undefined;
							state.jfk.retry_open = undefined;
							state.jfk.current_win = result.win;
						} else {
							$msgwc.warn('已取消自动学习，可手动点击课程继续。');
						}
						this.methods.renderCurrentJobName();
					});
				};

				$gm.unsafeWindow.open = (...args: any[]) => {
					// 过滤掉不是积分课的链接
					if (
						['/nodedetailcontroller/visitnodedetail?knowledgeId=', '/mycourse/studentstudy', '/mycourse/transfer'].some(
							(url) => String(args[0]).includes(url)
						) === false
					) {
						return opener(...args);
					}

					// 当日积分已满的情况会触发这个URL，仅为预览课程，无法执行学习
					if (['/nodedetailcontroller/visitnodedetail?knowledgeId='].some((url) => String(args[0]).includes(url))) {
						// 关闭继续学习功能

						return opener(...args);
					}

					this.cfg.study_status = 'pending';
					const win = opener(...args);
					if (isPopupBlocked(win)) {
						// 弹窗被拦截（脚本自动点击不属于用户操作，浏览器无用户激活状态）
						blocked_args = args;
						state.jfk.current_win = null;
						// 面板中提供 “重新打开” 入口（真实用户点击可绕过拦截）
						state.jfk.retry_open = retryOpen;
						showBlockedModal();
					} else {
						blocked_args = undefined;
						state.jfk.retry_open = undefined;
						state.jfk.current_win = win;
					}
					this.methods.renderCurrentJobName();
					return win;
				};

				setInterval(() => {
					const win = state.jfk.current_win;
					if (!win) {
						return;
					}
					let closed = false;
					try {
						// 窗口跨域导航后 closed 属性依然可安全读取
						closed = win.closed;
					} catch {
						// 窗口对象已失效（如 Firefox dead object），视为已关闭
						closed = true;
					}
					if (closed) {
						state.jfk.current_win = null;
						this.methods.renderCurrentJobName();
					}
				}, 300);

				await waitForElement(() => this.methods.getCourseList()[0]);

				const goNext = async () => {
					let next: HTMLElement | undefined;
					const getPageNext = () => {
						const list = this.methods.getCourseList();
						return list.find((item, i) => i > this.cfg.study_records.index && this.methods.isFinished(item) === false);
					};
					// 分类界面
					if (location.href.includes('/knowledge-all')) {
						const FIND_DEEP_COUNT = 10;
						let count = 0;
						const findNextCourse = async (): Promise<HTMLElement | undefined> => {
							if (count >= FIND_DEEP_COUNT) {
								throw new Error('当前寻找任务尝试次数过多、请切换其他分类尝试。');
							}
							const next = getPageNext();
							if (!next) {
								$message.info('正在寻找任务点中...');
								// 下一页
								const arrow = $qsa('.arrow').find((e) => e.innerText.trim() === '下一页');
								if (arrow) {
									count++;
									arrow.click();
									await waitForElement(() => this.methods.getCourseList()[0]);
									await $.sleep(2000);
									return await findNextCourse();
								}
							}
							return next;
						};
						next = await findNextCourse();
					}
					// 首页界面
					else {
						next = getPageNext();
					}

					if (!next) {
						const msg = '当前页面全部积分课已学习完毕！如需继续学习请切换分类，然后刷新界面。';
						$msgwc.success({ content: msg, duration: 0 });
						CommonProject.scripts.settings.methods.notificationBySetting(msg, { duration: 0 });
						return;
					} else {
						$msgwc.info('将自动学习下一个积分课程：' + this.methods.getCourseName(next));
					}
					state.jfk.current_win?.close();
					this.methods.gotoCourse(next);
					return next;
				};

				/**
				 * 调度 3 秒后自动学习下一个未完成积分课。
				 * 重复调度会被忽略（auto_next_pending 标志），防止多个 goNext 并发执行。
				 * @param opts.replaceCurrent 完成事件触发的调度：当前窗口仍打开着，允许替换；
				 *                            页面加载触发的调度：已有学习窗口时跳过
				 */
				const scheduleNext = (opts: { replaceCurrent?: boolean } = {}) => {
					if (state.jfk.auto_next_pending) {
						return;
					}
					state.jfk.auto_next_pending = true;
					this.methods.renderCurrentJobName();
					setTimeout(() => {
						state.jfk.auto_next_pending = false;
						// 已有学习窗口、或上一个会话遗留的学习窗口仍在学习中（配置仍为 studying）时不自动跳转
						if (this.cfg.study_status === 'studying' || (!opts.replaceCurrent && state.jfk.current_win)) {
							this.methods.renderCurrentJobName();
							return;
						}
						goNext()
							.then((result) => {
								this.methods.renderCurrentJobName();
							})
							.catch((err) => $msgwc.error({ content: String(err), duration: 0 }));
					}, 3000);
				};

				this.onConfigChange('study_status', (cur) => {
					if (cur === 'daily_finish') {
						$msgwc.success({ content: '当日学习积分已满，请改日再进行学习。', duration: 0 });
						$modal.alert({ content: '✅ 当日学习积分已满，请改日再进行学习。', maskCloseable: false });
						this.cfg.study_status = 'pending';
					} else if (cur === 'finish') {
						$msgwc.success('积分课已完成：' + this.methods.getCurrentCourseName());
						this.cfg.study_status = 'pending';
						$msgwc.info('三秒后将自动学习下一个积分课程');
						// 刚完成的窗口仍打开着，调度时需允许替换当前窗口
						scheduleNext({ replaceCurrent: true });
					} else if (cur === 'studying') {
						$msgwc.info('正在学习积分课：' + this.methods.getCurrentCourseName());
					}
				});

				/**
				 * 页面加载完成后自动学习下一个未完成积分课。
				 * 该真实窗口的打开同时充当弹窗权限探测：
				 * 若被浏览器拦截，上方 window.open hook 会自动弹出 “允许弹窗” 引导（showPopupBlockedGuide），
				 * 用户允许弹窗或点击 “重新打开” 后即可开始全自动学习。
				 */
				scheduleNext();

				/**
				 * 自动绑定然后记录学习数据
				 */
				const list = this.methods.getCourseList();
				for (let index = 0; index < list.length; index++) {
					const element = list[index];
					const i = index;
					element.addEventListener('click', () => {
						this.cfg.study_records.index = i;
						console.log(element);
					});
				}
			}
		})
	}
});

/** 学习通填空框按文本判分，将独立的数值分数写为 a/b。 */
function formatCompletionAnswer(answer: string): string {
	const text = answer.trim();
	const delimiters = [
		['$$', '$$'],
		['$', '$'],
		['\\(', '\\)'],
		['\\[', '\\]']
	];
	const wrapper = delimiters.find(([open, close]) => text.startsWith(open) && text.endsWith(close));
	const formula = wrapper ? text.slice(wrapper[0].length, -wrapper[1].length).trim() : text;
	const fraction = /^([+-]?)\s*\\[dt]?frac\s*\{\s*([+-]?\d+(?:\.\d+)?)\s*\}\s*\{\s*([+-]?\d+(?:\.\d+)?)\s*\}$/.exec(
		formula
	);
	if (!fraction) return answer;
	const [, sign, numerator, denominator] = fraction;
	if (sign && /^[+-]/.test(numerator)) return answer;
	return sign + numerator + '/' + denominator;
}

function createWorkOrExamTitleTransform(redundanceWordsText: string) {
	// 处理作业和考试题目的方法
	const titleTransform = (titles: (HTMLElement | null)[]): { text: string; images: string[] } => {
		// 是否为多个小题的题目
		const is_multiple_question = titles.length > 1;
		const images: string[] = [];
		const optimizationTitle = titles
			.map((el, i) => {
				if (el) {
					const titleCloneEl = el.cloneNode(true) as HTMLElement;
					const childNodes = titleCloneEl.childNodes;
					// 一般多小题题目只有第一个 title 存在题型文本
					if (i === 0) {
						// 删除序号
						childNodes[0]?.remove();
						// 删除题型
						childNodes[0]?.remove();
					}
					// 结构化遍历提取文本与图片 URL（不改造 DOM、不读 innerText）
					const extracted = extractTextWithImages(titleCloneEl);
					images.push(...extracted.images);
					return extracted.text;
				}
				return '';
			})
			.join('\n');

		const text = removeRedundantWords(
			StringUtils.of(optimizationTitle)
				.nowrap(is_multiple_question ? '\n' : ' ')
				.nospace()
				.toString()
				.trim(),
			redundanceWordsText.split('\n')
		);
		return { text, images };
	};

	return {
		titleTransform,
		/** 仅供 simplifyWorkResult 等只需文本的调用方使用 */
		titleText: (titles: (HTMLElement | null)[]) => titleTransform(titles).text
	};
}

export function collectWorkOrExamElements(type: 'work' | 'exam', previewMode: boolean) {
	const elements: PrecomputedElements<any>[] = [];

	$qsa('.questionLi').forEach((root) => {
		const matchedTypeInput = resolveCxQuestionTypeInput(getCxQuestionTypeInputs(root, type));
		const questionType =
			(matchedTypeInput ? getQuestionType(parseInt(matchedTypeInput.value)) : undefined) || 'unknown';

		const titles = getWorkOrExamTitles(root, previewMode);

		if (questionType === 'reader') {
			// 兼容不同考试/作业 类型的阅读理解
			const readingItems = $qsa(
				root,
				[
					'[class*=readingItem]',
					// 整卷预览下的阅读理解选择器
					'.reading_answer'
				].join(', ')
			);
			elements.push(
				...readingItems.map((item) => {
					// 创建新 input type，走选择题复用流程
					const readingTypeInput = h('input', { value: item.getAttribute('qtype') || '0' });
					readingTypeInput.setAttribute('type', 'hidden');
					// answertype1234 为正则匹配格式设定，不代表其他意义
					readingTypeInput.setAttribute('name', 'answertype1234');
					readingTypeInput.setAttribute('value', item.getAttribute('qtype') || '0');
					return {
						root: item,
						type: [readingTypeInput],
						titles: [...titles, $qs(item, '.reader_answer_tit')],
						options: $qsa(item, '.stem_answer .answer_p, .textDIV, .eidtDiv')
					};
				})
			);
		} else if (questionType === 'fill') {
			elements.push({
				root,
				type: [matchedTypeInput],
				titles: [
					...titles,
					// 手动构建防止格式错乱
					...$qsa(root, '.filling_answer').map((option, i) =>
						h(
							'span',
							`(${i + 1}) \n${$qsa(
								option,
								[
									'.stem_answer > div[qtype]',
									// 整卷预览下的选择器，或者是无类型的小节选项
									'.stem_answer .answer_p'
								].join(', ')
							)
								.map((o) => `${o.innerText || ''}`)
								.filter(Boolean)
								.join(' , ')}`
						)
					)
				],
				options: [] // 将选项并入题目中 $qsa(root, '.filling_answer')
			});
		} else {
			elements.push({
				root,
				type: [matchedTypeInput],
				titles,
				options: $qsa(root, '.answerBg .answer_p, .textDIV, .eidtDiv')
			});
		}
	});

	return elements;
}

function createWorkOrExamWorker(
	{ answererWrappers, period, thread, answerSeparators }: CommonWorkOptions,
	elements: PrecomputedElements<any>[],
	titleTransform: (titles: (HTMLElement | null)[]) => { text: string; images: string[] },
	resultHandlers: Pick<WorkOptions<any>, 'onQuestionDetected' | 'onResultsInit' | 'onResultsUpdate'>
) {
	// 这里跟章节测试的连线题不一样，章节测试是新版连线题
	/** 新建答题器 */
	const worker = new OCSWorker({
		elements,
		thread: thread ?? 1,
		answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
		/** 默认搜题方法构造器 */
		answerer: createCommonAnswerer({
			titleTransform: (elements, ctx) => {
				ctx.type = ctx.type || (resolveCxElementQuestionType(elements) as any) || 'unknown';
				if (elements.titles) {
					return titleTransform(elements.titles);
				}
				return '';
			},
			optionsTransform: (elements, ctx) => {
				if (ctx.type === 'completion') return '';
				const optResults = (ctx.elements.options ?? []).filter(Boolean).map((o: any) => extractTextWithImages(o));
				return {
					text: optResults.map((r) => r.text).join('\n'),
					cacheOptions: optResults.map((r) => r.text),
					images: optResults.flatMap((r) => r.images)
				};
			},
			answererWrappers,
			period
		}),

		work: async (ctx) => {
			const { elements, searchInfos } = ctx;

			// 在非预览模式下会出现多个干扰项 type，这里提取正确的
			const type = resolveCxElementQuestionType(elements);
			if (type && (type === 'completion' || type === 'multiple' || type === 'judgement' || type === 'single')) {
				const resolver = createDefaultQuestionResolver(ctx, (o) => extractTextWithImages(o).text)[type];
				return await resolver(searchInfos, elements.options as HTMLElement[], async (type, answer, option) => {
					// 如果存在已经选择的选项
					if (type === 'judgement' || type === 'single' || type === 'multiple') {
						if (option?.parentElement && $qsa(option.parentElement, '[class*="check_answer"]').length === 0) {
							option.click();
							await $.sleep(500);
						}
					} else if (type === 'completion' && answer.trim()) {
						const formatted = formatCompletionAnswer(answer);
						const text = option?.querySelector('textarea');
						const textareaFrame = option?.querySelector('iframe');
						if (text) {
							text.value = formatted;
						}
						if (textareaFrame?.contentDocument) {
							textareaFrame.contentDocument.body.innerHTML = formatted;
						}
						if (option?.parentElement?.parentElement) {
							/** 如果存在保存按钮则点击 */
							$qs(option?.parentElement?.parentElement, '[onclick*=saveQuestion]')?.click();
							await $.sleep(500);
						}
					}
				});
			}
			// 连线题自定义处理
			else if (type && type === 'line') {
				const lineAnswerInput = $qsa(ctx.root, '.line_answer input[name^=answer]');
				const lineSelectBox = $qsa(ctx.root, '.line_answer_ct .selectBox ');
				// 第二组（右侧列表）图片顺序对应字母 A、B、C...
				const secondGroupImages = getCxLineSecondGroupImages(ctx.root);
				for (const answers of searchInfos.map((info) => info.results.map((res) => res.answer))) {
					let ans = answers;
					if (ans.length === 1) {
						ans = splitAnswer(ans[0]);
					}
					if (
						ans.filter(Boolean).length !== 0 &&
						lineAnswerInput &&
						ans.filter(Boolean).length === lineSelectBox.length
					) {
						// 先将答案映射为第二组选项字母（支持图片占位符），全部可解析才执行选择
						const resolved = ans.map((item) => resolveCxLineAnswer(elements.titles, secondGroupImages, item));
						if (resolved.every((item): item is string => !!item)) {
							//  选择答案
							for (let index = 0; index < lineSelectBox.length; index++) {
								const box = lineSelectBox[index];
								$qs(box, `li[data=${resolved[index]}] a`)?.click();
								await $.sleep(200);
							}

							return { finish: true };
						}
					}
				}

				return { finish: false };
			}
			// 完形填空
			else if (type && type === 'fill') {
				return await commonReaderAndFillHandle(
					searchInfos,
					$qsa(ctx.root, '.filling_answer').map((filling) =>
						$qsa(filling, '.stem_answer > div[qtype], .stem_answer .answer_p')
					),
					(el) => !!$qs(el.parentElement!, '.check_answer')
				);
			}

			return { finish: false };
		},
		...resultHandlers
	});

	return worker;
}

function workOrExamInPreviewMode(type: 'work' | 'exam' = 'work', opts: CommonWorkOptions) {
	$message.info(`开始${type === 'work' ? '作业' : '考试'}`);
	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'cx'
	});

	const { titleTransform, titleText } = createWorkOrExamTitleTransform(opts.redundanceWordsText);
	const worker = createWorkOrExamWorker(opts, collectWorkOrExamElements(type, true), titleTransform, {
		/** 元素准备完毕后回调（仅一次）：整卷模式填充全部题目，面板立即显示全部题目 */
		async onResultsInit(_curr, _index, res) {
			await CommonProject.scripts.workResults.methods.fillAll(res.map((r, i) => simplifyWorkResult(r, titleText, i)));
		},
		/** 完成答题后 */
		async onResultsUpdate(current, index) {
			await CommonProject.scripts.workResults.methods.update(index, simplifyWorkResult(current, titleText, index));
		}
	});

	runWorkOrExamInPreviewMode(worker);
	return worker;
}

/** 超星单题逐页真实题号（0 基）：优先读 .mark_name 起始编号，start 隐藏域作为回退。 */
export function getCxSinglePageQuestionIndex(doc: Document = document): number | undefined {
	const marker = doc.querySelector('.questionLi .mark_name')?.textContent?.match(/^\s*(\d+)\s*[.、]/);
	if (marker) {
		return parseInt(marker[1], 10) - 1;
	}
	const startValue = doc.querySelector<HTMLInputElement>('input[name="start"]')?.value.trim();
	if (startValue) {
		const start = Number(startValue);
		if (Number.isInteger(start) && start >= 0) {
			return start;
		}
	}
	return undefined;
}

/** 单页逐题仅用于禁止整卷预览的考试，作业统一走 workOrExamInPreviewMode。 */
function examSinglePage(opts: CommonWorkOptions) {
	$message.info('开始考试');
	const { titleTransform, titleText } = createWorkOrExamTitleTransform(opts.redundanceWordsText);
	const worker = createWorkOrExamWorker(opts, collectWorkOrExamElements('exam', false), titleTransform, {
		/** 检测到题目时在结果面板提前占位“等待搜索中”，序号始终读取当前页面真实题号 */
		onQuestionDetected(current) {
			updateDynamicResult(current, titleText, getCxSinglePageQuestionIndex());
		},
		/** 逐题更新（等待搜索中→等待答题中→已答题/失败），重答同一题号时覆盖原结果 */
		onResultsUpdate(current) {
			updateDynamicResult(current, titleText, getCxSinglePageQuestionIndex());
		}
	});

	runExamSinglePage(worker, opts.period);
	return worker;
}

function runWorkOrExamInPreviewMode(worker: OCSWorker<any>) {
	worker
		.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug })
		.then(() => {
			$message.info({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
			worker.emit('done');
		})
		.catch((err) => {
			console.error(err);
			$message.error('答题程序发生错误 : ' + err.message);
		});
}

function runExamSinglePage(worker: OCSWorker<any>, jump_period = 3) {
	const getNextBtn = () => $qs('[onclick="getTheNextQuestion(1)"]');

	(async () => {
		while (worker.isClose === false) {
			// 逐题切换后新渲染的加密文字需增量解密（映射表已缓存，毫秒级）
			await ensureCxFontDecrypted();
			await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			await $.sleep(1000);
			await waitFor(() => !worker.isStop);
			$message.info({ content: '已完成，即将下一题', duration: 0 });
			await $.sleep(jump_period * 1000);
			const next = getNextBtn();
			if (!next) break;
			// 跳转到下一页了，后续上下文会直接销毁
			next?.click();
		}

		$message.success({ content: '作业/考试完成，请自行检查后保存或提交。', duration: 0 });
		worker.emit('done');
		// 搜索完成后才会同步答案与题目的显示，防止题目错乱
		CommonProject.scripts.workResults.cfg.questionPositionSyncHandlerType = 'cx';
	})();
}

/**
 * 26年新版随堂练习界面，单独界面-从侧边栏任务中进入
 */
function mobilelearn(opts: CommonWorkOptions) {
	$message.info(`开始作业随堂练习`);

	CommonProject.scripts.workResults.methods.init();

	function titleText(el: HTMLElement): string {
		const clone = el.cloneNode(true) as HTMLElement;
		return extractTextWithImages(clone).text;
	}

	const redundanceWords = opts.redundanceWordsText.split('\n').filter(Boolean);
	const titleTransform = (titles: (HTMLElement | null)[]) =>
		titles
			.filter((t) => t?.innerText)
			.map((t) =>
				t
					? removeRedundantWords(StringUtils.of(titleText(t)).nowrap(' ').nospace().toString().trim(), redundanceWords)
					: ''
			)
			.join(',');

	/** 新建答题器 */
	const worker = new OCSWorker({
		root: '.question-item',
		elements: {
			titles: '.question-name .html-content-box',
			options: '.option-result, .ofl-ipt'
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

		work: {
			type(ctx) {
				const cl = ctx.root.classList;
				return cl.contains('single-choice')
					? 'single'
					: cl.contains('multiple-choice')
					? 'multiple'
					: ctx.root.querySelector('.option-fill-list,textarea') !== null
					? 'completion'
					: cl.contains('single-choice') && ctx.elements.options.length === 2
					? 'judgement'
					: undefined;
			},
			async handler(type, answer, option, ctx) {
				// 如果存在已经选择的选项
				if (type === 'judgement' || type === 'single' || type === 'multiple') {
					if (!option?.parentElement?.classList.contains('active') && !option?.classList.contains('active')) {
						option.click();
						await $.sleep(500);
					}
				} else if (type === 'completion' && answer.trim()) {
					const formatted = formatCompletionAnswer(answer);
					const text = option?.querySelector('textarea');
					if (text) {
						text.value = formatted;
					}
					// input 标签直接填写，新版横向单行/多行填空
					if (option.tagName === 'INPUT' && option.classList.contains('ofl-ipt')) {
						(option as HTMLInputElement).value = formatted;
						option.dispatchEvent(new Event('change'));
					}
					await $.sleep(200);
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

function questionnaire(opts: CommonWorkOptions) {
	$message.info(`开始问卷调查`);

	CommonProject.scripts.workResults.methods.init({
		questionPositionSyncHandlerType: 'cx-questionnaire'
	});

	function titleText(el: HTMLElement): string {
		const clone = el.cloneNode(true) as HTMLElement;
		return extractTextWithImages(clone).text;
	}

	const redundanceWords = opts.redundanceWordsText.split('\n').filter(Boolean);
	const titleTransform = (titles: (HTMLElement | null)[]) =>
		titles
			.filter((t) => t?.innerText)
			.map((t) =>
				t
					? removeRedundantWords(StringUtils.of(titleText(t)).nowrap(' ').nospace().toString().trim(), redundanceWords)
					: ''
			)
			.join(',');

	// 这里跟章节测试的连线题不一样，章节测试是新版连线题
	/** 新建答题器 */
	const worker = new OCSWorker({
		root: '.question-item',
		elements: {
			titles: '.topic-txt',
			options: '.optionContent, .textarea-box'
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

		async work(ctx) {
			const { elements, searchInfos } = ctx;
			const typeInput = $qs<HTMLInputElement>(ctx.root, '.que-type');
			const type = getQuestionType(parseInt(typeInput?.getAttribute('value') || '0'));

			if (type && (type === 'completion' || type === 'multiple' || type === 'judgement' || type === 'single')) {
				const resolver = createDefaultQuestionResolver(ctx, (o) => extractTextWithImages(o).text)[type];
				return await resolver(searchInfos, elements.options as HTMLElement[], async (type, answer, option) => {
					// 如果存在已经选择的选项
					if (type === 'judgement' || type === 'single' || type === 'multiple') {
						if (
							option?.parentElement &&
							!$qs<HTMLInputElement>(option.parentElement, 'input[name*="answer"]')?.checked
						) {
							option.click();
							await $.sleep(500);
						}
					} else if (type === 'completion' && answer.trim()) {
						const formatted = formatCompletionAnswer(answer);
						const text = option?.querySelector('textarea');
						const textareaFrame = option?.querySelector('iframe');
						if (text) {
							text.value = formatted;
						}
						if (textareaFrame?.contentDocument) {
							textareaFrame.contentDocument.body.innerHTML = formatted;
						}
						if (option?.parentElement?.parentElement) {
							/** 如果存在保存按钮则点击 */
							$qs(option?.parentElement?.parentElement, '[onclick*=saveQuestion]')?.click();
							await $.sleep(500);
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

/**
 * 加密文字识别（字形置换解密）
 *
 * 超星 font-cxsecret 加密原理：页面内嵌 base64 字体（SourceHanSansCN-Normal 子集），
 * 字体中码点 X 的字形轮廓实际画的是另一个字，浏览器渲染正常但 HTML 文本是乱码。
 *
 * 本实现使用"位图特征匹配"解密（utils/font-decrypt 框架）：
 * 渲染密文字 -> 与官方原版字体的预计算特征表做最近邻匹配 -> 还原真实字符。
 * 相比旧的 typr.js 路径哈希方案，优势是抗"轮廓扰动"（新版 cx 字体的撇捺位移），
 * 特征表由官方字体一次生成，无需随平台改字体而更新维护。
 *
 * @see 算法详解见 utils/font-decrypt/bitmap.ts 文件头注释
 * @see 参考 https://bbs.tampermonkey.net.cn/thread-2303-1-1.html
 */
/**
 * 字体解密（首破 + 增量模式）
 *
 * 解密需拉取特征表并逐字破解、耗时数秒；若答题先开始，第一题会以密文搜题导致乱码。
 * 因此所有答题路径统一在入口等待：创建 OCSWorker / 获取题目元素 / 广播开始状态之前
 * await ensureCxFontDecrypted，保证后续取题时 DOM 必是明文。
 * 注意章节测试在 iframe 中，必须传入 iframe 的 document，否则外层文档无加密元素会立即放行。
 *
 * 完整破解只跑一次并缓存映射表；题目后渲染/页面重绘产生的加密元素，
 * 复用映射表增量解密（纯文本替换，毫秒级）。
 */
let cxFontMap: Record<string, string> | undefined;
let cxFontCrackJob: Promise<Record<string, string> | undefined> | undefined;
/** 破解已失败过（不再重试，避免每次搜题重复耗时破解） */
let cxFontCrackFailed = false;

/** 完整破解（幂等，只跑一次）：提取加密字体并破解当前出现的密文字符 */
function crackCxFontOnce(doc: Document): Promise<Record<string, string> | undefined> {
	if (!cxFontCrackJob) {
		cxFontCrackJob = (async () => {
			// 从 @font-face 的 data URI 中提取加密字体
			const fontBuffer = extractFontFromStyle(doc, 'font-cxsecret');
			if (!fontBuffer) {
				$console.log('未检测到加密文字。');
				return undefined;
			}
			const fonts = CXAnalyses.getSecretFont(doc);
			if (fonts.length === 0) {
				return undefined;
			}

			const t = Date.now();
			try {
				// 只破解页面实际出现的字符（通常几十个），避免全字表扫描
				const { map, details } = await crackFont(fontBuffer, collectChars(fonts), {
					refTableUrl: CX_SECRET_REF_TABLE_URL,
					onProgress: (done, total) => console.log(`加密文字识别中 ${done}/${total}`)
				});
				const lowMargin = details.filter((d) => d.margin < 0.3);
				if (lowMargin.length > 0) {
					const msg = `有 ${lowMargin.length} 个字符识别置信度较低，可能存在误差`;
					$console.warn(msg);
					console.log(msg, lowMargin);
				}
				$console.info('文字解密完成，耗时 ' + ((Date.now() - t) / 1000).toFixed(1) + ' 秒');
				return map;
			} catch (err) {
				cxFontCrackFailed = true;
				$console.error('加密文字识别失败：', String(err));
				$message.error('加密文字识别失败：' + String(err));
				return undefined;
			}
		})();
	}
	return cxFontCrackJob;
}

/**
 * 字体解密守卫（幂等增量）：
 * - 页面无加密元素：立即放行（不缓存否定结论，覆盖题目后渲染场景）
 * - 已有映射表：增量解密新渲染的加密元素（毫秒级）
 * - 首次发现加密元素：等待完整破解（秒级）
 */
async function ensureCxFontDecrypted(doc: Document = document): Promise<void> {
	if (cxFontCrackFailed) {
		return;
	}
	const fonts = CXAnalyses.getSecretFont(doc);
	if (fonts.length === 0) {
		return;
	}

	if (!cxFontMap) {
		cxFontMap = await crackCxFontOnce(doc);
		if (!cxFontMap) {
			// 字体/题目尚未渲染完成：清空任务允许下次搜题重试（破解失败已由 cxFontCrackFailed 拦截）
			cxFontCrackJob = undefined;
			return;
		}
	}

	// 增量应用映射表并移除加密标记（移除后 getSecretFont 不再选中，天然幂等）
	decryptElements(fonts, cxFontMap);
	fonts.forEach((el) => el.classList.remove('font-cxsecret'));
}

/**
 * cx分析工具
 */
const CXAnalyses = {
	/** 是否处于闯关模式或者解锁模式 */
	isInSpecialMode() {
		return (top?.document ? $qsa(top.document, '.catalog_points_sa,.catalog_points_er') : []).length !== 0;
	},
	/** 是否为闯关模式，并且当前章节卡在最后一个待完成的任务点 */
	async isStuckInBreakingMode() {
		const BREAKING_RETRY_COUNT = 3;
		if (this.isInSpecialMode()) {
			const chapter = top?.document ? $qs(top.document, '.posCatalog_active') : undefined;
			if (chapter) {
				const id = chapter.getAttribute('id');
				if (id) {
					// 超星好像会重绘组件，导致无法绑定属性到元素中，所以这里使用页面全局变量存储
					const counter = (await $store.getTab('chapter_counter')) || Object.create({});
					let count = Reflect.get(counter, id);
					count = count || 1;

					let res = false;
					if (count >= BREAKING_RETRY_COUNT) {
						Reflect.set(counter, id, 1);
						res = true;
					} else {
						Reflect.set(counter, id, count + 1);
					}
					await $store.setTab('chapter_counter', counter);
					return res;
				}
			}
		}
		return false;
	},
	/**
	 * 是否处于最后一小节
	 * 当小节为0，返回 true
	 */
	isInFinalTab() {
		// 上方小节任务栏
		const tabs = top?.document ? $qsa(top.document, '.prev_ul li') : [];
		if (tabs.length === 0) {
			return true;
		}
		return tabs[tabs.length - 1].classList.contains('active');
	},
	/** 是否处于最后一个章节 */
	isInFinalChapter() {
		return (top?.document ? $qsa(top.document, '.posCatalog_select') : [])
			.pop()
			?.classList.contains('posCatalog_active');
	},
	/** 是否完成全部章节 */
	isFinishedAllChapters() {
		return this.getChapterInfos().every((chapter) => chapter.unFinishCount === 0);
	},
	/** 获取所有章节信息 */
	getChapterInfos() {
		return (top?.document ? $qsa(top.document, '[onclick^="getTeacherAjax"]') : []).map((el) => ({
			element: el as HTMLElement,
			chapterId: el.getAttribute('onclick')?.match(/\('(.*)','(.*)','(.*)'\)/)?.[3],
			// @ts-ignore
			unFinishCount: parseInt(el.parentElement.querySelector('.jobUnfinishCount')?.value || '0')
		}));
	},
	scrollToActiveChapter() {
		const activeChapter = top?.document ? $qs(top.document, '.posCatalog_active') : undefined;
		if (activeChapter) {
			activeChapter.scrollIntoView({ behavior: 'smooth', block: 'center' });
		}
	},
	/**
	 * 等待并获取章节信息，直到获取到章节信息为止
	 * - 可设置超时时间（单位秒），默认10秒
	 * - 超时后返回空数组
	 */
	waitForChapterInfos(timeout = 10) {
		return new Promise<any[]>((resolve, reject) => {
			const interval = setInterval(() => {
				const res = this.getChapterInfos();
				if (res.length > 0) {
					clearInterval(interval);
					clearInterval(to);
					resolve(res);
				}
			}, 1000);

			const to = setTimeout(() => {
				clearInterval(interval);
				resolve([]);
			}, timeout * 1000);
		});
	},
	/** 检测页面是否使用字体加密 */
	getSecretFont(doc: Document = document) {
		return $qsa(doc, '.font-cxsecret').map((font) => {
			// 这里吧选项按钮和文字分离，如果不分离的话 .font-cxsecret 元素下面还包含选项按钮时，替换时会吧按钮也删除掉导致选项按钮不可用
			const after = font.querySelector('.after');
			return after === null ? font : after;
		}) as HTMLElement[];
	},
	/**
	 * 检测当前章节是否完成
	 */
	isCurrentChapterFinished() {
		const job = top?.document ? $qs(top.document, '.posCatalog_active') : undefined;
		if (job) {
			if (job.querySelector('.icon_Completed') !== null) {
				return true;
			}
		}
		return false;
	}
};

/**
 * 屏蔽倍速限制
 */
function rateHack() {
	state.study.hacked = false;
	let dragCount = 0;
	try {
		hack();
		window.document.addEventListener('readystatechange', hack);
		window.addEventListener('load', hack);
	} catch (e) {
		console.error(e);
	}

	function hack() {
		const videojs = $gm.unsafeWindow.videojs;
		const Ext = $gm.unsafeWindow.Ext;

		if (typeof videojs !== 'undefined' && typeof Ext !== 'undefined') {
			if (state.study.hacked) {
				return;
			}
			state.study.hacked = true;

			const _origin = videojs.getPlugin('seekBarControl');
			const plugin = videojs.extend(videojs.getPlugin('plugin'), {
				constructor: function (videoExt: any, data: any) {
					const _sendLog = data.sendLog;
					data.sendLog = (...args: any[]) => {
						if (args[1] === 'drag') {
							dragCount++;
							// 开始播放的时候偶尔会卡顿，导致一直触发 drag 事件（超星的BUG）
							// 这里如果卡顿太多，尝试暂停视频，然后等待视频自动开始。
							if (dragCount > 100) {
								dragCount = 0;
								$qs<HTMLVideoElement>('video')?.pause();
							}
						} else {
							_sendLog.apply(data, args);
						}
					};

					_origin.apply(_origin.prototype, [videoExt, data]);
				}
			});

			videojs.registerPlugin('seekBarControl', plugin);

			// 重写超星视频插件
			Ext.define('ans.VideoJs', {
				override: 'ans.VideoJs',
				constructor: function (data: any) {
					this.addEvents(['seekstart']);
					this.mixins.observable.constructor.call(this, data);
					const vjs = videojs(data.videojs, this.params2VideoOpt(data.params), function () {});
					Ext.fly(data.videojs).on('contextmenu', function (f: any) {
						f.preventDefault();
					});
					Ext.fly(data.videojs).on('keydown', function (f: any) {
						if (f.keyCode === 32 || f.keyCode === 37 || f.keyCode === 39 || f.keyCode === 107) {
							f.preventDefault();
						}
					});

					// 保存清晰度设置
					if (vjs.videoJsResolutionSwitcher) {
						vjs.on('resolutionchange', function () {
							const cr = vjs.currentResolution();
							const re = cr.sources ? cr.sources[0].res : false;
							Ext.setCookie('resolution', re);
						});
					}

					// 保存公网设置
					if (vjs.videoJsPlayLine) {
						vjs.on('playlinechange', function () {
							const cp = vjs.currentPlayline();
							Ext.setCookie('net', cp.net);
						});
					}

					// 下面连着一个倍速限制方法，这里直接不写，实现可以倍速
				}
			});
		}
	}
}

/**
 * cx 任务学习
 */
export async function study(opts: typeof CXProject.scripts.study.cfg) {
	await $.sleep(3000);

	const searchedJobs: Job[] = [];

	let searching = true;

	let attachmentCount: number = $gm.unsafeWindow.attachments?.length || 0;

	const wait_timeout = 3 + attachmentCount * 2;

	/** 考虑到网速级慢的同学，所以10秒后如果还没有任务点才停止 */
	setTimeout(
		() => {
			searching = false;
		},
		opts.jobSearchTimeOut ? parseInt(opts.jobSearchTimeOut.toFixed(0)) * 1000 : Math.min(wait_timeout, 10) * 1000
	);

	/**
	 * 递归运行任务点，一旦有新的任务点被检测到直接开始
	 * 如果10秒内既没有任务点，也暂停了搜索，则当前则没有任务点
	 */
	const runJobs = async () => {
		const job = searchJob(opts, searchedJobs);
		// 如果存在任务点
		if (job && job.func) {
			try {
				await job.func();
			} catch (e) {
				$console.error('未知错误', e);
			}

			await $.sleep(1000);
			await runJobs();
		}
		// 每次 search 一次，就减少一次文件数量
		// 如果不加这个判断，三个任务中，中间的任务不是任务点，则会导致下面的任务全部不执行。
		else if (attachmentCount > 0) {
			attachmentCount--;
			await $.sleep(1000);
			await runJobs();
		}
		// 或者正在搜索
		else if (searching) {
			await $.sleep(1000);
			await runJobs();
		}
	};

	await runJobs();

	// @ts-ignore
	top._preChapterId = '';

	// 积分课标记处理
	if (CXAnalyses.isInFinalTab() && CXProject.scripts.jfk.methods.isJFK(location.href)) {
		CXProject.scripts.jfk.cfg.study_status = 'finish';
		return;
	}

	// 手动模式
	if (CXProject.scripts.study.cfg.mode === 'manually') {
		const msg = '页面任务点已完成，自动跳转功能已在设置关闭，请手动切换下一页。';
		$message.warn({ content: msg, duration: 0 });
		$console.warn(msg);
		return;
	}

	// 闯关模式卡死
	if (CXAnalyses.isInFinalTab() && (await CXAnalyses.isStuckInBreakingMode())) {
		return $modal.confirm({
			content: $ui.notes([
				'⚠️检测到当前课程为闯关模式（有小旗帜图标）, 但是已经重复进入多次，应该是章节测试没有完成，或者其他情况导致。',
				'解决方法：',
				'1.👉 手动完成章节测试，然后手动点击下一章',
				'2.🌐 题库方面： 尽量开启带有AI搜题功能的题库',
				'3.⚙️ 设置推荐：',
				$ui.notes([
					' 学习设置-倍速：1x',
					' 全局设置-提交率：强制提交',
					' 全局设置-随机答题：开启',
					' 全局设置-随机填空：开启'
				])
			]).outerHTML,
			maskCloseable: true,
			cancelButtonText: '我自己设置',
			confirmButtonText: '自动应用推荐的设置',
			onConfirm() {
				CXProject.scripts.study.cfg.playbackRate = 1;
				CommonProject.scripts.settings.cfg.upload = 'force';
				CommonProject.scripts.settings.cfg['randomWork-choice'] = true;
				CommonProject.scripts.settings.cfg['randomWork-complete'] = true;
			}
		});
	}

	// 全部小节、章节便利完成判断
	if (CXAnalyses.isInFinalChapter() && CXAnalyses.isInFinalTab()) {
		let content = '';

		if (opts.backToFirstWhenFinish) {
			content = '已经抵达最后一个章节，10秒后返回第一个章节重新开始。';
			setTimeout(() => {
				if (top?.document) {
					$qs(top.document, '.posCatalog_name')?.click();
				}
			}, 10 * 1000);
		} else {
			if (CXAnalyses.isFinishedAllChapters()) {
				content = '全部任务点已完成！';
			} else {
				content = '已经抵达最后一个章节！但仍然有任务点未完成，请手动切换至未完成的章节。';
				$modal.alert({ content: content });
			}
		}

		$msgwc.info({ content, duration: 30 });
		CommonProject.scripts.settings.methods.notificationBySetting(content, {
			duration: 0,
			extraTitle: '超星学习通学习脚本'
		});
		return;
	}

	const msg = '页面任务点已完成，即将跳转。' + `(${CXProject.scripts.study.cfg.mode})`;
	$message.success({ content: msg });
	$console.info(msg);
	await $.sleep(3000);

	// 智能模式，并且当前已经完成全部小节，则自动跳章节
	if (
		CXProject.scripts.study.cfg.mode === 'job' &&
		CXAnalyses.isInFinalTab() &&
		// 闯关模式下无法使用智能模式
		CXAnalyses.isInSpecialMode() === false
	) {
		// 检测当前章节是否完成，如果已经完成则下一章
		// 如果没有需要完成的章节，则暂停运行
		const chapters = CXAnalyses.getChapterInfos();
		const currentIndex = chapters.findIndex((info) =>
			info.element.parentElement?.classList.contains('posCatalog_active')
		);
		const next_chapter = chapters.find((info, index) => {
			return index > currentIndex && info.unFinishCount > 0;
		});

		if (!next_chapter) {
			const content = '全部任务点已完成！';
			$modal.alert({ content: content });
			CommonProject.scripts.settings.methods.notificationBySetting(content, {
				duration: 0,
				extraTitle: '超星学习通学习脚本'
			});
			return;
		}

		next_chapter?.element?.click();
		setTimeout(() => {
			CXAnalyses.scrollToActiveChapter();
		}, 1000);
		return;
	}

	// 自动下一章（包含自动下一章的算法）
	const curCourseId = $qs<HTMLInputElement>(top?.document || document, '#curCourseId');
	const curChapterId = $qs<HTMLInputElement>(top?.document || document, '#curChapterId');
	const curClazzId = $qs<HTMLInputElement>(top?.document || document, '#curClazzId');
	const count = $qsa(top?.document || document, '#prev_tab .prev_ul li');

	// 自动下一个小节（点击下一节）
	if (curChapterId && curCourseId && curClazzId) {
		// @ts-ignore
		top._preChapterId = curChapterId.value;
		CXAnalyses.scrollToActiveChapter();
		// 等待跳转动画完成
		await $.sleep(200);

		/**
		 * count, chapterId, courseId, clazzid, knowledgestr, checkType
		 * checkType 就是询问当前章节还有任务点未完成，是否完成，这里直接不传，默认下一章
		 */
		// @ts-ignore
		top?.PCount.next(count.length.toString(), curChapterId.value, curCourseId.value, curClazzId.value, '');
	} else {
		$console.warn('参数错误，无法跳转下一章，请尝试手动切换。');
	}
}

function searchIFrame(root: Document) {
	let list: HTMLIFrameElement[] = $qsa<HTMLIFrameElement>(root, 'iframe');
	const result: HTMLIFrameElement[] = [];
	while (list.length) {
		const frame = list.shift();

		try {
			if (frame && frame?.contentWindow?.document) {
				result.push(frame);
				list = list.concat($qsa<HTMLIFrameElement>(frame.contentWindow.document, 'iframe'));
			}
		} catch (e) {
			// @ts-ignore
			console.log(e.message);
		}
	}
	return result;
}

/**
 * 搜索任务点
 */
function searchJob(opts: typeof CXProject.scripts.study.cfg, searchedJobs: Job[]): Job | undefined {
	const knowCardWin = $gm.unsafeWindow;

	const searchJobElement = (root: HTMLIFrameElement) => {
		return domSearch(
			{
				videojs: '#video,#audio',
				chapterTest: '.TiMu',
				read: '#img.imglook',
				pptWithAudio: '.swiper-container',
				hyperlink: '#hyperlink',
				timereader: 'iframe[name="bookifame"][src*="timing"]'
			},
			root.contentWindow!.document
		);
	};

	const search = (root: HTMLIFrameElement): Job | undefined => {
		const win = root.contentWindow;

		const { videojs, read, chapterTest, hyperlink, pptWithAudio, timereader } = searchJobElement(root);

		if (win && (videojs || read || chapterTest || hyperlink || pptWithAudio || timereader)) {
			// 获取任务点数据字符串
			const frame_data_str =
				win.frameElement?.getAttribute('data') ||
				// 带音频的PPT，套了两层iframe
				(win.frameElement as HTMLIFrameElement)?.contentWindow?.parent.frameElement?.getAttribute('data') ||
				'{}';
			const frame_data = JSON.parse(frame_data_str);
			const target_jobid = frame_data.jobid || frame_data._jobid;
			if (!target_jobid) {
				return;
			}

			// 获取任务点数据
			const attachment: Attachment | undefined = (knowCardWin.attachments as any[]).find((attachment) => {
				const attachment_jobid = attachment.jobid || attachment.property._jobid;
				if (!attachment_jobid) {
					return false;
				}
				return String(attachment_jobid) === String(target_jobid);
			});

			// 任务点去重
			if (attachment && searchedJobs.find((job) => job.mid === attachment.property.mid) === undefined) {
				const { name, title, bookname, author } = attachment.property;
				const jobName = name || title || (bookname ? bookname + author : undefined) || '未知任务';

				const work_type = attachment.job ? 'job' : attachment.isPassed ? 'finished' : 'not-job';

				let func: { (): Promise<any> } | undefined;

				if (videojs) {
					if (!CXProject.scripts.study.cfg.enableMedia) {
						const msg = `音视频自动学习功能已被关闭（在上方菜单栏，超星学习通-课程学习中开启）。${jobName} 即将跳过`;
						$message.warn({ content: msg, duration: 10 });
						$console.warn(msg);
					} else {
						if (
							// 未完成
							work_type === 'job' ||
							// 重复学习
							(work_type === 'finished' && opts.restudy) ||
							// 强制学习
							(work_type === 'not-job' && opts.forceLearn)
						) {
							func = () => {
								const msg =
									`即将${
										work_type === 'finished' && opts.restudy
											? '重新'
											: work_type === 'not-job' && opts.forceLearn
											? '强制'
											: ''
									}播放 : ` + jobName;
								$message.info({ content: msg });
								$console.log(msg);
								return JobRunner.media(opts, win.document);
							};
						}
					}
				} else if (chapterTest) {
					if (!CXProject.scripts.study.cfg.enableChapterTest) {
						const msg = `章节测试自动答题功能已被关闭（在上方菜单栏，超星学习通-课程学习中开启）。${jobName} 即将跳过`;
						$message.warn({ content: msg, duration: 10 });
						$console.warn(msg);
					} else {
						const status = $qs(win.document, '.testTit_status');

						// 已完成
						if (status?.classList.contains('testTit_status_complete')) {
							$msgwc.success(`章节测试已完成 : ` + jobName);
						} else {
							if (
								// 未完成
								work_type === 'job' ||
								// / 强制学习
								(work_type === 'not-job' && CommonProject.scripts.settings.cfg['work-when-no-job'])
							) {
								const workOptions = CommonProject.scripts.settings.methods.getWorkOptions();
								if (workOptions.answererWrappers === undefined || workOptions.answererWrappers.length === 0) {
									answerWrapperEmptyWarning(0);
								} else {
									func = () => {
										$msgwc.info(`开始答题 : ` + jobName);
										return JobRunner.chapter(root, workOptions);
									};
								}
							}
							if (work_type === 'not-job' && CommonProject.scripts.settings.cfg['work-when-no-job'] === false) {
								$msgwc.warn(
									`当前作业 ${jobName} 不是任务点，但待完成，如需开启自动答题请前往：通用-全局设置，开启强制答题。`
								);
							}
						}
					}
				} else if (read || pptWithAudio || timereader) {
					if (!CXProject.scripts.study.cfg.enablePPT) {
						const msg = `PPT/书籍阅读功能已被关闭（在上方菜单栏，超星学习通-课程学习中开启）。${jobName} 即将跳过`;
						$message.warn({ content: msg, duration: 10 });
						$console.warn(msg);
					} else {
						if (attachment.job) {
							func = () => {
								const msg = `正在学习 : ` + jobName;
								$message.info({ content: msg });
								$console.log(msg);
								if (read) {
									return JobRunner.read(win);
								} else if (timereader) {
									return JobRunner.timereader(timereader as HTMLIFrameElement);
								} else {
									return JobRunner.readPPTWithAudio(win);
								}
							};
						}
					}
				} else if (hyperlink) {
					if (!CXProject.scripts.study.cfg.enableHyperlink) {
						const msg = `链接任务点已被关闭（在上方菜单栏，超星学习通-课程学习中开启）。${jobName} 即将跳过`;
						$message.warn({ content: msg, duration: 10 });
						$console.warn(msg);
					} else {
						if (attachment.job) {
							func = () => {
								const msg = `正在完成链接阅读任务 : ` + jobName;
								$message.info({ content: msg });
								$console.log(msg);
								return JobRunner.hyperlink(hyperlink);
							};
						}
					}
				}

				const job = {
					mid: attachment.property.mid,
					attachment: attachment,
					func: func
				};

				searchedJobs.push(job);

				return job;
			}
		}
	};

	let job;

	for (const iframe of searchIFrame(knowCardWin.document)) {
		job = search(iframe);
		if (job) {
			return job;
		}
	}

	return job;
}

/**
 * 永久固定显示视频进度
 */
export function fixedVideoProgress() {
	if (state.study.videojs) {
		const { bar } = domSearch({ bar: '.vjs-control-bar' }, state.study.videojs as any);
		if (bar) {
			bar.style.opacity = '1';
		}
	}
}

function getVideoQuizSubmit(doc: Document) {
	const submit = doc.querySelector<HTMLElement>('#video .ans-videoquiz #videoquiz-submit');
	if (
		submit?.getClientRects().length &&
		submit.ownerDocument.defaultView?.getComputedStyle(submit).visibility === 'visible'
	) {
		return submit;
	}
	return undefined;
}

/**
 * 检测“继续学习”按钮：弹题作答完成后平台会隐藏提交按钮并显示该按钮，
 * 需要点击它弹窗才会关闭、视频才会继续播放。
 */
function getVideoQuizContinue(doc: Document) {
	const continueBtn = doc.querySelector<HTMLElement>('#video .ans-videoquiz #videoquiz-continue');
	if (
		continueBtn?.getClientRects().length &&
		continueBtn.ownerDocument.defaultView?.getComputedStyle(continueBtn).visibility === 'visible'
	) {
		return continueBtn;
	}
	return undefined;
}

async function answerVideoQuiz(submit: HTMLElement, handled: Set<string>, isCurrent: () => boolean) {
	const root = submit.closest<HTMLElement>('.ans-videoquiz');
	if (!root) return;
	const options = $qsa<HTMLLabelElement>(root, '.ans-videoquiz-opt label');
	const inputs = options.map((option) => option.control);
	const inputType = inputs[0]?.getAttribute('type')?.toLowerCase();
	// 题干精确提取：克隆剔除法会把 .tkTopic_title（题型）与 .tkTopic_oper 操作区
	// （“提交中/继续/回答正确/回答错误/回看”）混入题干导致题库搜不到，实测 HTML 验证后改用 .tkItem_title
	const titleElement = root.querySelector<HTMLElement>('.tkItem_title');
	let title: { text: string; images: string[] };
	if (titleElement) {
		title = extractTextWithImages(titleElement);
	} else {
		// 兜底：剔除题型与操作区后再提取
		const titleNode = root.cloneNode(true) as HTMLElement;
		titleNode
			.querySelectorAll('.tkTopic_title, .tkTopic_oper, .ans-videoquiz-opt, button, input')
			.forEach((node) => node.remove());
		title = extractTextWithImages(titleNode);
	}
	const optionContents = options.map((option) => extractTextWithImages(option));
	const optionTexts = optionContents.map(({ text }) => text);
	const key = JSON.stringify([title.text, optionTexts]);
	if (handled.has(key)) return;

	const randomOption = (choices: HTMLLabelElement[]) => choices[Math.floor(Math.random() * choices.length)];
	const submitAvailable = () => isCurrent() && !submit.matches(':disabled, [aria-disabled="true"]');
	const answerRandomly = () => {
		if (!submitAvailable()) return;
		const choices = options.filter(
			(option, index) =>
				option.isConnected &&
				option.getClientRects().length &&
				!option.matches('[aria-disabled="true"]') &&
				!inputs[index]?.matches(':disabled, [aria-disabled="true"]')
		);
		const option = randomOption(choices);
		if (!option) {
			$message.warn('当前视频题没有可随机选择的选项，请手动作答。');
			return;
		}
		if (!(option.control as HTMLInputElement | null)?.checked) option.click();
		if (submitAvailable()) submit.click();
	};

	if (
		!title.text ||
		options.length < 2 ||
		new Set(optionTexts).size !== options.length ||
		(inputType !== 'radio' && inputType !== 'checkbox') ||
		!inputs.every(
			(input): input is HTMLInputElement =>
				input?.tagName === 'INPUT' &&
				(input as HTMLInputElement).type === inputType &&
				!(input as HTMLInputElement).disabled
		)
	) {
		// 已采取随机作答动作，标记处理避免反复触发
		handled.add(key);
		answerRandomly();
		return;
	}
	const { answererWrappers, period, answerSeparators } = CommonProject.scripts.settings.methods.getWorkOptions();
	if (!answererWrappers.length) {
		handled.add(key);
		answerRandomly();
		return;
	}
	const type = inputType === 'checkbox' ? 'multiple' : 'single';
	const ctx: WorkContext<{ options: string }> = {
		root,
		elements: { options },
		searchInfos: [],
		type,
		answerSeparators: answerSeparators.split(',').map((separator) => separator.trim())
	};
	const answerer = createCommonAnswerer({
		titleTransform: () => title,
		optionsTransform: () => ({
			text: optionTexts.join('\n'),
			cacheOptions: optionTexts,
			images: optionContents.flatMap(({ images }) => images)
		}),
		answererWrappers,
		period
	});
	const originalSelection = inputs.map((input) => input.checked);
	ctx.searchInfos = await answerer(ctx.elements, ctx);
	// 拿到搜索结果后再标记已处理：搜题失败（网络异常等）时下一次轮询仍可重试
	handled.add(key);
	if (!isCurrent()) return;
	const selected = new Set<HTMLElement>();
	const result = await createDefaultQuestionResolver(ctx, (_, index) => optionTexts[index])[type](
		ctx.searchInfos,
		options,
		(_, __, option) => {
			selected.add(option);
		}
	);
	if (!isCurrent()) return;
	if (
		inputs.some(
			(input, index) =>
				!input.isConnected ||
				input.disabled ||
				options[index].control !== input ||
				input.checked !== originalSelection[index]
		)
	)
		return;
	if (!result.finish || !selected.size) {
		selected.clear();
		selected.add(randomOption(options));
	}
	options.forEach((option, index) => {
		if (inputs[index].checked !== selected.has(option) && (type === 'multiple' || selected.has(option))) option.click();
	});
	if (
		submitAvailable() &&
		inputs.every((input, index) => input.isConnected && input.checked === selected.has(options[index]))
	) {
		submit.click();
		await handleVideoQuizResult(submit);
	}
}

/**
 * 处理视频弹题提交后的结果状态。
 *
 * 平台弹窗提交后不会自动关闭：答对显示 spanHas，答错显示 spanNot，
 * 部分课程显示 spanNotBack（回答错误，需回看指定分钟数）。
 * 若不做收尾，playFunction 会因弹窗仍在而拒绝恢复播放，导致视频卡死。
 * 这里等待判分结果、点击“继续学习”关闭弹窗恢复播放，命中强制回看时提示用户。
 *
 * 注意：提交后平台会隐藏 #videoquiz-submit（display:none），
 * 因此不能复用依赖提交按钮可见性的 isCurrent 作为有效性判断，
 * 否则判分等待与点击“继续学习”会被直接跳过，弹窗永远无法关闭。
 * 这里改用弹窗根节点是否仍在文档中作为有效性判断。
 */
async function handleVideoQuizResult(submit: HTMLElement) {
	const doc = submit.ownerDocument;
	const root = submit.closest('.ans-videoquiz');
	const isAlive = () => (root ?? submit).isConnected;
	const visible = (id: string) => {
		const el = doc.getElementById(id);
		return (
			!!el &&
			el.getClientRects().length > 0 &&
			el.ownerDocument.defaultView?.getComputedStyle(el).visibility === 'visible'
		);
	};

	// 等待平台异步判分结果，最长 10 秒
	const deadline = Date.now() + 10000;
	let state: 'has' | 'not' | 'notBack' | '' = '';
	while (Date.now() < deadline && isAlive()) {
		if (visible('spanNotBack')) {
			state = 'notBack';
			break;
		}
		if (visible('spanNot')) {
			state = 'not';
			break;
		}
		if (visible('spanHas')) {
			state = 'has';
			break;
		}
		await $.sleep(500);
	}

	if (state === 'has') {
		$msgwc.success('视频题回答正确');
	} else if (state === 'not') {
		$msgwc.warn('视频题回答错误');
	} else if (state === 'notBack') {
		$msgwc.warn('视频题回答错误，平台要求回看后重试，请手动观看对应片段。');
	}

	// 点击“继续学习”关闭弹窗以恢复视频播放（答对答错都需关闭）
	const continueBtn = doc.getElementById('videoquiz-continue');
	if (isAlive() && continueBtn && visible('videoquiz-continue')) {
		continueBtn.click();
		await $.sleep(1000);
	}
}

/**
 * 检测视频是否被教师设置“未完成任务点前无法拖动或定位进度”的限制。
 * 该提示元素（.toolTipBox1）在受限视频的页面中始终存在于 DOM（默认 display:none），
 * 高倍速播放会被平台误判为拖动进度并触发进度重置，因此据此跳过倍速设置。
 */
function hasVideoSeekRestriction(doc: Document) {
	const tip = doc.querySelector<HTMLElement>('.toolTipBox1');
	return !!tip?.textContent?.includes('未完成任务点前无法拖动或定位进度');
}

/** 超星视频播放器加载失败提示文本（video.js v7 .vjs-error-display 弹窗） */
const VIDEO_LOAD_ERROR_TEXTS = [
	'视频因格式不支持或者服务器或网络的问题无法加载',
	'网络错误导致视频下载中途失败',
	'视频文件损坏'
];
/** 视频加载失败自动刷新重试上限，防止网络持续异常时无限刷新 */
const MAX_VIDEO_RELOAD_COUNT = 3;
const VIDEO_RELOAD_COUNT_KEY = 'cx_video_reload_count';

/**
 * 检测视频播放器加载失败弹窗。
 *
 * 原版自动刷新功能通过全文检索 '网络错误导致视频下载中途失败' 判断，
 * 新版超星已改为 video.js v7 的 .vjs-error-display 弹窗（文案为
 * “视频因格式不支持或者服务器或网络的问题无法加载。”），旧检测方式已失效，
 * 且全文检索会误匹配 #note .tipStyle 中的【9005】转码失败等常驻提示。
 * 因此只检测可见的错误弹窗文本，不扫描整页文本。
 */
function getVideoLoadErrorText(doc: Document): string | undefined {
	const nodes = Array.from(
		doc.querySelectorAll<HTMLElement>(
			'.vjs-error-display .vjs-modal-dialog-content, .vjs-error-display .ans-vjserrdisplay-title, .vjs-modal-dialog-content'
		)
	);
	for (const node of nodes) {
		if (node.closest('.vjs-hidden') || node.getAttribute('aria-hidden') === 'true') continue;
		if (!node.getClientRects().length) continue;
		const text = node.innerText?.trim();
		if (text && VIDEO_LOAD_ERROR_TEXTS.some((s) => text.includes(s))) return text;
	}
	return undefined;
}

/**
 * 任务点运行器
 */
const JobRunner = {
	/**
	 * 播放视频和音频
	 */
	async media(
		setting: {
			playbackRate: number;
			volume: number;
			videoQuizStrategy: VideoQuizStrategy;
			reloadWhenError?: boolean;
		},
		doc: Document
	) {
		const { playbackRate = 1, volume = 0, reloadWhenError = true } = setting;

		const media = await waitForMedia({ root: doc });

		// @ts-ignore
		const { videojs } = domSearch({ videojs: '#video,#audio' }, doc);

		if (!videojs || !media) {
			$console.error('视频检测不到，请尝试刷新或者手动切换下一章。');
			return;
		}

		// 检测平台限制：教师设置“未完成任务点前无法拖动或定位进度”时，
		// 超过 2 倍速会被判定为拖动进度导致进度重置（2 倍速及以下安全），因此跳过倍速设置。
		// 仅在开启视频内题目自动答题时才检测（未开启时页面不会出现 .toolTipBox1 提示元素）。
		const seekRestricted = setting.videoQuizStrategy === 'normal' && hasVideoSeekRestriction(doc);
		if (seekRestricted && playbackRate > 2) {
			$msgwc.warn(
				'检测到该视频教师已设置限制：未完成任务点前无法拖动或定位进度。超过 2 倍速会被判定为拖动进度并重置进度，本次播放将跳过倍速设置。'
			);
		}
		const applyPlaybackRate = () => {
			// 受限视频仅在超过 2 倍速时才跳过（2 倍速及以下不会触发平台判定）
			if (!seekRestricted || playbackRate <= 2) media.playbackRate = playbackRate;
		};

		state.study.videojs = videojs;
		// @ts-ignore
		top.currentMedia = media;

		// 固定视频进度
		fixedVideoProgress();

		// 随机作答视频内题目
		if (setting.videoQuizStrategy === 'random') {
			const loop = async () => {
				const submitBtn = () => doc.querySelector<HTMLElement>('#videoquiz-submit');
				if (submitBtn()) {
					const list = Array.from(doc.querySelectorAll<HTMLElement>('.ans-videoquiz-opt label'));
					const answer = list[Math.floor(Math.random() * list.length)];
					answer?.click();
					submitBtn()?.click();
					await $.sleep(3000);
					// 隐藏视频内题目元素
					const container = doc.querySelector<HTMLElement>('#video .ans-videoquiz');
					const components = Array.from(doc.querySelectorAll<HTMLElement>('.x-component-default'));
					if (container) {
						container.remove();
					}
					if (components.length) {
						for (const com of components) {
							com.style.display = 'none';
						}
					}
				}
				await $.sleep(3000);
				await loop();
			};
			loop();
		}

		/**
		 * 视频播放
		 */
		let quizInterval: ReturnType<typeof setInterval> | undefined;
		let reloadInterval: ReturnType<typeof setInterval> | undefined;
		let active = true;
		let searching = false;
		const handled = new Set<string>();
		if (setting.videoQuizStrategy === 'normal') {
			quizInterval = setInterval(async () => {
				const submit = getVideoQuizSubmit(doc);
				if (!active || !media.isConnected || searching) return;
				if (!submit) {
					// 提交按钮不可见但“继续学习”可见：弹题已作答（含进入页面时即处于已答状态）
					// 而弹窗未关闭的情况，自动点击“继续学习”关闭弹窗恢复播放
					const continueBtn = getVideoQuizContinue(doc);
					if (continueBtn) {
						continueBtn.click();
						$msgwc.info('检测到已作答的视频题弹窗，已自动点击“继续学习”。');
					}
					return;
				}
				if (submit.matches(':disabled, [aria-disabled="true"]')) return;
				const isCurrent = () => active && media.isConnected && getVideoQuizSubmit(doc) === submit;
				searching = true;
				try {
					await answerVideoQuiz(submit, handled, isCurrent);
				} catch {
					if (isCurrent()) $message.warn('视频题搜题失败，请手动作答。');
				} finally {
					searching = false;
				}
			}, 1000);
		}
		// 视频成功开始播放后重置连续失败计数，避免跨视频累积触发上限
		let playStarted = false;
		const resetReloadCount = () => {
			if (playStarted) return;
			playStarted = true;
			$store.setTab(VIDEO_RELOAD_COUNT_KEY, 0).catch(() => undefined);
		};
		media.addEventListener('playing', resetReloadCount);

		return new Promise<void>((resolve, reject) => {
			let reloadScheduled = false;
			const handleVideoLoadError = async (errorText: string) => {
				if (reloadScheduled) return;
				reloadScheduled = true;
				clearInterval(reloadInterval);

				const reloadCount = Number((await $store.getTab(VIDEO_RELOAD_COUNT_KEY)) || 0);
				if (reloadWhenError && reloadCount < MAX_VIDEO_RELOAD_COUNT) {
					await $store.setTab(VIDEO_RELOAD_COUNT_KEY, reloadCount + 1);
					const msg = `检测到视频加载失败（${errorText}），第 ${
						reloadCount + 1
					}/${MAX_VIDEO_RELOAD_COUNT} 次自动刷新重试，即将刷新页面...`;
					$msgwc.warn({ content: msg, duration: 5 });
					setTimeout(() => location.reload(), 3000);
				} else {
					const msg = reloadWhenError
						? `视频加载失败，已自动刷新重试 ${MAX_VIDEO_RELOAD_COUNT} 次仍未恢复，即将跳过视频。请检查网络，或在播放器中切换线路（公网2）后手动刷新。`
						: '检测到视频加载失败，即将跳过视频。可开启「课程学习-高级设置-视频加载失败时自动刷新重试」或手动刷新页面/切换线路。';
					$msgwc.error({ content: msg, duration: 0 });
					setTimeout(() => resolve(), 3000);
				}
			};
			// 检测视频加载失败：自动刷新重试（最多 3 次），超限后跳过视频并提示
			reloadInterval = setInterval(async () => {
				if (reloadScheduled || !media.isConnected) return;
				const errorText = getVideoLoadErrorText(doc);
				if (errorText) await handleVideoLoadError(errorText);
			}, 3000);

			const playFunction = async () => {
				if (setting.videoQuizStrategy === 'normal' && getVideoQuizSubmit(doc)) return;
				// 这里先判断，再检测，否则后续添加多个 await 会导致视频启动等待时间过长，导致用户误认为脚本失效
				if (hasFaceRecognition()) await waitForFaceRecognition();
				if (hasNewFaceRecognition()) await waitForNewFaceRecognition();
				if (media.ended === false) {
					await $.sleep(1000);
					if (setting.videoQuizStrategy === 'normal' && getVideoQuizSubmit(doc)) return;
					media.play();
					applyPlaybackRate();
				}
			};

			media.addEventListener('pause', playFunction);

			media.addEventListener('ended', () => {
				media.removeEventListener('pause', playFunction);
				$console.log('视频播放完毕');
				clearInterval(reloadInterval);
				resolve();
			});

			$console.log('视频开始播放');
			media.volume = volume;

			// 重置视频进度
			media.currentTime = 0;

			// 使用 setTimeout 解决 The play() request was interrupted by a call to pause() 问题
			setTimeout(() => {
				playMedia(() => media.play())
					.then(() => {
						applyPlaybackRate();
					})
					.catch((err) => {
						const errorText = getVideoLoadErrorText(doc);
						if (errorText) handleVideoLoadError(errorText);
						else reject(err);
					});
			}, 200);
		}).finally(() => {
			active = false;
			clearInterval(quizInterval);
			clearInterval(reloadInterval);
			media.removeEventListener('playing', resetReloadCount);
		});
	},
	/**
	 * 阅读，PPT
	 */
	async read(win: Window & { finishJob?: Function }) {
		const finishJob = win.finishJob;
		if (finishJob) finishJob();
		await $.sleep(3000);
	},
	/**
	 * 时间阅读
	 */
	async timereader(iframe: HTMLIFrameElement) {
		const src = iframe.getAttribute('src')?.toString() || '';
		const timing = src ? parseInt(new URL(src).searchParams.get('timing')?.toString() || '60') : 60;
		$message.info({
			content: `正在学习长时阅读任务，请稍等，不要切换..（预计${(timing + 3) * 3}秒）`,
			duration: (timing + 3) * 3
		});
		// 这里依靠 onactive 第一个跨域处理程序，等待处理后继续即可
		// 一共有三步，第一步等待timing，然后切换正文页，然后是封底页，最后点击一次PPT文档切换界面，即可完成任务
		await $.sleep((timing + 3) * 3 * 1000);
		$message.success('长时阅读任务完成！');
		await $.sleep(5000);
	},
	/**
	 * 章节测验
	 */
	async chapter(
		frame: HTMLIFrameElement,
		{
			answererWrappers,
			period,
			upload,
			thread,
			stopSecondWhenFinish,
			redundanceWordsText,
			answerSeparators
		}: CommonWorkOptions
	) {
		if (answererWrappers === undefined || answererWrappers.length === 0) {
			return answerWrapperEmptyWarning(0);
		}

		const visual_state = BackgroundProject.scripts.render.cfg.visual;
		const frameWindow = frame.contentWindow;

		// 章节测试题目位于 iframe 文档内，加密文字元素也在其中；
		// 必须先等待该文档字体解密完成，再广播状态/获取题目元素，否则第一题会以密文搜题导致乱码
		await ensureCxFontDecrypted(frameWindow!.document);

		// 等待章节测试题目区域内的资源加载完毕（图片/视频/音频），加载失败的资源重试一次；
		// 超时（全局设置-高级设置-资源等待超时，默认 60 秒）则直接退出自动答题
		const resourceWaitTimeout = (CommonProject.scripts.settings.cfg.resourceWaitTimeout || 60) * 1000;
		// 资源较多时提示用户等待时间
		const resourceCount = countQuestionResources(frameWindow!.document);
		if (resourceCount > 2) {
			$msgwc.info({
				content: `检测到 ${resourceCount} 个文件资源，正在等待加载（最长 ${resourceWaitTimeout / 1000} 秒）...`,
				duration: 5
			});
		}
		try {
			await waitForQuestionResources(frameWindow!.document, resourceWaitTimeout);
		} catch (err) {
			const msg = String(err instanceof Error ? err.message : err) + '，已退出自动答题，请检查网络后重试。';
			$console.error(msg);
			$message.error({ content: msg, duration: 0 });
			return;
		}

		// 章节测试未使用 commonWork，这里手动触发状态更新
		CommonEvents.emitWorkerStateChange('start');

		// 最大化面板
		CORSUtils.panelNormal();
		CommonProject.scripts.workResults.methods.init();
		// 固定显示答题结果面板
		CORSUtils.pinWorkPanel();

		const chapterTestTaskQuestionTitleTransform = (
			titles: (HTMLElement | null)[]
		): { text: string; images: string[] } => {
			const images: string[] = [];
			const removed = removeRedundantWords(
				titles
					.map((t) => {
						if (!t) return '';

						const commonEl = t.cloneNode(true) as HTMLElement;

						// 录音、音频题目优化：
						commonEl.querySelectorAll<HTMLIFrameElement>('iframe.ans-insertaudio-module').forEach((el) => {
							el.textContent += `[audio](${el.src || el.getAttribute('src')})`;
						});

						// 视频题优化
						commonEl.querySelectorAll<HTMLIFrameElement>('iframe.attach-iframe').forEach((el) => {
							const objectId = el.getAttribute('objectid');
							const filename = el.getAttribute('filename');
							el.textContent += `[${el.getAttribute('filetype')}](${
								location.origin
							}/mooc-ans/ueditorupload/read?objectId=${objectId}&fileOriName=${filename})`;
						});

						// 共用选项题优化
						commonEl.querySelectorAll('.drag-blank-fill').forEach((el) => {
							el.textContent += '_____';
						});

						// 图片题优化
						const extracted = extractTextWithImages(commonEl);
						images.push(...extracted.images);

						return extracted.text;
					})
					.join('\n'),
				redundanceWordsText.split('\n')
			);

			const text = removed
				.trim()
				/** 超星旧版作业题目冗余数据 */
				.replace(/^\d+[。、.]/, '')
				.replace(/（\d+\.\d+分）/, '')
				.replace(/\(..题, \d+?分\)/, '')
				.replace(/\(..题, \d+\.\d+分\)/, '')
				.replace(/[[(【（](..题|名词解释|完形填空|阅读理解)[\])】）]/, '')
				.trim();
			return { text, images };
		};
		/** 仅供 simplifyWorkResult 等只需文本的调用方使用 */
		const chapterTestTaskQuestionTitleText = (titles: (HTMLElement | null)[]) =>
			chapterTestTaskQuestionTitleTransform(titles).text;

		const elements: PrecomputedElements<any>[] = [];

		$qsa(frameWindow!.document, '.TiMu').forEach((root) => {
			const title = $qs(root, '.Zy_TItle .clearfix');
			const matchedTypeInput = resolveCxQuestionTypeInput(getCxQuestionTypeInputs(root, 'work'));
			const type = (matchedTypeInput ? getQuestionType(parseInt(matchedTypeInput.value)) : undefined) || 'unknown';

			const completion_selectors: string[] = [];
			if ($qs(root, '.blankItemDiv')) {
				completion_selectors.push('ul .InpDIV');
			} else {
				completion_selectors.push(...['ul li textarea', 'ul textarea']);
			}

			// elements 改版真正受益，可动态添加额外题目，无需写死题目数组。
			// 阅读理解模式下追加多个 题目 + 小题
			if (type === 'reader') {
				$qsa(root, '.readCompreHensionItem').forEach((item) => {
					// 小题选项
					const options = $qsa(item, ['ul li .after', ...completion_selectors, 'ul li label:not(.before)'].join(', '));
					// 小题类型，直接复用单选填空等
					const typeInputs = $qsa(item, 'input[name="readCompreHension-childType"]');
					elements.push({
						// 小题根元素，替代 WorkOptions.root
						root,
						// 小题题目
						titles: [title, $qs(item, 'div')],
						options,
						type: typeInputs
					});
				});
			} else if (type === 'fill') {
				elements.push({
					root,
					type: matchedTypeInput ? [matchedTypeInput] : [],
					titles: [
						title,
						// 手动构建防止格式错乱
						...$qsa(root, 'ul li .comblank').map((option, i) =>
							h(
								'span',
								`(${i + 1}) \n${$qsa(option, 'li[qtype] > div.after')
									.map((o) => `${o.innerText || ''}`)
									.filter(Boolean)
									.join(' , ')}`
							)
						)
					],
					options: [] // 将选项并入题目中 $qsa(root, '.filling_answer')
				});
			} else {
				const options = $qsa(root, ['ul li .after', ...completion_selectors, 'ul li label:not(.before)'].join(', '));

				elements.push({
					root, // 该题根元素，替代 WorkOptions.root
					titles: [
						title,
						...(type === 'line'
							? [
									// 创建临时元素替代原有元素进行搜题、防止 textContent 造成格式混乱
									// /** 连线题第一组 */
									h('div', { innerText: $qs(root, '.firstUlList')?.innerText }),
									// /** 连线题第二组 */
									h('div', { innerText: $qs(root, '.secondUlList')?.innerText })
							  ]
							: type === 'common_options'
							? [
									// 共用选项题额外选项：
									$qs(root, '.commonTm ul.mark_letter')
							  ]
							: type === 'sort'
							? [
									// 排序题额外选项：
									$qs(root, '.sortQuesOption')
							  ]
							: [])
					],
					options,
					type: [matchedTypeInput]
				});
			}
		});

		/** 新建答题器 */
		const worker = new OCSWorker({
			elements: elements,
			thread: thread ?? 1,
			answerSeparators: answerSeparators.split(',').map((s) => s.trim()),
			/** 默认搜题方法构造器 */
			answerer: createCommonAnswerer({
				titleTransform: (elements, ctx) => chapterTestTaskQuestionTitleTransform(elements.titles),
				optionsTransform: (elements, ctx) => {
					const type = resolveCxElementQuestionType(elements) || 'unknown';
					ctx.type = type as any;
					if (type === 'completion') return '';
					const optResults = (ctx.elements.options ?? []).filter(Boolean).map((o: any) => extractTextWithImages(o));
					return {
						text: optResults.map((r) => r.text).join('\n'),
						cacheOptions: optResults.map((r) => r.text),
						images: optResults.flatMap((r) => r.images)
					};
				},
				answererWrappers,
				period
			}),

			work: async (ctx) => {
				const { elements, searchInfos } = ctx;
				const type = resolveCxElementQuestionType(elements);

				if (type && (type === 'completion' || type === 'multiple' || type === 'judgement' || type === 'single')) {
					const resolver = createDefaultQuestionResolver(ctx, (o) => extractTextWithImages(o).text)[type];

					const handler: DefaultWork<any>['handler'] = (type, answer, option, ctx) => {
						if (type === 'judgement' || type === 'single' || type === 'multiple') {
							// 检查是否已经选择
							const checked =
								option?.parentElement?.querySelector('label input')?.getAttribute('checked') === 'checked' ||
								// 适配2023/9月最新版本
								option?.parentElement?.getAttribute('aria-checked') === 'true' ||
								// 适配2023/9月最新版本（阅读理解里）
								!!option?.parentElement?.querySelector('.check_answer');
							if (checked) {
								// 跳过
							} else {
								option?.click();
							}
						} else if (type === 'completion' && answer.trim()) {
							const formatted = formatCompletionAnswer(answer);
							const text = option?.parentElement?.querySelector('textarea');
							const textareaFrame = option?.parentElement?.querySelector('iframe');
							// 26年下半年新版单行填空题
							const InpDIV = option?.parentElement?.querySelector('.InpDIV');
							if (text) {
								text.value = formatted;
							}
							if (textareaFrame?.contentDocument) {
								textareaFrame.contentDocument.body.innerHTML = formatted;
							}
							if (InpDIV) {
								InpDIV.innerHTML = answer;
							}
							if (option?.parentElement?.parentElement) {
								/** 如果存在保存按钮则点击 */
								$qs(option.parentElement.parentElement, '[onclick*=saveQuestion]')?.click();
							}
						}
					};

					return await resolver(searchInfos, elements.options as HTMLElement[], handler);
				}
				// 连线题自定义处理
				else if (type && type === 'line') {
					// 连线题选择框
					const lineSelectBox = $qsa(ctx.root!, '.thirdUlList .dept_select');

					// 第二组图片按文档顺序对应字母 A、B、C...
					// （图片连线题答案为 `1-[图片N]`，N 为搜题时发送的图片编号）
					const secondGroupImages = $qsa<HTMLImageElement>(ctx.root!, '.secondUlList img').map((img) => img.src);

					const select = (el: HTMLElement, opt_val: string) => {
						const selected = el.querySelector(`option[selected]`);
						const opt = el.querySelector(`option[value="${opt_val}"]`);
						selected?.removeAttribute('selected');
						if (opt) {
							opt.setAttribute('selected', '');
						}
					};

					for (const answers of searchInfos.map((info) => info.results.map((res) => res.answer))) {
						for (const ans of answers) {
							const splited_ans = splitAnswer(ans);
							if (splited_ans.length !== 0 && lineSelectBox.length === splited_ans.length) {
								// 先将答案映射为第二组选项字母（支持图片占位符），全部可解析才执行选择
								const resolved = splited_ans.map((item) =>
									resolveCxLineAnswer(elements.titles, secondGroupImages, item)
								);
								if (resolved.every((item): item is string => !!item)) {
									//  选择答案
									for (let index = 0; index < lineSelectBox.length; index++) {
										const box = lineSelectBox[index];
										select(box, resolved[index]);
										const text = box.parentElement?.querySelector('.chosen-single span');
										if (text) text.textContent = resolved[index];
										await $.sleep(200);
									}
									return { finish: true };
								}
							}
						}
					}

					return { finish: false };
				}
				// 完形填空
				else if (type && type === 'fill') {
					return await commonReaderAndFillHandle(
						searchInfos,
						$qsa(ctx.root, 'ul li .comblank').map((blank) => $qsa(blank, 'li div.after')),
						(el) => !!$qs(el.parentElement!, '.check_answer')
					);
				}
				// 共用选项题目
				else if (type && type === 'common_options') {
					// 共用选项题小题选择区域
					const commonOptionsSelectBoxs = $qsa(elements.root!, '.commonTm .B-answerCon');
					for (const answers of searchInfos.map((info) => info.results.map((res) => res.answer))) {
						for (const ans of answers) {
							const splited_ans = splitAnswer(ans);
							if (splited_ans.length !== 0 && commonOptionsSelectBoxs.length === splited_ans.length) {
								//  选择答案
								for (let index = 0; index < commonOptionsSelectBoxs.length; index++) {
									const box = commonOptionsSelectBoxs[index];
									if (splited_ans[index]) {
										// label列表全是ABCD的选择格子
										const label = Array.from(box.querySelectorAll<HTMLElement>('label .num_option')).at(
											getOrderByChar(splited_ans[index])
										);
										// 已被选择
										if (label?.classList.contains('check_answer')) {
											continue;
										}
										label?.click();
										await $.sleep(200);
									}
								}
								return { finish: true };
							}
						}
					}
				}

				return { finish: false };
			},

			/** 元素准备完毕后回调（仅一次）：填充全部题目，面板立即显示全部题目 */
			async onResultsInit(_curr, _index, res) {
				await CommonProject.scripts.workResults.methods.fillAll(
					res.map((r, i) => simplifyWorkResult(r, chapterTestTaskQuestionTitleText, i))
				);
			},

			/** 完成答题后 */
			async onResultsUpdate(curr, index, res) {
				await CommonProject.scripts.workResults.methods.update(
					index,
					simplifyWorkResult(curr, chapterTestTaskQuestionTitleText, index)
				);

				// 没有完成时随机作答
				if (curr.result?.finish === false && curr.resolved === true) {
					const options = curr.ctx?.elements?.options || [];

					const type = resolveCxElementQuestionType(curr.ctx?.elements);

					const commonSetting = CommonProject.scripts.settings.cfg;

					if (
						commonSetting['randomWork-choice'] &&
						(type === 'judgement' || type === 'single' || type === 'multiple')
					) {
						$console.log('正在随机作答');

						const option = options[Math.floor(Math.random() * options.length)];
						// @ts-ignore 随机选择选项
						option?.parentElement?.querySelector('a,label')?.click();
					} else if (commonSetting['randomWork-complete'] && type === 'completion') {
						$console.log('正在随机作答');

						// 随机填写答案
						for (const option of options) {
							const textarea = option?.parentElement?.querySelector('textarea');
							const completeTexts = commonSetting['randomWork-completeTexts-textarea'].split('\n').filter(Boolean);
							const text = completeTexts[Math.floor(Math.random() * completeTexts.length)];
							const textareaFrame = option?.parentElement?.querySelector('iframe');

							if (text) {
								if (textarea) {
									textarea.value = text;
								}
								if (textareaFrame?.contentDocument) {
									textareaFrame.contentDocument.body.innerHTML = text;
								}
							} else {
								$console.error('请设置随机填空的文案');
							}

							await $.sleep(500);
						}
					}
				}
			},
			onElementSearched(elements) {
				const type = resolveCxElementQuestionType(elements);

				/** 判断题转换成文字，以便于答题程序判断 */
				if (type === 'judgement') {
					elements.options = elements.options || [];
					elements.options.forEach((option) => {
						if (!option) return;
						const opt = option?.textContent?.trim() || '';
						if (opt.includes('对') || opt.includes('错')) {
							// 2023/8/5日后超星已修复判断题，将图片修改成文字，如果已经有对错的文本，则不需要再转换
						}
						// 如果是英语的对错题目，他是一个英文单词 True,False
						else if (opt === 'True') {
							option.textContent = '√';
						} else if (opt === 'False') {
							option.textContent = 'x';
						}
						// 支持香港地区的繁体字
						else if (opt === '對') {
							option.textContent = '√';
						} else if (opt === '錯') {
							option.textContent = 'x';
						} else {
							const ri = option.querySelector('.ri');
							const span = document.createElement('span');
							span.innerText = ri ? '√' : '×';
							option.appendChild(span);
						}
					});
				}
			}
		});

		try {
			const results = await worker.doWork({ enable_debug: BackgroundProject.scripts.dev.cfg.enable_answerer_debug });
			// 章节测试未使用 commonWork，这里手动触发状态更新
			CommonEvents.emitWorkerStateChange('done');

			const msg = `答题完成，将等待 ${stopSecondWhenFinish} 秒后进行保存或提交。`;
			$console.info(msg);
			$message.info({ content: msg, duration: stopSecondWhenFinish });
			await $.sleep(stopSecondWhenFinish * 1000);

			// 处理提交
			await worker.uploadHandler({
				type: upload,
				results,
				async callback(finishedRate, uploadable) {
					const msg = `完成率 ${finishedRate.toFixed(2)}% :  ${uploadable ? '3秒后将自动提交' : '3秒后将自动保存'} `;
					$console.info(msg);
					$message.success({ content: msg, duration: 3 });

					await $.sleep(3000);

					if (uploadable) {
						// @ts-ignore 提交
						frameWindow.btnBlueSubmit();

						await $.sleep(3000);
						/** 确定按钮 */
						// @ts-ignore 确定
						frameWindow.submitCheckTimes();
						// @ts-ignore 2024/4 更新后上方函数无法关闭弹窗，需要手动关闭确定弹窗
						top.$('#workpop').hide();
					} else {
						// @ts-ignore 禁止弹窗
						frameWindow.alert = () => {};
						// @ts-ignore 暂时保存
						if (frameWindow.noSubmit) frameWindow.noSubmit();
					}
				}
			});

			// 还原尺寸状态
			if (visual_state === 'minimize' && BackgroundProject.scripts.render.cfg.visual !== 'minimize') {
				CORSUtils.panelMinimize();
			}
		} catch (e) {
			console.error(e);
			$msgwc.error({ content: String(e), duration: 0 });
		}

		worker.emit('done');
	},
	/**
	 * 带音频的PPT
	 */
	async readPPTWithAudio(win: Window & { swiperNext?: Function }) {
		// 关闭音视频声音
		$qsa<HTMLAudioElement>(win.document, 'audio').forEach((audio) => {
			audio.addEventListener('play', () => {
				audio.muted = true;
			});
		});

		// 阅读PPT
		const len = $qsa(win.document, '.swiper-container .swiper-slide').length;
		for (let index = 0; index < len; index++) {
			win.swiperNext?.();
			await $.sleep(1000);
		}
		await $.sleep(3000);
	},
	/**
	 * 链接任务点
	 */
	async hyperlink(a: HTMLElement) {
		// 修改点击事件，防止出现弹窗
		const _click = a.onclick;
		a.onclick = () => false;
		// 点击完成
		a.click();
		// 还原点击事件
		a.onclick = _click;
		await $.sleep(3000);
	}
};

/** 按超星题目页面模式读取题型隐藏域候选列表（与 workOrExam 的选择器保持一致） */
export function getCxQuestionTypeInputs(root: HTMLElement, mode: 'work' | 'exam'): HTMLInputElement[] {
	return $qsa<HTMLInputElement>(root, mode === 'exam' ? 'input[name^="type"]' : 'input[id^="answertype"]');
}

/**
 * 从超星题型隐藏域列表中选取真实题型 input。
 * 非预览模式下页面可能存在多个干扰项（如 name="type"），
 * 优先匹配 name 或 id 符合 answertype<数字> / type<数字> 的节点，无匹配时回退首项。
 */
export function resolveCxQuestionTypeInput(
	inputs?: (HTMLInputElement | null | undefined)[]
): HTMLInputElement | undefined {
	if (!inputs?.length) return undefined;
	return (
		inputs.find((t) => {
			if (!t) return false;
			return (
				/^(?:answertype|type)\d+$/.test(t.getAttribute('name') || '') ||
				/^(?:answertype|type)\d+$/.test(t.getAttribute('id') || '')
			);
		}) ||
		inputs[0] ||
		undefined
	);
}

/** 从预计算元素中解析超星题型（workOrExam 与 chapterTestTask 共用） */
export function resolveCxElementQuestionType(
	elements?: Record<string, any> | null
): ReturnType<typeof getQuestionType> {
	const typeInput = resolveCxQuestionTypeInput(elements?.type as HTMLInputElement[] | undefined);
	return typeInput ? getQuestionType(parseInt(typeInput.value)) : undefined;
}

/**
 * cx 题目类型 ：
 * 0 单选题
 * 1 多选题
 * 2 简答题
 * 3 判断题
 * 4 填空题
 * 5 名词解释
 * 6 论述题
 * 7 计算题
 * 8 其他题(大概率是填空题)
 * 9 分录题
 * 10 资料题
 * 11 连线题
 * 14 完形填空
 * 15 阅读理解
 * 20 共用选项题
 */
export function getQuestionType(
	val: number
):
	| 'single'
	| 'multiple'
	| 'judgement'
	| 'completion'
	| 'line'
	| 'fill'
	| 'reader'
	| 'common_options'
	| 'sort'
	| undefined {
	return val === 0
		? 'single'
		: val === 1
		? 'multiple'
		: val === 3
		? 'judgement'
		: [2, 4, 5, 6, 7, 8, 9, 10].some((t) => t === val)
		? 'completion'
		: val === 11
		? 'line'
		: val === 14
		? 'fill'
		: val === 13
		? 'sort'
		: val === 15
		? 'reader'
		: val === 20
		? 'common_options'
		: undefined;
}

/**
 * 连线题图片答案解析：将单个连线答案项转换为第二组选项字母（A、B、...）。
 *
 * 图片连线题中 AI/题库答案为 `1-[图片2]` 形式，[图片N] 是搜题 env 的图片编号，
 * 其顺序与 titleTransform 按 titles 元素顺序收集的图片一致。
 * 该编号对应的图片若在第二组（右侧列表）中，其位置即字母序号。
 * 纯字母答案（`B`、`1-B`）去除行号前缀后直接返回字母。
 *
 * @param titleElements     该题的 titles 元素数组（与 titleTransform 输入一致）
 * @param secondGroupImages 第二组图片按文档顺序的 URL 列表（对应字母 A、B、...）
 * @param raw               splitAnswer 拆分后的单项答案
 * @returns 选项字母；无法解析时返回 undefined
 */
export function resolveCxLineAnswer(
	titleElements: (HTMLElement | null)[] | undefined,
	secondGroupImages: string[],
	raw: string
): string | undefined {
	// 去除行号前缀（`1-`、`1、`、`1.`、`1 -`）
	const body = raw.replace(/^\s*\d+\s*[-—–、.:：]?\s*/, '').trim();
	if (!body) return undefined;

	const imgMatch = body.match(/\[图片(\d+)\]/);
	if (imgMatch) {
		// 与 titleTransform 收集顺序一致：按 titles 元素顺序遍历图片
		const orderedImages = (titleElements ?? [])
			.filter((t): t is HTMLElement => !!t)
			.flatMap((t) => Array.from(t.querySelectorAll('img')).map((img) => img.src));
		const url = orderedImages[parseInt(imgMatch[1], 10) - 1];
		const letterIndex = url ? secondGroupImages.indexOf(url) : -1;
		return letterIndex === -1 ? undefined : String.fromCharCode(65 + letterIndex);
	}

	// 字母答案（`B`、`1-B` 去除前缀后）
	return /^[A-Za-z]$/.test(body) ? body.toUpperCase() : undefined;
}

const CX_LINE_GROUP_SELECTOR = '[class*="line_wid_"].fl, [class*="line_wid_"].fr';
const CX_LINE_SECOND_GROUP_IMAGE_SELECTOR = '[class*="line_wid_"].fr img';

export function getWorkOrExamTitles(root: HTMLElement, previewMode: boolean): HTMLElement[] {
	const selectors = previewMode
		? [
				':scope > h3',
				`:scope > div:not(${[
					'.stem_answer',
					'.mark_answer',
					// 排除阅读理解选项区域
					'.readComprehensionQues',
					// 排除完形填空选项区域，下方手动并入
					'.clozeTextQues'
				].join(', ')})`,
				':scope > p',
				CX_LINE_GROUP_SELECTOR
		  ]
		: ['.splitS-left > .mark_name', CX_LINE_GROUP_SELECTOR];
	return $qsa(root, selectors.join(',')).filter(
		(e) => !!e.textContent?.trim() || (e.matches(CX_LINE_GROUP_SELECTOR) && !!e.querySelector('img'))
	);
}

export function getCxLineSecondGroupImages(root: HTMLElement): string[] {
	return $qsa<HTMLImageElement>(root, CX_LINE_SECOND_GROUP_IMAGE_SELECTOR).map((img) => img.src);
}

/**
 * 需要等待的题目资源选择器：
 * 仅统计 .TiMu 题目区域内、搜题实际依赖的超星资源——
 * 题目图片（/star3/origin）、附件视频（/attachment）、音频（/audioplay）。
 */
const QUESTION_RESOURCE_SELECTOR = [
	'img[src*="/star3/origin"]',
	'video[src*="/attachment"]',
	'audio[src*="/audioplay"]'
]
	.map((e) => `.TiMu ${e}`)
	.join(', ');

/**
 * 列出题目资源（有 src 且已挂载；选择器本身已带 src 条件，此处为防御性过滤）。
 * 仅统计当前文档直属资源：querySelectorAll 不会进入 iframe 的 contentDocument，
 * iframe 内部（如 ueditor 编辑器内容）的嵌套资源不参与计算。
 */
function listQuestionResources(doc: Document): HTMLElement[] {
	return Array.from(doc.querySelectorAll<HTMLElement>(QUESTION_RESOURCE_SELECTOR)).filter(
		(el) => el.isConnected && !!el.getAttribute('src')
	);
}

/** 统计题目资源数量 */
export function countQuestionResources(doc: Document): number {
	return listQuestionResources(doc).length;
}

/**
 * 章节测试资源等待：
 * - 等待题目区域内的图片/视频/音频资源加载完成后再开始答题（图片题/连线题依赖资源内容搜题）
 * - 某个资源加载失败时重试一次（重赋值 src / 调用 load() 触发重新加载），重试后仍失败则跳过、不阻塞整体
 * - 超过超时时间仍未完成时抛出错误，由调用方退出自动答题
 * - media 元素为 preload="none" 且尚未开始加载时跳过（不会主动加载，等下去只会超时）
 *
 * 注意：元素来自 iframe 文档（不同 realm），必须用 tagName 判断类型，不能用 instanceof。
 *
 * @param doc     题目所在文档（章节测试位于 iframe 内）
 * @param timeout 超时时间（毫秒），默认 60 秒（1 分钟）
 */
export function waitForQuestionResources(doc: Document, timeout = 60 * 1000): Promise<void> {
	const resources = listQuestionResources(doc);
	if (resources.length === 0) {
		return Promise.resolve();
	}

	type State = 'pending' | 'loaded' | 'error';

	const stateOf = (el: HTMLElement): State => {
		const tag = el.tagName;
		if (tag === 'IMG') {
			const img = el as HTMLImageElement;
			return img.complete ? (img.naturalWidth > 0 ? 'loaded' : 'error') : 'pending';
		}
		if (tag === 'VIDEO' || tag === 'AUDIO') {
			const media = el as HTMLMediaElement;
			if (media.error) return 'error';
			return media.readyState >= 2 ? 'loaded' : 'pending';
		}
		if (tag === 'IFRAME') {
			// 跨域 iframe 读取不到内容状态（contentDocument 为 null），视为已加载，不做无谓等待
			const frame = el as HTMLIFrameElement;
			return frame.contentDocument
				? frame.contentDocument.readyState === 'complete'
					? 'loaded'
					: 'pending'
				: 'loaded';
		}
		return 'loaded';
	};

	const reload = (el: HTMLElement) => {
		try {
			const src = el.getAttribute('src') || '';
			if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
				(el as HTMLMediaElement).load();
			} else {
				// 先清空再赋值，强制浏览器重新发起请求
				el.setAttribute('src', '');
				el.setAttribute('src', src);
			}
		} catch {
			// 忽略重载异常
		}
	};

	/** 加载失败重试一次；重试后仍失败则跳过（不阻塞整体） */
	const retry = (el: HTMLElement, retried: boolean): Promise<void> => {
		const src = el.getAttribute('src');
		if (retried) {
			console.warn(`资源重试加载后仍失败，跳过：${src}`);
			return Promise.resolve();
		}
		console.warn(`资源加载失败，重试一次：${src}`);
		reload(el);
		return waitOne(el, true);
	};

	function waitOne(el: HTMLElement, retried: boolean): Promise<void> {
		const state = stateOf(el);
		// 加载/失败事件可能在监听前已触发，需优先判断当前状态
		if (state === 'loaded') return Promise.resolve();
		if (state === 'error') return retry(el, retried);
		return new Promise<void>((resolve) => {
			const isMedia = el.tagName === 'VIDEO' || el.tagName === 'AUDIO';
			const okEvent = isMedia ? 'loadeddata' : 'load';
			const cleanup = () => {
				el.removeEventListener(okEvent, onOk);
				el.removeEventListener('error', onError);
			};
			const onOk = () => {
				cleanup();
				resolve();
			};
			const onError = () => {
				cleanup();
				retry(el, retried).then(resolve);
			};
			el.addEventListener(okEvent, onOk);
			el.addEventListener('error', onError);
		});
	}

	return Promise.race([
		Promise.all(
			resources
				// preload="none" 且未开始加载的媒体不会主动加载，跳过避免假超时
				.filter((el) => {
					const isMedia = el.tagName === 'VIDEO' || el.tagName === 'AUDIO';
					return !(isMedia && (el as HTMLMediaElement).preload === 'none' && (el as HTMLMediaElement).readyState === 0);
				})
				.map((el) => waitOne(el, false))
		).then(() => undefined),
		new Promise<never>((resolve, reject) =>
			setTimeout(() => reject(new Error(`题目资源加载超时（${timeout / 1000}秒）`)), timeout)
		)
	]);
}

/**
 * 章节测试和作业考试两个不同类型通用
 * 完形填空处理器，每次选择都会保存答案，所以使用 sleep 间隔防止请求并发
 *
 * @param options 每个小题中的每个选项数组
 **/
async function commonReaderAndFillHandle(
	searchInfos: SearchInformation[],
	options: (HTMLElement | null)[][],
	isChecked: (el: HTMLElement) => boolean
) {
	for (const answers of searchInfos.map((info) => info.results.map((res) => res.answer))) {
		let ans = answers;

		if (ans.length === 1) {
			ans = splitAnswer(ans[0]);
		}

		const { answerSeparators } = CommonProject.scripts.settings.methods.getWorkOptions();
		if (ans.filter(Boolean).length !== 0 && options.length !== 0) {
			for (let index = 0; index < ans.length; index++) {
				const options_in_unit = options[index];

				const optionsText = options_in_unit.map((o) => o?.innerText || '');
				const result = resolveSingle(
					answers,
					optionsText,
					answerSeparators.split(',').map((s) => s.trim())
				);

				if (result.finish && result.option !== undefined) {
					const index = optionsText.indexOf(result.option);
					const opt = index !== -1 ? options_in_unit[index] : options_in_unit[0];

					if (opt && !isChecked(opt)) {
						opt.click();
						await $.sleep(200);
					}
				}
			}

			return { finish: true };
		}
	}

	return { finish: false };
}

function hasFaceRecognition() {
	// 人脸元素有时候 src 属性为空字符串，所以这里需要判断 src 是否为空字符串，如是则人脸识别会出现。
	const faces = $qsa<HTMLImageElement>(top?.document || document, '#fcqrimg');
	let active = false;
	for (const face of faces) {
		const src = face.getAttribute('src');
		if (src) {
			active = true;
			break;
		}
	}
	return active;
}

function hasNewFaceRecognition() {
	const faces = $qsa<HTMLImageElement>(top?.document || document, '.chapterVideoFaceMaskDiv');
	let active = false;
	for (const face of faces) {
		if (face.style.display !== 'none') {
			active = true;
			break;
		}
	}
	return active;
}

/**
 * 等待新版人脸识别，视频开头会出现的人脸识别
 */
function waitForNewFaceRecognition() {
	let notified = false;

	return new Promise<void>((resolve) => {
		const interval = setInterval(() => {
			// 人脸元素有时候 src 属性为空字符串，所以这里需要判断 src 是否为空字符串，如是则人脸识别会出现。
			const active = hasNewFaceRecognition();
			if (active) {
				if (!notified) {
					notified = true;
					const msg = '检测到人脸识别，请手动进行识别后脚本才会继续运行。';
					if (CXProject.scripts.study.cfg.notifyWhenHasFaceRecognition) {
						CommonProject.scripts.settings.methods.notificationBySetting(msg, { duration: 0 });
					}
					$message.warn({ content: msg, duration: 0 });
					$console.warn(msg);
				}
			} else {
				clearInterval(interval);
				resolve();
			}
		}, 3000);
	});
}
/**
 * 等待人脸识别
 */
function waitForFaceRecognition() {
	let notified = false;

	return new Promise<void>((resolve) => {
		const interval = setInterval(() => {
			// 人脸元素有时候 src 属性为空字符串，所以这里需要判断 src 是否为空字符串，如是则人脸识别会出现。
			const active = hasFaceRecognition();
			if (active) {
				if (!notified) {
					notified = true;
					const msg = '检测到人脸识别，请手动进行识别后脚本才会继续运行。';
					if (CXProject.scripts.study.cfg.notifyWhenHasFaceRecognition) {
						CommonProject.scripts.settings.methods.notificationBySetting(msg, { duration: 0 });
					}
					$message.warn({ content: msg, duration: 0 });
					$console.warn(msg);
				}
			} else {
				clearInterval(interval);
				resolve();
			}
		}, 3000);
	});
}

/**
 * 答题程序位于其他 iframe 中，而 methods.pin 等 是依赖于 setTab 方法的，所以需要重新定义一个顶层函数来调用 pin 方法
 * 跨域调用
 */

const CORSUtils = {
	pinWorkPanel: cors.defineTopFunction(() => {
		BackgroundProject.scripts.render.methods.pin(CommonProject.scripts.workResults);
	}),
	panelNormal: cors.defineTopFunction(() => {
		BackgroundProject.scripts.render.methods.normal();
	}),
	panelMinimize: cors.defineTopFunction(() => {
		BackgroundProject.scripts.render.methods.minimize();
	})
};
