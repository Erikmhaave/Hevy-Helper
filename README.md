# Hevy Helper

A local-first dashboard for your [Hevy](https://hevy.com) account. It uses the **Hevy OAuth login flow**
(not a personal API key), reads your workouts, routines, exercise library and body measurements, and turns
them into training intelligence: muscle-group balance against volume landmarks, a concrete "what should I
train today" plan, period-over-period deltas, per-exercise progression decisions, body composition, data
quality scoring and an AI coach that reads your data through 18 bounded read-only tools.

Built from the official docs at [developers.hevy.com](https://developers.hevy.com/).

## What it does

**Data**
- **OAuth login** — authorization-code flow exactly as documented: `https://hevy.com/oauth/authorize?client_id=…&redirect_uri=…&state=…`
  (no `scope` parameter — scopes are chosen when you create the OAuth app). Token exchange and refresh happen
  on the server at `POST https://hevy.com/api/token`.
- **Smart syncing** — reads `GET /v1/workouts/count` first; full paged fetch only when the count changed,
  otherwise incremental `GET /v1/workouts/events?since=…`. Also syncs your **exercise templates**
  (muscle groups/equipment, refreshed monthly), **routines** (refreshed every 12 h) and **profile**.
  Results are cached on disk, so reopening the app costs zero Hevy calls. `GET /api/bootstrap?auto=1`
  auto-syncs when the cache is older than `AUTO_SYNC_STALE_HOURS` (default 6). Partial failures preserve the
  last complete-sync watermark, identify the affected resources, and produce a visible partial-sync warning
  instead of making the cache look fully current.
- **Optional webhook** — set `HEVY_WEBHOOK=1` and register `POST /hevy-webhook` on your Hevy OAuth app to
  have new workouts appear immediately (`workout.created`, verified with HMAC-SHA256 over the raw body).
  Delivery records survive restarts, retries use bounded backoff, and concurrent duplicates for the same
  workout share one durable registration write. Requires a public HTTPS URL, so it only applies to deployments
  you host publicly.
- **Export** — one row per set as CSV, the whole cache as JSON, and a self-contained printable HTML report.

**Analysis**
- **Home** — lifetime stats, effective sets, week streaks, month-over-month deltas, weekly consistency,
  data-quality grade, goals and recent PRs. A kg/lb toggle converts every weight (and defaults to your
  Hevy profile preference).
- **Today** — the detected split and whether today is usually a push/pull/legs/upper day, the muscles to
  prioritise with their recovery and volume deficit, concrete exercises from your own log with the next
  target weight × reps, and the reasoning behind it.
- **Balance** — weekly effective sets per muscle group vs MEV/MAV/MRV landmarks, status per muscle,
  push:pull / upper:lower / quad:hamstring ratios with imbalance flags, relative strength tiers, left/right
  girth symmetry and recovery gaps.
- **Exercises** — every exercise with muscle groups, effective sets, best weight/1RM, frequency, trend,
  plateau detection (e1RM *and* session-volume), a progression state machine (add weight / add rep / deload),
  per-session history, PR history, an RPE-based 1RM band and a warm-up ramp.
- **Measurements** — body composition (lean mass, body-fat change, FFMI, distance to target) plus a trend
  chart and stats for **every** numeric field Hevy stores (weight, body fat, every girth), with rolling
  28-day weight slope alongside the all-time fit.
- **Progress** — RPE-weighted load with ACWR, monotony and strain, a rule-based deload advisor with its
  reasons, detraining/return-from-break ramp advice, per-exercise 1RM projections and period comparison.
- **Records** — all-time best weight, reps, estimated 1RM and session volume per exercise, plus a PR timeline.
- **AI Coach** — the model is *not* sent a dump of your data. It gets 18 read-only tools and calls only the
  ones a question needs, so what it sees is inspectable and bounded no matter how long you have been
  training. Every answer carries a sources footer (tool names, arguments, result sizes, estimated prompt
  tokens, sync date) and the **What the AI can see** panel shows the full contract. Conversations are
  persisted server-side (`data/chats.enc`) so a reload keeps them.

## Setup

1. Create an OAuth app at <https://developers.hevy.com/apps> and add `http://localhost:3000/oauth/callback`
   as a redirect URI. Grant the read-only scopes: `read-workout`, `read-routine`, `read-exercise`,
   `read-body-measurement`, `read-profile`.
   Muscle-group analysis uses `read-exercise`, and plan-versus-actual uses `read-routine` — both are part of
   that read-only set. Add `modify-body-measurement` / `modify-routine` only if you want to write back
   (see `HEVY_WRITE`).
2. Copy [`.env.example`](apps/web/.env.example) to `apps/web/.env` and fill in `HEVY_CLIENT_ID`,
   `HEVY_CLIENT_SECRET`, `HEVY_REDIRECT_URI`, and a random `SESSION_SECRET`
   (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` — required; the server
   refuses to start without it).
3. Run (from the repo root — the root `package.json` delegates to `apps/web`):

   ```bash
   npm start
   ```

   The app has **zero runtime dependencies** and needs no build or install step: Node.js ≥ 20's standard
   library is sufficient. Development-only dependencies provide JSDoc typechecking and the real-browser
   smoke test; install them with `npm ci --prefix apps/web` when running those checks. They are not required
   by `npm start` and are not shipped as application runtime packages.

4. Open <http://localhost:3000>, click **Connect with Hevy**, approve the read-only scopes, then press
   **Sync** (or just wait — the first load auto-syncs).

## How the numbers are computed

Everything is computed locally from the cached data; no extra Hevy calls, no third-party analytics.

- **Normalized set model** (`lib/sets.js`). Only working sets (`normal`, `dropset`, `failure`) count;
  warmups are tracked separately and never enter tonnage. Bodyweight exercises take their load from your
  nearest body-weight measurement (within 90 days) plus any added weight; assisted exercises subtract the
  assistance; timed and distance sets contribute minutes/metres instead of tonnage. This is why pull-ups,
  dips and runs are no longer invisible.
- **Effective sets** (stimulus credit). A working set is weighted by proximity to failure (RPE 10 → 1.0,
  RPE 8 → 0.7, RPE 7 → 0.5, missing RPE → 0.8). Primary muscles get full credit, secondary muscles half.
  This is the unit used for volume landmarks and the balance report.
- **Volume landmarks.** Weekly effective sets are compared with MEV/MAV/MRV defaults per muscle
  (`lib/taxonomy.js`). They are configurable defaults from common volume-landmark frameworks, not
  individual prescriptions, and the UI says so.
- **Muscle groups.** Once templates are synced, primary/secondary muscles come from Hevy. Before that —
  or for custom exercises Hevy has no template for — a keyword classifier infers the primary muscle from the
  exercise name, and the data-quality panel tells you which mode you are in.
- **Estimated 1RM.** Mean of Epley (1985), Brzycki (1993) and Lombardi (1989), valid up to 12 reps
  (LeSuer et al. 1997). Sets with an RPE are extended to their effective reps (RIR = 10 − RPE, capped), so a
  hard set of 8 at RPE 9 counts as a harder effort than 8 at RPE 7; the spread between the three formulas is
  reported as an uncertainty band.
- **Progression state machine.** Target reps stay in an 8–12 band: reaching 12 reps at the top set adds
  ~2.5 kg and drops back to 8; three sessions stuck at the same weight with sub-12 reps triggers a 10%
  deload. The reasoning is shown per exercise and exposed to the AI coach.
- **Training load.** RPE-weighted daily tonnage; ACWR is 7-day load over the 28-day average
  (Gabbett 2016; 0.8–1.3 is the low-risk band); monotony and strain follow Foster (2001).
- **Deload advisor.** Raises a deload only when at least two signals agree (ACWR > 1.3, monotony > 2,
  a week > 25% above the 4-week baseline, three or more stalled lifts) and states which ones fired.
- **Detraining.** Gaps of 14+ days are reported with a three-week ramp (60/75/90% of previous volume) instead
  of comparing pre- and post-break 1RM as if nothing happened.
- **Period comparison.** Any window (7–180 days) is compared with the immediately preceding window of the
  same length: sessions, volume, effective sets, minutes, RPE, per-muscle set shift and per-lift 1RM shift.
- **Body composition.** Body weight trend (kg/week, R², energy-balance equivalent using ~7,700 kcal/kg —
  Wishnofsky 1958; short-term change is largely water/glycogen, Hall et al. 2011), a rolling 28-day slope,
  4/8/12-week projections, lean mass from body-fat %, and FFMI when you provide a height.
- **Split detection.** Sessions are classified push / pull / legs / upper / full from their muscle profile;
  the recent sequence decides the split and how confidently it is followed. Today's recommendation follows
  the weekday you historically train that way.
- **Relative strength.** Estimated 1RM ÷ body weight for squat, bench, deadlift, press, row and weighted
  pull-up, mapped to heuristic tiers. The app does not know your age, sex or training age, and the UI says
  the tiers are reference bands only.
- **Data quality.** A weighted score over RPE coverage, sync freshness, body-weight tracking, session
  durations, template coverage, duplicate sessions, pound-entered weights and exercise-name fragmentation —
  each with a concrete fix.

References: Wishnofsky (1958) *Am J Clin Nutr*; Hall et al. (2011) *Lancet* 378:826–837; Epley (1985);
Brzycki (1993); Lombardi (1989); LeSuer et al. (1997) *J Strength Cond Res* 11(4); Gabbett (2016)
*Br J Sports Med*; Foster (2001) *Unexplained Underperformance in Athletes*.

## AI Coach architecture

`lib/coach.js` defines a fixed contract — a system prompt plus 18 function schemas — and
`POST /api/analyze` runs a bounded tool-calling loop against the Mistral Chat Completions API. The model
picks tools, the server executes them over the local cache, and only the requested slices leave the machine.

| | |
| --- | --- |
| Contract | ~3k tokens (system prompt + 18 tool schemas), independent of history size |
| Per turn | max 4 model rounds, 40 KB total tool results, 12 KB per single result |
| Temperature | 0.2 — this is a data-retrieval task, not a creative one |
| Output cap | `MISTRAL_MAX_TOKENS` (default 2048) |
| Request budget | `AI_REQUESTS_PER_HOUR` (default 40) per Hevy account |
| Estimated cost budget | `AI_COST_LIMIT_USD` (default 5), using the configurable per-token estimates |
| History | `CHAT_HISTORY_LIMIT` (default 80) persisted messages per account |

Tools: `get_overview`, `get_recent_workouts`, `get_workout`, `list_exercises`, `get_exercise_history`,
`get_stalled_exercises`, `get_records`, `get_measurements`, `get_training_load`, `search_workouts`,
`get_muscle_balance`, `get_training_gaps`, `get_train_today`, `compare_periods`, `get_progression_plan`,
`get_goals`, `get_data_quality`, `get_routine_adherence`. All are read-only and computed locally by
`lib/analytics.js`, `lib/progress.js`, `lib/exercises.js`, `lib/balance.js`, `lib/period.js`,
`lib/insights.js` and `lib/routines.js`.

Grounding rules live in the system prompt: every number must come from a tool result, missing data must be
reported as missing, pre-computed aggregates must be used instead of re-deriving them, deload claims must
come from `get_training_load`, and data-quality warnings must be surfaced when they matter. The stream
reports each call as a `tool` event, so the UI can list sources per answer; the final `meta` event carries
round count, estimated prompt tokens, tool-result bytes and the cache sync timestamp.

`GET /api/analyze/preview` returns the exact contract (system prompt, tool schemas, budgets, privacy posture)
plus cache freshness and size, and backs the **What the AI can see** panel.

`POST /api/analyze/verify` checks a key against `GET /v1/models` without spending tokens. The model dropdown
uses those validated, dynamically retrieved ids rather than a hard-coded model list. One generation can run at
a time per account; **Stop** aborts the browser request and propagates cancellation upstream, and the conversation
records a cancelled answer instead of a misleading failure. **New chat** cancels the previous generation before
clearing history. Cost totals are estimates for budget enforcement, not a Mistral billing statement.

**Key handling.** The key lives in your browser's `localStorage` by default and is sent only in the
`Authorization` header of each chat request. Tick *Keep the key in this server session* and it is stored
encrypted inside the session record instead (still never logged), which removes it from any XSS blast radius.

## Architecture, caching and derived data

- `server.js` composes configuration, routes and domain services without a web framework. Focused modules own
  HTTP bodies/responses (`lib/http-transport.js`), static files and ETags (`lib/static-transport.js`), durable
  webhook registration (`lib/webhook-registration.js`), runtime schemas (`lib/schemas.js`), and unknown-error
  normalization (`lib/errors.js`).
- `data/sessions.enc`, `data/cache.json`, `data/goals.enc`, `data/chats.enc` and `data/webhooks.enc` are
  AES-256-GCM encrypted with a key derived from `SESSION_SECRET`; sessions and data are per Hevy user.
- Store mutations use isolated drafts and atomic temporary-file renames. Memory exposes a new snapshot only
  after its file write succeeds; async writes are serialized and coalesced without dropping accepted keys.
  Runtime validators reject malformed records at load and write boundaries instead of silently discarding them.
- Everything expensive (overview, exercise index, balance, progress, quality, routine adherence, comparisons)
  is memoized per cache version in `lib/derived.js`, so switching tabs or chatting does not recompute the
  history, and a sync invalidates it automatically. Workout filtering precedes pagination statistics, muscle
  attribution is reused, chart points are downsampled, exports stream, and superseded browser requests abort.
- Goals are stored per user (`data/goals.enc`) and feed projections, the deload cadence and the AI coach.

## Optional write-back

The app is read-only by default. With `HEVY_WRITE=1` **and** the matching scopes on your OAuth app:

- `POST /api/measurements` logs a body measurement (e.g. body weight) straight to Hevy.
- `POST /api/routines` pushes a routine (validated against your synced template ids) to Hevy.

Both endpoints return `403` with an explanation when writes are disabled, and scope failures are surfaced as
`403` with the missing scope named.

## Local API

| Purpose | Endpoint |
| --- | --- |
| Bootstrap (auto-sync + overview + compare + goals) | `GET /api/bootstrap?auto=1` |
| Overview / workout history / single workout | `GET /api/overview`, `GET /api/workouts`, `GET /api/workouts/detail?id=` |
| Exercise index / detail / records | `GET /api/exercises`, `GET /api/exercises/detail?key=`, `GET /api/records?days=` |
| Balance / today / comparisons | `GET /api/balance?days=`, `GET /api/today`, `GET /api/compare?days=` |
| Progress / quality / routines | `GET /api/progress`, `GET /api/quality`, `GET /api/routines` |
| Goals | `GET /api/goals`, `PUT /api/goals` |
| Exports | `GET /api/export.csv`, `GET /api/export.json`, `GET /api/report.html` |
| Chat history | `GET /api/chat`, `DELETE /api/chat` |
| Server-side key | `POST /api/key`, `DELETE /api/key` |
| AI | `POST /api/analyze`, `POST /api/analyze/verify`, `GET /api/analyze/preview` |
| Sync / health / webhook | `POST /api/sync`, `GET /healthz`, `POST /hevy-webhook` |

Hevy endpoints used: `GET /v1/workouts`, `/v1/workouts/count`, `/v1/workouts/events`, `/v1/workouts/{id}`,
`/v1/exercise_templates`, `/v1/routines`, `/v1/body_measurements`, `/v1/user/info` (plus the write endpoints
above when enabled). Rate limit reference: <https://developers.hevy.com/rate-limits> (1,000 req / 5 min per IP).

## Testing

```bash
npm run lint          # built-in safety/architecture policy checks; no lint dependency
npm test              # node:test unit, integration, API, frontend and DOM-stub suites
npm run check         # syntax-check every module, then type-check backend JavaScript
npm run coverage      # the same tests with Node's built-in coverage report
npm run browser:install  # once, with system-package access: install Chromium for Playwright
npm run test:browser  # real headless Chromium against a seeded loopback server
```

- `test/*.test.js` covers the pure modules with fixture workouts: set normalization, taxonomy inference,
  overview/streaks, period comparison, muscle balance and split detection, train-today, progression state
  machine, deload/detraining, data quality, goals, routine adherence and exports.
- `test/architecture.test.js` injects write failures and delayed writes to verify schema rejection, snapshot
  isolation, rollback, coalescing and concurrent webhook registration. `test/transport.test.js` exercises
  compression, body limits, ETags and static-file containment over real loopback HTTP.
- `test/coach.test.js` pins the tool contract and routes a golden set of questions to their expected tools.
  `test/frontend.test.js` checks that every DOM id and named import the frontend uses actually exists.
- `test/e2e.test.js` boots the real server against a seeded cache and renders every page through a **DOM stub**.
  `scripts/browser-smoke.js` is separate and stronger: it drives actual Chromium, checks home/today/balance
  rendering, SVG charts, navigation state and the kg/lb interaction, and fails on browser console/page errors.
- `npm run check` runs `node --check` on every module and then `tsc -p tsconfig.json`. The compiler uses
  `checkJs` with `strict: true` **but `noImplicitAny: false`** for legacy JavaScript boundaries; the other
  strict-family checks, including strict null checks, remain active. This is not full implicit-any strictness.
  There is no emit or build step. `types.d.ts` holds the Hevy data model, normalized set/totals shapes and
  `TrainingContext`, while module boundaries use JSDoc annotations.
- `.github/workflows/ci.yml` runs lint, tests and typechecks on Node 20 and 22. Node 22 additionally runs the
  coverage report and installs Chromium for the real-browser smoke test.

## Security notes

- Binds to `127.0.0.1` by default (override with `HOST`, e.g. the Docker image sets `HOST=0.0.0.0`). If you
  expose it to a network, put it behind a TLS-terminating reverse proxy — the app has no TLS of its own.
- Session cookie is `HttpOnly`, `SameSite=Lax`; Hevy tokens, cached training data, goals, chats and webhook
  records are AES-256-GCM encrypted at rest (key derived from `SESSION_SECRET`, which must contain at least
  32 random characters); the Hevy client secret never leaves the server. Corrupt stores, wrong keys and
  schema-invalid records fail closed instead of being silently replaced or downgraded to plaintext.
- The OAuth `state` parameter is validated on callback and the session ID rotates after login. The
  webhook verifies `Hevy-Signature` with a constant-time comparison before parsing the body.
- State-changing API requests require the `X-Hevy-Helper-Request: 1` header and same-origin protection;
  logout is POST-only. API clients must send this header on POST, PUT, PATCH and DELETE requests.
- The CSP allows only same-origin scripts and styles, restricts images to same-origin/data/Hevy's
  CloudFront host, and blocks frames, objects and form submissions. Rendered user text and Markdown are escaped.
- The Docker image runs as the unprivileged `node` user and includes a loopback health check.

## Honest limitations

- No per-set timestamps exist in the API, so rest-time analysis is not possible.
- Muscle groups fall back to name inference when templates are missing or for custom exercises; the
  data-quality panel reports the split.
- MEV/MAV/MRV and relative-strength tiers are configurable **defaults**, not personalised prescriptions.
- Day bucketing uses the calendar date in the workout's timestamp; there is no timezone setting.
- Hevy's `pageSize` cap is 10, so the first sync of a long history costs ~1 request per 10 workouts.
- The real-browser smoke test currently covers Chromium, not a cross-browser/device matrix. AI cost caps use
  local token-price estimates and can differ from provider invoices.
