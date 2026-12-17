import { $message, $modal, $ui, $gm, h } from 'easy-us';
import { AnswerWrapperParser } from '@ocsjs/core';
import type { AnswererWrapper } from '@ocsjs/core';
import { CommonProject, CommonEvents } from '../projects/common';
import { createAnswererWrapperSection } from './ui';
import { confirmRiskyAnswerWrappers } from './answer-wrapper-security';

/**
 * 题库配置弹窗（独立 UI 函数，从 CommonProject.scripts.settings 的 answererWrappersButton 抽离）
 *
 * 使用方：
 * - 全局设置中的「题库配置」按钮（onChanged 回写按钮文案）
 * - 搜索结果卡片 ⚙ 按钮（直接打开，无需跳转设置界面）
 */

/** 题库启停状态接入（题库卡片组件回调，组件实现见 utils/ui.ts） */
const answererListHandlers = {
	isDisabled: (name: string) => CommonProject.scripts.settings.cfg.disabledAnswererWrapperNames.includes(name),
	onToggle: (name: string, disabled: boolean) => {
		if (disabled) {
			CommonProject.scripts.settings.cfg.disabledAnswererWrapperNames = [
				...CommonProject.scripts.settings.cfg.disabledAnswererWrapperNames,
				name
			];
			$message.warn({
				content: '题库：' + name + ' 已被停用，如需开启请在：通用-全局设置-题库配置中开启。',
				duration: 30
			});
		} else {
			CommonProject.scripts.settings.cfg.disabledAnswererWrapperNames =
				CommonProject.scripts.settings.cfg.disabledAnswererWrapperNames.filter((n) => n !== name);
			$message.success({
				content: '题库：' + name + ' 已启用。',
				duration: 3
			});
		}
	}
};

/**
 * 打开题库配置弹窗（教程 + 手动填写 + 题库列表 + 题库控件 GUI）
 * @param options.onChanged 配置数量变化时回写（如设置按钮文案：'当前有N个可用题库' / '点击配置'）
 */
