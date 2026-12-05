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
- **AI Coach (tool calling)** — the model is *not* sent a dump of your data. It gets ten
  read-only tools over your cached Hevy data and calls only the ones a question needs, so what
  it sees is inspectable and bounded no matter how long you have been training. Every answer
  carries a sources footer (tool names, arguments, result sizes, estimated prompt tokens, sync
  date) and the **What the AI can see** panel shows the full contract. Your Mistral key is kept
  in the browser's `localStorage` and sent only in the `Authorization` header of each chat
  request (never in the request body); the server never stores or logs it, though it does pass
  through server memory when forwarded to `api.mistral.ai`. See
  [AI Coach architecture](#ai-coach-architecture).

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

## AI Coach architecture

The coach never receives your raw data. `lib/coach.js` defines a fixed contract — a short system
prompt plus ten function schemas — and `POST /api/analyze` runs a bounded tool-calling loop against
the Mistral Chat Completions API. The model picks tools, the server executes them over the local
cache, and only the requested slices ever leave the machine.

| | |
| --- | --- |
| Contract | ~1.7k tokens (system prompt + 10 tool schemas), independent of history size |
| Per turn | max 4 model rounds, 40 KB total tool results, 12 KB per single result |
| Temperature | 0.2 — this is a data-retrieval task, not a creative one |
| Output cap | `MISTRAL_MAX_TOKENS` (default 2048) |

Tools: `get_overview`, `get_recent_workouts`, `get_workout`, `list_exercises`,
`get_exercise_history`, `get_stalled_exercises`, `get_records`, `get_measurements`,
`get_training_load`, `search_workouts`. All are read-only and computed locally by
`lib/analytics.js`, `lib/progress.js` and `lib/exercises.js`.

Grounding rules live in the system prompt: every number must come from a tool result, missing data
must be reported as missing, and pre-computed aggregates must be used instead of re-deriving them
from rows. The stream reports each call as a `tool` event, so the UI can list sources per answer;
the final `meta` event carries round count, estimated prompt tokens and the cache sync timestamp.

`GET /api/analyze/preview` returns the exact contract (system prompt, tool schemas, budgets) plus
cache freshness and size, and backs the **What the AI can see** panel. That endpoint is the answer
to “what is actually sent?” — it is the same object the loop uses, with no extra hiding.

`POST /api/analyze/verify` checks a key against `GET /v1/models` without spending tokens and backs
the **Test** button in the API key panel. Failures from Mistral are surfaced with the upstream
message and a hint instead of a bare status code: `401` means the key itself was rejected, `422`
means the selected model refused the tool-calling parameters.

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
