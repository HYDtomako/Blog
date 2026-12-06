## Development

```sh
npm install
npm run dev
```

Build and verify:

```sh
npm run build
npm run verify
```

`npm run verify` fails when `/ask` ships without its Turnstile widget, so the build needs the public
site key (`PUBLIC_TURNSTILE_SITE_KEY` in the environment, or a gitignored `.env.production`).

`npm run build` starts with `npm run sync:github`, which refreshes the GitHub contribution
snapshot (`content/github-activity.json`, rendered by `src/components/GitHubActivity.astro`) and
the `stars` field of matching `content/projects/<locale>/*.yaml` entries from
`siteConfig.social.github`. It keeps the previous snapshot and warns when GitHub is unreachable.
`prebuild` also runs `npm run sync:links`.

The live site stays fresh via `.github/workflows/sync-and-deploy.yml`: 21:20 Asia/Shanghai
(GitHub cron is UTC, so `20 13 * * *`), then `npm run sync:github`, `npm run sync:links`, a
content commit to `main`, and `npm run deploy`. Do not schedule `deploy-pages.yml` — that
workflow is a manual GitHub Pages demo. `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
and `PUBLIC_TURNSTILE_SITE_KEY` live in Actions secrets/variables; Worker secrets stay in
the Cloudflare dashboard. Nothing from that list belongs in the tree.

## Stats counters

Page-view and like counts are served by the site Worker itself (`worker/`, D1 `hydblog-stats`) on
the same-origin `/api/stats/*` paths; articles and notes render `src/components/PageStats.astro`,
the home page renders `src/components/SiteStats.astro`, both gated by `stats.enabled` in
`site.config.mjs`. The API is optional at runtime: when it is unreachable the counters stay hidden
and the rest of the page is unaffected. Local previews and automated browsers read the current
counts with `GET /api/stats/page?path=…`, which leaves the view counters unchanged.

```sh
npm run db:migrate:local   # apply worker/migrations to the local D1
npm run dev:worker         # wrangler dev: ./dist assets plus the stats API
npm run db:migrate         # apply migrations to the remote D1
npm run deploy             # build + verify + migrate + wrangler deploy
```

## Admin console

`/admin` (`worker/admin.ts`, presentation in `worker/admin-page.ts`) is a dependency-free,
light HTML console served straight from the Worker; every `/api/admin/*` route needs
`Authorization: Bearer <ADMIN_TOKEN>` (a `wrangler secret`). Its Chinese navigation covers
site overview, traffic statistics, link submissions, and guestbook moderation. A separate login
form reuses the saved token, tolerates unavailable storage, and clears it on logout or HTTP 401.
Overview shows lifetime/today/30-day page views (PV, not unique visitors), pending links and
recent activity. Traffic combines a 30-day chart, UTC daily table and searchable page ranking.
Daily views come from `daily_views` (`worker/migrations/0004_daily_views.sql`); likes,
messages and submissions use their creation dates. Views only reach back to that table's
deployment. Lists are limited to 200 rows; page ranking is the top 200 by views, and moderation
filters/counts cover loaded records only. The dependency-free chart card defaults to rounded SVG
bars and switches to an area trend, with a compact PV/likes/messages/link-applications selector.
UTC axes adapt to the available width; a floating date/value tooltip stays inside the plot on
pointer hover, touch tap or keyboard focus (one Tab stop, arrows/Home/End for dates, Escape to
hide). The footer shows the selected metric total and actual date range, including explicit zero
and empty states; no example data or chart-library dependencies are shipped. Link approval
publishes a dynamic sonar signal automatically; `content/links.json` remains an independent
static authored source, taking priority over approved entries with the same normalized URL. Guestbook deletion confirms removal of
a main message, its replies and related likes. Requests have loading/retry states, mutation
buttons are disabled while processing, and stale responses cannot replace a newer view.

## Guestbook

`/guestbook/` and `/en/guestbook/` render `src/components/pages/GuestbookPage.astro`, which mounts
`src/components/GuestbookBoard.astro`: a public message board served by the same site Worker
(`worker/guestbook-service.ts`, `worker/guestbook-store.ts`, D1 `hydblog-stats`) on the same-origin
`/api/guestbook/*` paths, gated by `guestbook.enabled` in `site.config.mjs`. Messages are plain text,
two levels deep for visitors (a top-level message plus its replies), with per-visitor likes and
retraction of your own fresh messages. The board stays hidden when the API is unreachable.

Posting and replying require an account. Visitors can register with an email, username and password,
then sign in with the username or email. Passwords use salted scrypt and sign-in uses a 30-day
HttpOnly cookie with a server-side session. The internal `GUESTBOOK_PASSWORD_HASHER` Durable Object
runs scrypt within its own CPU budget on Workers Free. It stores no passwords or keys.
Email acts as a private login identifier. This flow
requires no mail service and has no email verification or mail-based password reset.
The Worker binds GitHub sign-ins to their GitHub user IDs. They create separate accounts from
password registration. For provider configuration and callbacks, see the guestbook section in
`README.md`. Migration `0006_guestbook_accounts.sql` adds accounts, sessions and OAuth state.

Anonymous visitors can read and like with a browser cookie. Signed-in visitors use their account
for likes, authorship and post-rate limits. Legacy anonymous messages keep their handles and likes.
The Worker also applies network rate limits using weekly IP pseudonyms. Auth and guestbook routes
use separate rate-limiter bindings and require `STATS_ACTOR_SECRET`.

The admin console's 登录与注册 tab lists guestbook authentication events newest first. Migration
`0007_guestbook_auth_events.sql` records account creation and session creation with database triggers.
The auth routes also record rejected credential submissions and verified OAuth failures or cancellations.
The log starts when the migration is applied. It omits raw submitted credentials, addresses and OAuth
tokens. The admin API joins the existing account name and, for successful events, its stored email.

Logging in to `/admin` issues a seven-day HttpOnly cookie scoped to owner replies. The same browser
can open the public board and use 以博主身份回复 on any entry. The front end posts to
`POST /api/guestbook/owner-reply` with `body` and `parentId`. The Worker verifies the session before
writing. The existing `POST /api/admin/guestbook/reply` route remains available from 留言管理.
Both routes store a fixed owner identity with `is_owner = 1` and render replies as 博主.

```sh
npm run db:migrate:local   # applies worker/migrations, including 0002_guestbook.sql and 0005_guestbook_owner.sql
npm run dev:worker         # ./dist assets plus /api/stats/* and /api/guestbook/*
npm run test:guestbook     # board tests; the worker tests run under npm run test:stats
```

## Links

`/links/` and `/en/links/` render `src/components/pages/LinksPage.astro`, which mounts
`src/components/LinksSonar.astro`: every entry of `content/links.json` is a signal on one deep-sea
sonar. Placement is a pure function of the URL (`src/lib/links.ts`) — `signalDepth(url)` (60–900 m)
decides the radius, the URL hash the angle, and a deterministic relaxation pass keeps dots at least
0.155 sonar-radii apart — so a site keeps its spot on every build, and the dots ship in the SSR
markup, which is why the page works without JavaScript. The central node and range rings stay still.
The 18 s sweep and the pulse and ripple it triggers when it crosses a friend link are CSS-only:
`--ls-turn` delays each ripple by that dot's fraction of the revolution, and
the sweep itself is a rotating conic gradient with a 60° tail, so the browser composites one layer
instead of repainting a beam. Dots differ by a few percent in size and about one in eight is hollow;
that variation is drawn from the same URL hash and means nothing.

`content/links.json` is the authored static source: `{ url, name?, description?, icon? }`. `npm run
sync:links` (`scripts/sync-links.mjs`, wired into `prebuild`) fills the three optional fields from
the site's own head tags, never overwrites an authored field, keeps the previous values when a site
is unreachable, and never fails the build; the parser lives in `shared/link-metadata.ts`, so the
Worker reads a submitted site exactly the way the build reads an authored one.

`src/scripts/links-sonar.ts` merges the static list with `GET /api/links/signals`, an uncapped,
normalized-URL-deduplicated approved-only public catalogue. It refreshes on load, focus and visible
page return without polling; failed requests preserve the existing static sonar. Approval needs no
rebuild; rejection/deletion removes dynamic entries on refresh, not independent static entries.
`LinkSignal.astro` supplies reusable friend/host cards with delayed hover, keyboard focus, first-tap
preview and an explicit visit link; the host uses public brand copy and the localized About page.
The native modal dialog handles focus trapping, Escape and focus restoration. `POST /api/links`
stores a pending application and never immediately inserts it into the public wall. `GET /api/links`
shows only the newest 50 approved submissions. The routes reuse `LINKS_RATE_LIMITER` and weekly
actor identity for submissions, read site metadata (6 s timeout, HTML only, ≤256 KB, public http(s)
hosts only), and never expose actor identifiers. `links.enabled` disables dynamic data, composer
and wall, keeping authored static signals. Dynamic entries require JavaScript and the Worker API;
static entries remain accessible without JavaScript. No React or chart library is installed.
`npm run test:links` covers parsing/layout/client behaviour; Worker coverage runs in `test:stats`.

## Reading progress ball

Articles (every entry rendered by `src/components/MarkdownContent.astro`), `/projects/`, and `/about/`
mount `src/components/ScrollWaterBall.astro`: a fixed bottom-right ball that fills with ink as the page
is scrolled. `src/scripts/scroll-water-ball.ts` computes `scrollY / (scrollHeight - innerHeight)` and
writes it to the `--ball-progress` custom property, recomputing on resize and whenever the document
height changes. It is decorative apart from the button, which scrolls back to the top (instantly under
`prefers-reduced-motion`). `site.config.mjs` gates it with `readingProgress.enabled` and
`npm run test:ui` covers the ratio maths and the click.

## Documentation

- Product positioning: `PRODUCT.md`
- Design system: `DESIGN.md`
- User README: `README.md`
- Astro: https://docs.astro.build

Config entrypoint: `site.config.mjs` (optional overlay `../instance.config.mjs`).

## Locales

Two locales ship by default: `zh-CN` (default, served at `/`) and `en` (served at `/en/`).

- Locales and per-locale brand copy live in `site.config.mjs` under `locales` and `brand`.
- Content is grouped per locale: `content/<collection>/<locale>/…`. `generateDocId` in
  `src/content.config.ts` turns the locale folder into the URL prefix (`en/…`) that
  Starlight routes to `/<locale>/…`.
- `src/lib/locale.ts` resolves a locale from a request path; `src/lib/site-copy.ts` exposes
  `getSiteCopy(locale)` for chrome and brand copy; `src/lib/locale-routes.ts` lists what each
  locale publishes and resolves the header language switch target.
- Hub pages are locale-agnostic components in `src/components/pages/`, rendered by thin route
  files at `src/pages/…` (default locale) and `src/pages/en/…` (English). Machine-readable
  endpoints follow the same pattern, e.g. `src/pages/llms.txt.ts` and `src/pages/en/llms.txt.ts`.

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues (`gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `CONTEXT.md` + `docs/adr/`. See `docs/agents/domain.md`.