export function openAnswererConfigModal(options?: { onChanged?: (text: string) => void }) {
	const OCS_TYPE = CommonProject.scripts.settings.cfg.OCS_TYPE;
	const aw: any[] = CommonProject.scripts.settings.cfg.answererWrappers || [];

	/** 题库列表容器：打开弹窗 / 题库变更时重新渲染，组件内部自动检测延迟 */
	const listContainer = h('div');
	const renderAnswererList = () => {
		const current: any[] = CommonProject.scripts.settings.cfg.answererWrappers || [];
		listContainer.replaceChildren(
			...(current.length ? [createAnswererWrapperSection(current, '已解析的题库配置：', answererListHandlers)] : [])
		);
	};
	renderAnswererList();
	const textarea = h(
		'textarea',
		{
			className: 'modal-input',
			style: {
				// 已存在题库配置时压缩输入区高度（64px），聚焦时自动扩展到 120px
				minHeight: aw.length ? '64px' : document.documentElement.clientHeight < 800 ? '120px' : '240px',
				width: 'calc(100% - 20px)',
				maxWidth: '100%'
			},
			placeholder: aw.length ? '重新输入题库配置' : '输入你的题库配置...，不会请看上方填写教程'
		},
		aw.length === 0 ? '' : JSON.stringify(aw, null, 4)
	);
	let textareaDirty = false;
	textarea.addEventListener('input', () => {
		textareaDirty = true;
	});
	// 输入区域点击/聚焦时自动增高，便于编辑长配置
	textarea.addEventListener('focus', () => {
		textarea.style.minHeight = '120px';
	});
	textarea.addEventListener('click', () => {
		textarea.style.minHeight = '120px';
	});

	const select = $ui.tooltip(
		h(
			'select',
			{
				className: 'base-style-active-form-control',
				style: { backgroundColor: '#eef2f7', borderRadius: '2px', padding: '2px 8px' }
			},
			[
				h('option', '默认'),
				h(
					'option',
					{
						title:
							'大学生网课题库接口适配器: 将不同的题库整合为一个API接口。详细查看 https://github.com/DokiDoki1103/tikuAdapter'
					},
					'TikuAdapter'
				)
			]
		)
	);

	/**
	 * 保存解析后的题库配置（含去重、上限、白名单校验与成功提示）
	 * @returns 配置是否成功写入
	 */
	const applyAwsInternal = async (awsResult: AnswererWrapper[]): Promise<boolean> => {
		awsResult = AnswerWrapperParser.fromObject(awsResult);
		if (awsResult.length === 0) {
			$modal.alert({ content: '题库配置不能为空，请重新配置。' });
			return false;
		}

		// 唯一化处理
		const result_set: AnswererWrapper[] = [];
		for (const res of awsResult) {
			if (result_set.find((i) => JSON.stringify(i) === JSON.stringify(res))) {
				continue;
			}
			result_set.push(res);
		}
		awsResult = result_set;

		// 判断新旧是否一致，如果一致则提示（视为成功：配置已生效，无需重复写入）
		if (JSON.stringify(CommonProject.scripts.settings.cfg.answererWrappers) === JSON.stringify(awsResult)) {
			$modal.alert({ content: h('div', ['✅️已应用题库配置，但您新配置的题库似乎没有变化~']) });
			return true;
		}

		// 判断题库是否超过限制（10个），如果超过则提示
		if (awsResult.length > 10) {
			$modal.alert({
				content: h('div', [
					'题库配置过多可能会导致答题效率降低，建议不超过10个题库，目前解析到' +
						awsResult.length +
						'个题库，请删除一些不必要的题库后重新配置！'
				])
			});
			return false;
		}

		// 安全检测：解析器（handler）代码将在答题时以用户身份执行，
		// 若存在可疑代码特征（网络请求/读取存储/混淆代码等）需用户确认后才允许保存
		const confirmed = await confirmRiskyAnswerWrappers(awsResult);
		if (!confirmed) {
			return false;
		}

		// 全局跨域提交改动事件
		CommonEvents.emitAnswererChanged(awsResult, CommonProject.scripts.settings.cfg.answererWrappers);

		// ============================ 配置成功 ============================

		CommonProject.scripts.settings.cfg.answererWrappers = awsResult;
		options?.onChanged?.('当前有' + awsResult.length + '个可用题库');
		// 配置成功不再弹窗，改用 message 提示（附带刷新按钮），减少操作流程
		$message.success({
			duration: 0,
			content: h('span', [
				'🎉 配置已保存，',
				h(
					'span',
					{
						style: { color: '#2b67ff', cursor: 'pointer', textDecoration: 'underline' },
						onclick: () => {
							if ($gm.isInGMContext()) {
								top?.document.location.reload();
							}
						}
					},
					'点击刷新页面'
				),
				' 或重新答题即可生效。'
			])
		});

		// 格式化文本
		textarea.value = JSON.stringify(awsResult, null, 4);
		textareaDirty = false;

		// 检测 connects.length 是因为 如果在软件的软件设置全局配置中，上下文的 GM_info 会变成空
		const connects: string[] = $gm.getMetadataFromScriptHead('connect');
		if (connects.length) {
			// 检测是否有域名白名单
			const notAllowed: string[] = [];

			// 如果是通用版本，则不检测
			if (connects.includes('*')) {
				return true;
			}

			for (const aw of awsResult) {
				for (const url of [aw.url, aw.gui]) {
					if (url && connects.some((connect) => new URL(url).hostname.includes(connect)) === false) {
						notAllowed.push(url);
					}
				}
			}
			if (notAllowed.length) {
				$modal.alert({
					width: 600,
					maskCloseable: false,
					title: '⚠️警告',
					content: h('div', [
						h('div', [
							'配置成功，但检测到以下 域名/ip 不在脚本的白名单中，请安装 : ',
							h(
								'a',
								{
									href: 'https://docs.ocsjs.com/docs/other/api#全域名通用版本'
								},
								'OCS全域名通用版本'
							),
							'，或者手动添加 @connect ，否则无法进行请求。',
							h(
								'ul',
								notAllowed.map((url) => h('li', new URL(url).hostname))
							)
						])
					])
				});
			}
		}

		return true;
	};

	let saving = false;
	const applyAws = async (awsResult: AnswererWrapper[]): Promise<boolean> => {
		if (saving) return false;
		saving = true;
		try {
			return await applyAwsInternal(awsResult);
		} finally {
			saving = false;
		}
	};

	// 粘贴助手
	const pasteHelper = h(
		'div',
		{
			className: 'secondary'
		},
		[
			'⚠️ 如果无法粘贴，请点->：',
			h('button', '读取剪贴板', (btn) => {
				btn.classList.add('base-style-button');
				btn.onclick = () => {
					navigator.clipboard
						.readText()
						.then((result) => {
							textarea.value = result;
						})
						.catch(() => $message.error('读取剪贴板失败，请检查浏览器权限'));
				};
			}),
			'，并同意浏览器上方的剪贴板读取申请。'
		]
	);

	// 教程入口：Flat 卡片按钮样式（.aw-method-card* 见 custom.less），点击新窗口打开教程
	const guideCard = h(
		'div',
		{
			className: 'aw-method-card',
			style: { margin: '4px' },
			title: '打开题库配置填写教程',
			onclick: () => window.open('https://docs.ocsjs.com/docs/work', '_blank', 'noopener,noreferrer')
		},
		[
			h('span', { className: 'aw-method-card-icon' }, '📖'),
			h('div', { className: 'aw-method-card-body' }, [
				h('div', { className: 'aw-method-card-title' }, '👉 查看题库配置填写教程'),
				h('div', { className: 'aw-method-card-desc' }, [
					'链接：',
					h('span', { className: 'aw-method-card-link' }, 'https://docs.ocsjs.com/docs/work')
				])
			])
		]
	);

	/** 配置说明区（多题库提示；教程卡片见 guideCard、剪贴板提示见 pasteHelper） */
	const manualNotes = $ui.notes([
		...(OCS_TYPE === 'common'
			? [
					[
						h(
							'div',
							{ className: 'secondary' },
							'⚠️ 如果想添加多个不同的题库配置，请在每个配置之间使用三个井号隔开: ###。'
						)
					],
					[h('div', { className: 'secondary' }, '⚠️ 配置第三方题库出现网页弹窗的，点击永久允许连接。')]
			  ]
			: [])
	]);

	/** 清空题库配置（确认后清空并关闭弹窗） */
	const clearAnswererConfig = () => {
		$modal.confirm({
			content: '确定要清空题库配置吗？',
			onConfirm: () => {
				$message.success({ content: '已清空，在答题前请记得重新配置。' });
				modal?.remove();
				CommonProject.scripts.settings.cfg.answererWrappers = [];
				options?.onChanged?.('点击配置');
			}
		});
	};

	/** 统一放大弹窗底部按钮（默认无内边距，偏小） */
	const enlargeFooterButton = (btn: HTMLButtonElement) => {
		btn.style.padding = '4px 12px';
		btn.style.fontSize = '14px';
	};

	/** 手动配置底部（填写/修改区 + 操作按钮），自定义题库获取方式下显示 */
	const manualFooter = h('div', { style: { width: '100%' } }, [
		h('div', { className: 'separator secondary' }, '题库配置填写/修改区'),
		pasteHelper,
		textarea,
		h('div', { style: { marginTop: '12px', fontSize: '12px' } }, [
			// 解析器选项独占一行
			h('div', { style: { marginBottom: '12px' } }, ['解析器：', select]),
			// 清空题库配置左对齐，关闭/保存配置右对齐
			h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end' } }, [
				h('button', '清空题库配置', (btn) => {
					btn.className = 'modal-cancel-button';
					enlargeFooterButton(btn);
					btn.style.marginRight = 'auto';
					btn.onclick = () => clearAnswererConfig();
				}),
				h('button', '关闭', (btn) => {
					btn.className = 'modal-cancel-button';
					enlargeFooterButton(btn);
					btn.style.marginRight = '12px';
					btn.onclick = () => modal?.remove();
				}),
				h('button', '保存配置', (btn) => {
					btn.className = 'modal-confirm-button';
					enlargeFooterButton(btn);
					btn.onclick = async () => {
						const value = textarea.value;

						if (!value) {
							$modal.alert({
								content: h('div', '不能为空！')
							});
							return;
						}
						if (value.includes('adapter-service/search') && (select.value === 'TikuAdapter') === false) {
							$modal.alert({
								content: h('div', [
									'检测到您可能正在使用 ',
									h('a', { href: 'https://github.com/DokiDoki1103/tikuAdapter#readme' }, 'TikuAdapter 题库'),
									'，但是您选择的解析器不是 TikuAdapter，请选择 TikuAdapter 解析器，并填写接口地址即可，例如：http://localhost:8060/adapter-service/search，或者忽略此警告。'
								]),
								confirmButtonText: '切换至 TikuAdapter 解析器，并识别接口地址',
								onConfirm() {
									try {
										const adapterUrl = new URL(textarea.value);
										textarea.value = `${adapterUrl.origin}/adapter-service/search`;
										select.value = 'TikuAdapter';
									} catch {
										$modal.alert({ content: 'TikuAdapter 地址无效，请手动修正后再保存。' });
									}
								}
							});
							return;
						}

						try {
							const awsResult: AnswererWrapper[] = [];
							if (select.value === 'TikuAdapter') {
								if (value.startsWith('http') === false) {
									$modal.alert({
										content: h('div', [
											'格式错误，TikuAdapter解析器只能解析 url 链接，请重新输入！或者查看：',
											h(
												'a',
												{ href: 'https://github.com/DokiDoki1103/tikuAdapter#readme' },
												'https://github.com/DokiDoki1103/tikuAdapter#readme'
											)
										])
									});
									return;
								}
								select.value = '默认';
								awsResult.push({
									name: 'TikuAdapter题库',
									url: value,
									homepage: 'https://github.com/DokiDoki1103/tikuAdapter',
									method: 'post',
									type: 'GM_xmlhttpRequest',
									contentType: 'json',
									headers: {},
									data: {
										// eslint-disable-next-line no-template-curly-in-string
										question: '${title}',
										options: {
											handler: "return (env)=>env.options?.split('\\n')"
										},
										type: {
											handler:
												" return (env)=> env.type === 'single' ? 0 : env.type === 'multiple' ? 1 : env.type === 'completion' ? 3 : env.type === 'judgement' ? 4 : undefined"
										}
									},
									handler: "return (res)=>res.answer.allAnswer.map(i=>([res.question,i.join('#')]))"
								});
							} else {
								const contents = value
									.split('###')
									.map((i) => i.trim())
									.filter(Boolean);
								for (const content of contents) {
									awsResult.push(...(await AnswerWrapperParser.from(content)));
								}
							}

							btn.disabled = true;
							try {
								await applyAws(awsResult);
							} finally {
								btn.disabled = false;
							}
						} catch (e: any) {
							$modal.alert({
								content: h('div', [h('div', '解析失败，原因如下 :'), h('div', e.message)])
							});
						}
					};
				})
			])
		])
	]);

	/** 弹窗内容与底部：代码配置单页结构，已配置列表脱离 notes 独立展示 */
	const modalContent = h('div', [guideCard, manualNotes, listContainer]);
	const modalFooter = manualFooter;

	const modal = $modal.prompt({
		width: 600,
		maskCloseable: false,
		content: modalContent,
		footer: modalFooter
	});

	// 题库变更（保存/清空/远程标签页）时刷新列表；本地未保存文本不被远程变更静默覆盖
	const awChangeListener = CommonProject.scripts.settings.onConfigChange('answererWrappers', (_key, _value, remote) => {
		renderAnswererList();
		if (remote !== false) {
			if (textareaDirty) {
				$message.warn('其他标签页已修改题库配置，当前未保存文本存在冲突，请确认后再保存。');
			} else {
				const current = CommonProject.scripts.settings.cfg.answererWrappers || [];
				textarea.value = current.length ? JSON.stringify(current, null, 4) : '';
			}
		}
	});
	if (modal) {
		const originalRemove = modal.remove.bind(modal);
		modal.remove = () => {
			CommonProject.scripts.settings.offConfigChange(awChangeListener);
			originalRemove();
		};
	}
}
