# Hevy Helper

A minimal, local-first web dashboard for your [Hevy](https://hevy.com) account. It uses the
**Hevy OAuth login flow** (not a personal API key), shows your stats, workout history and body
measurements, and can analyse your progress with your own **Mistral AI** key.

Built from the official docs at [developers.hevy.com](https://developers.hevy.com/).

## Features

- **OAuth login** — authorization-code flow exactly as documented: `https://hevy.com/oauth/authorize?client_id=…&redirect_uri=…&state=…`
  (no `scope` parameter — scopes are chosen when you create the OAuth app; set them to the
  read-only ones: `read-workout`, `read-routine`, `read-exercise`, `read-body-measurement`, `read-profile`).
  Token exchange and refresh happen on the server at `POST https://hevy.com/api/token`.
- **Smart syncing** — reads `GET /v1/workouts/count` first; only does a full paged fetch
  (`GET /v1/workouts`, `pageSize=10`, 4 requests in parallel) when the count changed, otherwise
  applies incremental updates via `GET /v1/workouts/events?since=…`. Results are cached on disk,
  so reopening the app costs zero Hevy calls. The global limit is 1,000 requests / 5 min per IP,
  so ~400 workouts ≈ 40 calls on a cold sync and near-zero afterwards. HTTP 429 responses are
  retried with backoff.
- **Stats & history** — total volume, monthly trend chart, weekday distribution, current and longest
  streak, total time / avg duration / frequency / consistency / avg RPE, top exercises with best weight /
  estimated 1RM, searchable workout history with per-exercise session stats (volume, top set, est. 1RM,
  density, avg RPE), body-weight chart, and per-field trends for every logged body measurement.
- **AI Coach** — sends a compact JSON snapshot of your data plus your question to the Mistral
  Chat Completions API. Your Mistral key is kept in the browser's `localStorage` and sent only
  in the `Authorization` header of each chat request (never in the request body); the server
  never stores or logs it, though it does pass through server memory when forwarded to
  `api.mistral.ai`.

## Security notes

- Binds to `127.0.0.1` by default (override with `HOST`, e.g. the Docker image sets `HOST=0.0.0.0`). If you expose it to a network, put it behind a TLS-terminating reverse proxy — the app has no TLS of its own.
- Session cookie is `HttpOnly`, `SameSite=Lax`; Hevy tokens are stored AES-256-GCM encrypted at
  rest in `data/sessions.enc` (key derived from `SESSION_SECRET`).
- The OAuth `state` parameter is validated on callback; the client secret never leaves the server.

## Setup

1. Create an OAuth app at <https://developers.hevy.com/apps> and add
   `http://localhost:3000/oauth/callback` as a redirect URI.
2. Copy [`.env.example`](apps/web/.env.example) to `apps/web/.env` and fill in `HEVY_CLIENT_ID`, `HEVY_CLIENT_SECRET`,
   `HEVY_REDIRECT_URI`, and a random `SESSION_SECRET`
   (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` — required; the server refuses
   to start without it).
3. Run (from the repo root — the root `package.json` delegates to `apps/web`):

   ```bash
   npm start
   ```

   (No dependencies to install — Node.js ≥ 20 standard library only. You can also `cd apps/web && npm start`.)

4. Open <http://localhost:3000>, click **Connect with Hevy**, approve the read-only scopes,
   then press **Sync**.

## Progress analysis (research-backed)

The Progress section is computed locally from your cached data (no extra Hevy calls):

- **Body weight:** linear trend (kg/week, R²), total change, energy-balance equivalent of the
  change (≈ 7,700 kcal per kg of body-weight change — Wishnofsky 1958; note dynamic models,
  Hall et al. 2011, *Lancet*, show short-term change is largely water/glycogen), and a 4/8/12-week
  linear projection.
- **Exercises:** estimated 1RM per session as the mean of the Epley (1985), Brzycki (1993) and
  Lombardi (1989) formulas (valid ≤ 12 reps; LeSuer et al. 1997, *J. Strength Cond. Res.*), trend of
  est. 1RM over time, projections, and a double-progression recommendation (add ~2.5 kg when the top
  set reaches 12 reps).
- **Exercise library (Exercises tab):** browse every exercise with sessions, sets, reps, volume,
  frequency, avg RPE, best set / best weight / best est. 1RM, PR history, plateau detection (no
  meaningful est. 1RM progress over the last 6 sessions), per-session history chart (top-set reps for
  bodyweight work) and a full session log. Sort by volume, sessions, best weight, best est. 1RM,
  recency or improvement rate.
- **Training load:** RPE-weighted daily tonnage, weekly volume chart, acute:chronic workload ratio
  (ACWR, 7-day vs 28-day average — Gabbett 2016, *Br J Sports Med*; 0.8–1.3 is the low-risk range),
  and Foster monotony & strain (daily load mean/SD and weekly load × monotony — Foster 2001,
  *Unexplained Underperformance in Athletes*).

References: Wishnofsky (1958) *Am J Clin Nutr*; Hall et al. (2011) *Lancet* 378:826–837; Mifflin &
St Jeor (1990) *Am J Clin Nutr* 51:241–247 (BMR, if you extend it); Frankenfield et al. (2005)
*J Am Diet Assoc* 105:775–789; LeSuer et al. (1997) *J Strength Cond Res* 11(4); Mayhew et al. (2008).

## API used

| Purpose | Endpoint |
| --- | --- |
| Login redirect | `GET https://hevy.com/oauth/authorize` |
| Token exchange / refresh | `POST https://hevy.com/api/token` |
| Workouts (paged) | `GET https://api.hevyapp.com/v1/workouts?page=&pageSize=` |
| Workout count | `GET /v1/workouts/count` |
| Incremental events | `GET /v1/workouts/events?since=` |
| Single workout | `GET /v1/workouts/{id}` |
| Body measurements | `GET /v1/body_measurements` |
| Profile | `GET /v1/user/info` |

Rate limit reference: <https://developers.hevy.com/rate-limits> (1,000 req / 5 min per IP).
