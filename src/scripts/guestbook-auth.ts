export type GuestbookAuthCopy = {
	heading: string;
	login: string;
	register: string;
	logout: string;
	identifier: string;
	username: string;
	email: string;
	password: string;
	passwordHint: string;
	showRegister: string;
	showLogin: string;
	alternative: string;
	providersUnavailable: string;
	github: string;
	registered: string;
	failed: string;
	oauthFailed: string;
	errors: Record<string, string>;
};

export type GuestbookIdentity = {
	account: { name: string } | null;
	providers: string[];
	canReplyAsOwner: boolean;
};

export function initGuestbookAuth(
	root: HTMLElement,
	endpoint: string,
	onChange: () => Promise<void>,
	fetchImpl: typeof fetch,
) {
	const panel = root.querySelector<HTMLElement>('[data-guestbook-auth]');
	const login = panel?.querySelector<HTMLFormElement>('[data-guestbook-login]');
	const register = panel?.querySelector<HTMLFormElement>('[data-guestbook-register]');
	const status = panel?.querySelector<HTMLElement>('[data-guestbook-auth-status]');
	const session = root.querySelector<HTMLElement>('[data-guestbook-session]');
	const name = session?.querySelector<HTMLElement>('[data-guestbook-account-name]');
	const avatar = session?.querySelector<HTMLElement>('[data-guestbook-account-avatar]');
	const logout = session?.querySelector<HTMLButtonElement>('[data-guestbook-logout]');
	const sessionStatus = session?.querySelector<HTMLElement>('[data-guestbook-session-status]');
	if (!panel || !login || !register || !status || !session || !name || !logout || !sessionStatus) return null;
	const labels = JSON.parse(panel.dataset.guestbookAuthLabels ?? '{}') as GuestbookAuthCopy;
	const providerLinks = Array.from(panel.querySelectorAll<HTMLAnchorElement>('[data-guestbook-provider]'));
	const providers = panel.querySelector<HTMLElement>('[data-guestbook-providers]');
	const providerNote = panel.querySelector<HTMLElement>('[data-guestbook-provider-note]');
	const identifier = login.querySelector<HTMLInputElement>('[name="identifier"]');
	const username = register.querySelector<HTMLInputElement>('[name="username"]');
	const showLogin = panel.querySelector<HTMLButtonElement>('[data-guestbook-show-login]');
	const showRegister = panel.querySelector<HTMLButtonElement>('[data-guestbook-show-register]');
	let pending = false;

	const showForm = (form: 'login' | 'register') => {
		const isLogin = form === 'login';
		login.hidden = !isLogin;
		register.hidden = isLogin;
		showLogin?.setAttribute('aria-pressed', String(isLogin));
		showRegister?.setAttribute('aria-pressed', String(!isLogin));
		if (providers) providers.hidden = !isLogin;
		status.textContent = '';
		(isLogin ? identifier : username)?.focus();
	};

	const post = async (action: string, fields: Record<string, FormDataEntryValue> = {}) => {
		const response = await fetchImpl(`${endpoint}/auth/${action}`, {
			method: 'POST',
			mode: 'same-origin',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify(fields),
		});
		if (response.ok) return;
		const payload = await response.json() as { error?: { code?: string } };
		const code = payload.error?.code ?? '';
		throw new Error(Object.hasOwn(labels.errors, code) ? labels.errors[code] : labels.failed);
	};

	const submit = async (form: HTMLFormElement, action: 'login' | 'register') => {
		if (pending) return;
		pending = true;
		const controls = form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input');
		const fields = Object.fromEntries(new FormData(form));
		controls.forEach((control) => { control.disabled = true; });
		form.setAttribute('aria-busy', 'true');
		if (showLogin) showLogin.disabled = true;
		if (showRegister) showRegister.disabled = true;
		status.textContent = '';
		try {
			await post(action, fields);
			form.reset();
			if (action === 'register') {
				showForm('login');
				if (identifier) {
					identifier.value = String(fields.username);
					identifier.focus();
				}
				status.textContent = labels.registered;
			} else {
				await onChange();
				if (!panel.hidden) status.textContent = labels.failed;
			}
		} catch (error) {
			status.textContent = error instanceof Error && Object.values(labels.errors).includes(error.message)
				? error.message : labels.failed;
		} finally {
			pending = false;
			controls.forEach((control) => { control.disabled = false; });
			form.removeAttribute('aria-busy');
			if (showLogin) showLogin.disabled = false;
			if (showRegister) showRegister.disabled = false;
		}
	};

	login.addEventListener('submit', (event) => { event.preventDefault(); void submit(login, 'login'); });
	register.addEventListener('submit', (event) => { event.preventDefault(); void submit(register, 'register'); });
	showRegister?.addEventListener('click', () => showForm('register'));
	showLogin?.addEventListener('click', () => showForm('login'));
	logout.addEventListener('click', async () => {
		if (logout.disabled) return;
		logout.disabled = true;
		sessionStatus.textContent = '';
		try {
			await post('logout');
			await onChange();
			if (!session.hidden) sessionStatus.textContent = labels.failed;
		} catch {
			sessionStatus.textContent = labels.failed;
		} finally {
			logout.disabled = false;
		}
	});

	const view = root.ownerDocument.defaultView;
	if (view) {
		const url = new URL(view.location.href);
		if (url.searchParams.get('auth') === 'failed') {
			status.textContent = labels.oauthFailed;
			url.searchParams.delete('auth');
			view.history.replaceState(view.history.state, '', url);
		}
	}

	return {
		update(identity: GuestbookIdentity) {
			panel.hidden = identity.account !== null || identity.canReplyAsOwner;
			session.hidden = identity.account === null;
			name.textContent = identity.account?.name ?? '';
			if (avatar) avatar.textContent = [...(identity.account?.name ?? '')][0] ?? '';
			for (const link of providerLinks) {
				const href = link.dataset.providerHref;
				const enabled = !!href && identity.providers.includes(link.dataset.guestbookProvider ?? '');
				if (enabled) link.setAttribute('href', href);
				else link.removeAttribute('href');
				link.setAttribute('aria-disabled', String(!enabled));
			}
			if (providers) providers.hidden = login.hidden;
			if (providerNote) providerNote.hidden = providerLinks.every((link) => link.hasAttribute('href'));
		},
		focus() { (login.hidden ? username : identifier)?.focus(); },
	};
}
