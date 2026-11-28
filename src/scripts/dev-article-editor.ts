/** Browser behavior for the local article editor. Loaded only with that dev-only component. */

function messageFor(root: HTMLElement, code: string): string {
	const normalized = code === 'translate_truncated' ? 'translate_failed' : code;
	return (
		root.getAttribute(`data-msg-${normalized.replaceAll('_', '-')}`) ||
		root.getAttribute('data-msg-save-failed') ||
		''
	);
}

function bindEditor(root: HTMLElement) {
	const openButton = root.querySelector<HTMLButtonElement>('[data-editor-open]');
	const panel = root.querySelector<HTMLFormElement>('[data-editor-panel]');
	const titleInput = root.querySelector<HTMLTextAreaElement>('[data-editor-title]');
	const bodyInput = root.querySelector<HTMLTextAreaElement>('[data-editor-body]');
	const saveButton = root.querySelector<HTMLButtonElement>('[data-editor-save]');
	const cancelButton = root.querySelector<HTMLButtonElement>('[data-editor-cancel]');
	const status = root.querySelector<HTMLElement>('[data-editor-status]');
	if (!openButton || !panel || !titleInput || !bodyInput || !saveButton || !cancelButton || !status) return;
	const ui = { openButton, panel, titleInput, bodyInput, saveButton, cancelButton, status };

	const article = root.closest('.page-article');
	const saveLabel = ui.saveButton.textContent ?? '';
	const savingLabel = ui.saveButton.dataset.saving ?? saveLabel;
	let controller: AbortController | null = null;
	let saving = false;

	function setStatus(text: string) {
		ui.status.textContent = text;
	}

	function setEditing(open: boolean) {
		ui.panel.hidden = !open;
		ui.openButton.hidden = open;
		root.classList.toggle('is-open', open);
		article?.classList.toggle('is-dev-editing', open);
		if (open) ui.titleInput.focus();
		else ui.openButton.focus();
	}

	function setBusy(busy: boolean) {
		saving = busy;
		ui.titleInput.disabled = busy;
		ui.bodyInput.disabled = busy;
		ui.saveButton.disabled = busy;
		ui.cancelButton.disabled = busy;
		ui.saveButton.textContent = busy ? savingLabel : saveLabel;
	}

	ui.titleInput.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') event.preventDefault();
	});
	ui.openButton.addEventListener('click', () => setEditing(true));
	ui.cancelButton.addEventListener('click', () => {
		controller?.abort();
		setBusy(false);
		setStatus('');
		setEditing(false);
	});

	root.addEventListener('keydown', (event) => {
		if (ui.panel.hidden) return;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
			event.preventDefault();
			ui.panel.requestSubmit();
		} else if (event.key === 'Escape' && !saving) {
			event.preventDefault();
			ui.cancelButton.click();
		}
	});

	ui.panel.addEventListener('submit', (event) => {
		event.preventDefault();
		void save();
	});

	async function save() {
		const title = ui.titleInput.value.trim();
		if (!title) {
			setStatus(messageFor(root, 'invalid_title'));
			ui.titleInput.focus();
			return;
		}
		const endpoint = root.dataset.endpoint;
		const file = root.dataset.file;
		if (!endpoint || !file) {
			setStatus(messageFor(root, 'save_failed'));
			return;
		}
		controller?.abort();
		controller = new AbortController();
		const signal = controller.signal;
		setBusy(true);
		setStatus(savingLabel);
		try {
			const response = await fetch(endpoint, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ file, title: ui.titleInput.value, body: ui.bodyInput.value }),
				signal,
			});
			const payload = (await response.json().catch(() => null)) as { code?: string; ok?: boolean } | null;
			if (signal.aborted) return;
			if (!response.ok || !payload?.ok) {
				setBusy(false);
				setStatus(messageFor(root, payload?.code || 'save_failed'));
				return;
			}
			setStatus(root.getAttribute('data-msg-saved') ?? '');
			window.location.reload();
		} catch {
			if (signal.aborted) return;
			setBusy(false);
			setStatus(messageFor(root, 'save_failed'));
		}
	}
}

export function initDevArticleEditors() {
	for (const root of document.querySelectorAll<HTMLElement>('[data-dev-article-editor]')) {
		if (root.dataset.devEditorReady === '1') continue;
		root.dataset.devEditorReady = '1';
		bindEditor(root);
	}
}
