# Deploy Live Ask (optional)

Live Ask is a **sibling** Cloudflare Worker. The static Refined-X site works without it; `/ask` falls back to curated static Answers search.

Full package notes: [`examples/public-ask-worker/README.md`](../examples/public-ask-worker/README.md).

This guide is a checklist plus troubleshooting. It is **not** one-click: you must create Cloudflare resources and set secrets.

## Prerequisites

| Resource | Purpose |
| -------- | ------- |
| Cloudflare account with Workers | Host the Ask/MCP endpoints |
| [AI Search](https://developers.cloudflare.com/ai-search/) instance | Retrieval over your public corpus |
| AI Gateway + DeepSeek (or configured upstream) | Optional generated summaries |
| D1 database | Quotas and abuse controls |
| Turnstile widget | Browser summarize / generation modes |
| Static site already deployed | `SITE_URL` / `ALLOWED_ORIGIN` must match |

Cost: AI Search and Gateway usage are billable. Start with low `DAILY_*_LIMIT` values in `wrangler.jsonc`.

## Step-by-step

### 1. Prepare the worker package

```sh
cd examples/public-ask-worker
npm install
cp wrangler.jsonc wrangler.jsonc.local   # optional; or edit in place carefully
```

Replace every `YOUR_*` placeholder in `wrangler.jsonc` (account-related IDs, D1 `database_id`, AI Search instance name, rate-limit binding IDs, `SITE_URL`, `ALLOWED_ORIGIN`, `PUBLIC_MCP_ORIGIN`, routes/custom domains).

`PUBLIC_MCP_ORIGIN` must be the **Worker’s absolute origin** (scheme + host, no path/query/fragment) used for `/mcp` Host allowlist. Do **not** set it to the static site `SITE_URL`. Missing or illegal values make `/mcp` fail closed (HTTP 503) without running tools; other routes are unaffected.

Do **not** commit real account IDs or secrets.

### 2. Create and migrate D1

Create the D1 database in the Cloudflare dashboard (or via Wrangler), put its `database_id` into `wrangler.jsonc`, then:

```sh
npx wrangler d1 migrations apply <your-d1-database-name> --remote
```

Skipping migrations is a common cause of runtime quota failures.

### 3. Configure AI Search and Gateway

- Point AI Search at the corpus you want Ask to retrieve (usually your published Markdown / site content).
- Configure AI Gateway IDs in `wrangler.jsonc` vars.
- Optionally verify indexing with `npm run check:search` when you have a `CLOUDFLARE_API_TOKEN` (not run in CI).

### 4. Set Worker secrets

Full production-style deploy:

```sh
npx wrangler secret put DEEPSEEK_API_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put ACTOR_HMAC_KEY
npx wrangler secret put LEARNING_EXPORT_TOKEN
# Optional, if your Gateway requires it:
# npx wrangler secret put CF_AIG_TOKEN
```

Isolated **demo** config (`wrangler.demo.example.jsonc` → ignored `wrangler.demo.jsonc`) omits the learning queue and `LEARNING_EXPORT_TOKEN`. See the package README.

### 5. Deploy the Worker

```sh
npm run deploy
# demo:
# npx wrangler d1 migrations apply refined-x-demo-ask --remote -c wrangler.demo.jsonc
# npx wrangler deploy -c wrangler.demo.jsonc
```

`predeploy` syncs persona metadata from the site content.

### 6. Connect the static site

In `instance.config.mjs` or `site.config.mjs`:

```js
export default {
  ask: {
    askUrl: "https://ask.example.com/ask",
    mcpUrl: "https://ask.example.com/mcp",
    healthUrl: "https://ask.example.com/health",
    // Default undeclared — do not claim modern dual-era until the Worker + static docs combo is accepted.
    // protocolProfile: "dual-era",
  },
};
```

`ask.protocolProfile` controls public discovery/OpenAPI claims only (not Worker auth). Leave it at the default `undeclared` until dual-era MCP acceptance is recorded for that deployment.
At **Astro build** time, set the public Turnstile site key:

```sh
PUBLIC_TURNSTILE_SITE_KEY=... npm run build
```

(or a host env var / GitHub Actions variable). The matching **secret** stays only on the Worker.

Redeploy the static site after changing `ask.*` or the Turnstile site key.

### 7. Smoke-check

```sh
curl -sS https://ask.example.com/health
```

From the worker package (with credentials / staging URLs configured):

```sh
npm test
npm run typecheck
npm run test:mcp-protocol
# optional remote:
# npm run test:staging
```

`test:mcp-protocol` boots a synthetic workerd Worker over local HTTP and exercises dual-era MCP discover/list/call, version rejects, cancel, and security traverse cases (anonymous list, bad Key, unauthorized summarize, pre-auth rate limit).

Product-client acceptance (Claude Code modern + Codex CLI legacy on the same synthetic mock) is recorded in [`docs/mcp-client-support-matrix.md`](mcp-client-support-matrix.md). Extended clients (Cursor, Responses API, Claude platform exceptions, Gemini, …) remain `not_run` and must not be marketed as verified. Controlled staging / real-model smoke is a separate authorized step.

## Troubleshooting

| Symptom | Likely cause | What to do |
| ------- | ------------ | ---------- |
| Browser Ask blocked by CORS | `ALLOWED_ORIGIN` / `SITE_URL` ≠ static site origin | Align scheme + host + port; redeploy Worker |
| `/health` unhealthy or 5xx | Missing bindings, bad AI Search name, D1 not migrated | Check Wrangler logs; re-apply migrations; confirm instance names |
| Empty or irrelevant answers | AI Search index empty or out of date | Re-sync / re-index; run `check:search` with an API token |
| Empty answers for Chinese questions while English works | Neither the original question nor its search rewrites found enough relevant material | Confirm the index is healthy with `/health?check=search` and compare equivalent questions against the indexed content |
| `502` / `MODEL_FAILED` from `/ask` while retrieval works | The AI Gateway rejects the request: with **Authenticated Gateway** on, calls without `cf-aig-authorization` return `Unauthorized` (code 2009) | Turn Authenticated Gateway off for that gateway, or set the optional `CF_AIG_TOKEN` secret; this instance calls `api.deepseek.com` directly instead |
| Turnstile failures in the UI | Site key ≠ secret, or hostname not allowed on the widget | Recreate/match keys; add your Pages domain to Turnstile hostnames |
| Static `/ask` never calls the Worker | `ask.askUrl` unset or build used old config | Set `ask.*` and rebuild the site |
| Quota / rate-limit errors | `DAILY_*_LIMIT` or rate-limit bindings exhausted | Raise limits carefully or wait for reset; confirm limiter namespace IDs |
| Demo vs full confusion | Demo omits learning queue / `LEARNING_EXPORT_TOKEN` and sets `PERSIST_INTERACTIONS=false` | Use the matching wrangler file and secret list |
| `typecheck` / deploy persona stale | Persona not synced | `npm run sync:persona` (also runs on `predeploy`) |
| Machine MCP clients unauthorized | Expecting browser Turnstile path | Anonymous MCP gets retrieval; generated browser answers need Turnstile + budget |

### Grounding misses vs. real failures

`summarize` gives DeepSeek the original question, retrieved passages, and the site's bilingual document and project catalogues. A short retrieval plan can add up to three searches focused on the precise concept before the answer is drafted. The answer records deliverables separately, including counts, exclusions, and source-language requirements. The Worker checks recommendation types and source IDs, keeps completed parts during a retry, and explains which parts lack public evidence. A retry can batch up to four rewritten searches. Each model call uses the existing generation budget. List-only requests use the direct AI Search path.

| Signal | Grounding miss | Real failure |
| ------ | -------------- | ------------ |
| `GET /health?check=search` | `ok: true`, index and jobs healthy | `503` or `ok: false` with an `ai_search` error |
| `/ask` response | `200` with the localized no-reference text as the `SearchSummary` | `4xx`/`5xx` with `error.code` (`UPSTREAM_ERROR`, `UPSTREAM_TIMEOUT`, `INTERNAL_ERROR`, …) |
| Worker log event | `public_ask_no_grounding` with `"grounding":"none"` | `public_ask_failed` with `failureCode`, `stage`, and `reason` |

`public_ask_ok` has `grounding` values `strict` for strong matches, `low` for matches at the fallback floor, and `catalog` when the response cites public directory entries. `public_ask_no_grounding` has `grounding` set to `none`.

Thresholds and how to tune them:

- `MIN_GROUNDING_SCORE` — Worker var, defaulting to the `0.48` constant in [`src/retrieval.ts`](../examples/public-ask-worker/src/retrieval.ts). The same value caps the AI Search `match_threshold`, so the index never filters harder than the Worker does. Lower it (for example `0.40`) to admit weaker matches deployment-wide.
- Fallback floor — retrieval asks for chunks at or above the lower of `0.30` and `MIN_GROUNDING_SCORE`. Rewritten searches merge their results with the first search, with higher-scoring results first. The model reviews the candidate evidence against the original question. If the evidence is insufficient, the response can ask for clarification or point to public site sections.

For persistent gaps across languages, review the AI Search instance's embedding model and re-index with a multilingual model if needed.

Secrets: `ACTOR_HMAC_KEY` must exist (`npx wrangler secret put ACTOR_HMAC_KEY`). The Worker now fails closed without it — `/ask` answers `500 INTERNAL_ERROR` and logs `"event":"actor_key_missing"`, `/mcp` fails in pre-auth with `MissingActorKeyError` — instead of silently hashing every visitor into a single actor id.

## Boundaries

Live Ask does **not** provide long-term memory, arbitrary actions, elicitation, or impersonation of the site owner. Protocol reference: [NLWeb v0.55](https://nlweb.ai/docs/specification).
