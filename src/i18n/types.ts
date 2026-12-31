/** Locale UI chrome for Refined-X (not brand/content identity). */

import type { GuestbookErrorCode } from '../scripts/guestbook';
import type { LinksErrorCode } from '../scripts/links-sonar';
import type { GuestbookAuthCopy } from '../scripts/guestbook-auth';

export const WRITING_STATUSES = ['updating', 'disputed', 'finished'] as const;
export type WritingStatus = (typeof WRITING_STATUSES)[number];

export type UiCopy = {
	nav: {
		writing: string;
		notes: string;
		projects: string;
		guestbook: string;
		links: string;
		about: string;
		primaryAria: string;
		mobileAria: string;
		openMenuAria: string;
		homeAria: (brand: string) => string;
	};
	language: {
		switchTitle: string;
		switchAria: (label: string) => string;
	};
	ask: {
		placeholder: string;
		overlayPlaceholder: string;
		pagePlaceholder: string;
		button: string;
		pageTitle: string;
		pageLede: string;
		openAria: string;
		openTitle: string;
		closeAria: string;
		overlayHeading: string;
		privacyNote: string;
		privacyNoteEphemeral: string;
		/** Shown instead of the privacy note when the build has no remote Ask endpoint. */
		staticNote: string;
		relatedPublic: string;
		readyStatus: string;
		dataSource: string;
	};
	mcp: {
		guideTitle: string;
		guideLede: string;
		guideFollowup: (unsupported: string) => string;
		agentPrompt: (url: string) => string;
		agentPromptMissing: string;
		openAria: string;
		openTitle: string;
		copyButton: string;
		copied: string;
		copyFailed: string;
		resourcesLabel: string;
		llmsBlurb: string;
		openapiBlurb: string;
		healthLabel: string;
		healthBlurb: string;
		closeAria: string;
	};
	home: {
		sectionAria: string;
		aboutHeading: string;
		aboutLink: string;
		latestHeading: string;
		blogLink: string;
		notesHeading: string;
		notesLink: string;
		ossHeading: string;
		ossLink: string;
	};
	notes: {
		label: string;
		homeCrumb: string;
		indexDescription: string;
		indexLede: string;
		articleCountSuffix: (n: number) => string;
		paginationAria: string;
		pageCrumb: (n: number) => string;
		pageProgress: (page: number, total: number) => string;
	};
	writing: {
		label: string;
		seriesHeading: string;
		archiveHeading: string;
		featuredHeading: string;
		faqHeading: string;
		homeCrumb: string;
		browseByTopic: string;
		pageCrumb: (n: number) => string;
		seriesEyebrow: (no: string) => string;
		seriesLabel: string;
		enterSeries: string;
		articlesCount: (n: number) => string;
		curatedQa: string;
		expandAll: (n: number) => string;
		collapseAll: string;
		backToSeries: string;
		relatedMeta: string;
		summaryTitle: string;
		articleCountSuffix: (n: number) => string;
		pageProgress: (page: number, total: number) => string;
	};
	comments: {
		heading: string;
		meta: string;
		note: string;
		loading: string;
		unavailable: string;
		noScript: string;
		openDiscussions: string;
	};
	projects: {
		ossHeading: string;
		featuredHeading: string;
		learningHeading: string;
		coursesHeading: string;
		coursesAria: string;
		courseEmptyAria: string;
		courseCoverAlt: string;
		courseAuthorFallback: string;
		moreHeading: string;
		snippetsHeading: string;
		viewProject: string;
		highlightsAria: string;
		proofAria: (title: string) => string;
		nextCourse: string;
		notYetPublic: string;
		slot: (n: number) => string;
		maintaining: string;
		starsAria: (n: number) => string;
		activityHeading: string;
		activityTotal: (n: number) => string;
		activityNoun: (n: number) => string;
		activityDayAria: (date: string, count: number) => string;
		activityAvatarAlt: (name: string) => string;
		activityProfileAria: (name: string) => string;
		activityKeys: string;
		activitySynced: (date: string) => string;
		activityAria: string;
		projectShotAlt: (title: string) => string;
		courseCoverAltTitle: (title: string) => string;
	};
	tags: {
		heading: string;
		writingCount: (name: string, n: number) => string;
		notesCount: (name: string, n: number) => string;
	};
	topics: {
		label: string;
		allHeading: string;
		directory: string;
		homeCrumb: string;
		indexDescription: string;
		indexLede: string;
		topicTitle: (name: string) => string;
		topicDescription: (name: string) => string;
		articlesCollected: (n: number) => string;
	};
	answers: {
		label: string;
		homeCrumb: string;
		askCta: string;
		indexLede: string;
		answerCrumb: string;
		askAgain: string;
		aboutPerson: (name: string) => string;
	};
	about: {
		profileAria: string;
		linksAria: string;
		cooperationFallback: string;
		allProjects: string;
		askCollaborate: (persona: string) => string;
		askCollaborateButton: string;
		qq: (id: string) => string;
		sendEmail: string;
		copied: string;
		copyFailed: string;
		copyEmail: (email: string) => string;
		copyQq: (id: string) => string;
		contactHeading: string;
		contactLede: string;
	};
	common: {
		home: string;
		close: string;
		relatedReading: string;
		breadcrumbAria: string;
		articleTocAria: string;
		paginationAria: string;
		notFoundDescription: string;
		notFoundTitle: string;
		notFoundLede: string;
		backHome: string;
		backToTop: string;
		browseWriting: string;
		prevPage: string;
		nextPage: string;
		toc: string;
		tocSections: (n: number) => string;
		read: string;
		published: string;
		updated: string;
		readingMinutes: (n: number) => string;
		writingStatus: Record<WritingStatus, string>;
	};
	stats: {
		heading: string;
		articles: string;
		notes: string;
		totalViews: string;
		viewsLabel: string;
		likeAction: string;
		likedLabel: string;
		unlikeAction: string;
		likeFailed: string;
		failed: string;
	};
	/**
	 * Anonymous guestbook. Numeric parameters also accept runtime tokens (`__USED__`,
	 * `__COUNT__`, …) so the board can reuse the same copy for its client-side strings.
	 */
	guestbook: {
		heading: string;
		lede: string;
		/** Machine-facing one-liner for the page `llmSummary` and structured data. */
		summary: string;
		placeholder: string;
		send: string;
		sendAsOwner: string;
		ownerHint: string;
		listHeading: string;
		auth: GuestbookAuthCopy;
		sending: string;
		justNow: string;
		hint: string;
		counter: (used: number | string, max: number | string) => string;
		empty: string;
		loading: string;
		failed: string;
		loadMore: string;
		reply: string;
		replyingTo: (handle: string) => string;
		cancelReply: string;
		likeAction: string;
		unlikeAction: string;
		guest: (handle: string) => string;
		/** Blog-owner replies. The public board always shows this label, including in English. */
		owner: string;
		mine: string;
		retract: string;
		retracted: string;
		slowDown: string;
		slowDownIn: (seconds: number | string) => string;
		replyCount: (n: number | string) => string;
		showingLatest: (n: number | string) => string;
		tooLong: string;
		unavailable: string;
		sendFailed: string;
		noScript: string;
		emojiToggle: string;
		emojiPanel: string;
		errors: Record<GuestbookErrorCode, string>;
	};
	/**
	 * Deep-sea sonar links page. Instrument readouts (`SIGNALS DETECTED`, `SIGNAL LOST`)
	 * stay in the Latin HUD register in every locale, like the home-page diving instrument;
	 * everything the visitor acts on is localized.
	 */
	links: {
		heading: string;
		eyebrow: string;
		lede: string;
		/** Machine-facing one-liner for the page `llmSummary` and structured data. */
		summary: string;
		indexDescription: string;
		signalsDetected: string;
		depthRange: string;
		depthNote: string;
		cta: string;
		ctaButton: string;
		formTitle: string;
		urlLabel: string;
		placeholder: string;
		connect: string;
		connecting: string;
		formNote: string;
		close: string;
		received: string;
		receivedNote: string;
		/** The public wall of submitted links. */
		wallHeading: string;
		wallLede: string;
		wallLoading: string;
		wallEmpty: string;
		wallFailed: string;
		/** State chips on a wall row. */
		wallWaiting: string;
		wallJoined: string;
		unavailable: string;
		noScript: string;
		signalAria: (name: string, depth: string) => string;
		openSite: (name: string) => string;
		errorTitle: string;
		errors: Record<LinksErrorCode, string>;
	};
	footer: {
		navigation: string;
		notes: string;
		resources: string;
		agentLinks: string;
		agentGuide: string;
		tagline: string;
	};
	theme: {
		light: string;
		dark: string;
		toggleAria: (next: string) => string;
	};
	askRuntime: {
		thinkingMessages: readonly string[];
		verifyingLive: string;
		curatedSource: string;
		liveSource: string;
		curatedFootPrimary: string;
		liveFootPrimary: string;
		liveFootPrimaryEphemeral: string;
		followUp: string;
		freshQuestion: string;
		followUpHint: string;
		curatedFootSecondary: string;
		liveFootSecondary: string;
		rateLimited: string;
		timeout: string;
		unavailable: string;
		stop: string;
		ask: string;
		showingCurated: string;
		curatedDone: string;
		findingContent: string;
		challengeUnavailable: string;
		challengeScriptFailed: string;
		challengeFailed: string;
		challengeTimedOut: string;
		previewNotice: string;
		previewOnlineLink: string;
		organizingAnswer: string;
		emptyAnswer: string;
		answerDone: string;
		stoppedText: string;
		stoppedStatus: string;
		temporarilyUnavailable: string;
		loadingVerify: string;
		processingAsk: string;
		turnstileAria: string;
		invalidStream: string;
		invalidStreamEmpty: string;
		incompleteStream: string;
		serviceUnavailable: string;
	};
	askSearch: {
		retry: string;
		answersGroup: string;
		articlesGroup: string;
		aiFallback: string;
		/** Fallback link copy when the build has no live Ask endpoint. */
		aiFallbackSearch: string;
		loadingIndex: string;
		indexFailed: string;
		noResults: string;
	};
};
