import { $message, $modal, h } from 'easy-us';

export const $playwright = {
	showError: (mode: 'error' | 'tip' = 'error') => {
		const isTip = mode === 'tip';
		const href = 'https://docs.ocsjs.com/docs/script-helper';
		const contentEl = h('div', [
			isTip
				? '雨课堂作业可继续使用 JS 点击，开启 OCS 桌面端软件辅助后可使用真实鼠标点击，有助于减少验证码触发。查看软件辅助使用说明 => '
				: '当前页面需要下载OCS桌面端，并在桌面端中新建浏览器，在新建的浏览器中才能进行正常刷课，点击链接查看详情 => ',
			h('a', { href: href, target: '_blank' }, href)
		]);
		$modal.alert({
			maskCloseable: isTip,
			title: isTip ? '软件辅助提示' : '⛔ 错误',
			confirmButtonText: '查看详情',
			content: contentEl.cloneNode(true),
			onConfirm() {
				window.open(href, '_blank');
			}
		});
		if (isTip) {
			$message.info({ content: contentEl.cloneNode(true), duration: 10 });
		} else {
			$message.error({ content: contentEl.cloneNode(true), duration: 0 });
		}
	}
};
