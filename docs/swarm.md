# The GPU swarm

Small tool-using agents run on the TELUS GPU (Qwen, OpenAI-compatible at `QWEN_BASE_URL`, resident model only). The code parsers still build the structure (Devpost, Luma, GitHub). The agents add what a reader can find on top of it: ties between people, jobs and schools, event roles and sponsors, project notes. Each finding is stored with its source page and a verbatim quote.

## Live run (one per picked session)

- The worker sees a newly picked session and claims a `swarm_run:<session>` jobs row. It then runs `SWARM_WIDTH` lanes (128) for `SWARM_SECONDS` (120). This happens outside the 32-slot job loop.
- The run never delays ready:
  - Agent rows sit at depth 3.
  - `ready` and `settled` ignore `agent_*` rows and their events.
- At the deadline, calls already in flight finish and no new call starts.
- `SWARM_OFF=1` turns the swarm off.

## Frontier

- Each run keeps a priority list of tasks `{role, target, hop, ties}`. The order is:
  1. Closer hop first.
  2. Targets no agent has read yet.
  3. People with the most ties to the user.
- The list is seeded with the user's own stored pages and the person agents (`profile`, `company`).
- Finished tasks add follow-ups: people and pages they found, one hop further out.
- When the list empties, the run widens one hop (maximum 3): teammates, then co-attendees by shared events, then their events.
- Dedupe has two levels:
  - Within a run, each `role|target` key runs once.
  - Across runs, a key whose `agent_<role>:<target>` jobs row is done is skipped. Every run therefore reads new material.
- One run fetches a URL once (URL claims). Other agents read the result.

## Agents and tools

- Each agent has a goal, at most 6 tool calls and the run's time budget:
  - `profile`: "what is public about X's work and who they built with"
  - `company`: "where X works or studied"
  - `event`: "who organises, judges, speaks at or sponsors Y"
  - `relationship`: "the ties a page states"
  - `reader`: one JSON call per Devpost project page
- Tools:
  - `search_web`: Exa, with Firecrawl search as fallback.
  - `fetch_page`: direct fetch first, then the page cache. A Firecrawl scrape is used only when the page is blocked and the budget allows. Every fetch passes the public-URL check. Social networks and login walls are refused. Pacing is one request per second per host.
  - `read_stored`: a person's handles and stored pages, or an event page.
  - `list_links`: the outbound links of a page the agent has read.
  - `save_finding`: records one finding (checks below).
- Spend caps per live run, enforced in code before each call: 40 searches and 60 scrapes. The collector has its own caps for a whole night.
- Searching is the last resort:
  - Every query goes through `search_cache` first (any agent, any pass, 30 days). Concurrent agents asking the same query share one paid call.
  - A paid search is allowed only when the goal lists nothing to read: no stored pages and no links on the person's own pages. Page and event tasks never search. One paid search per task.
  - Person goals list the links on the person's own pages (personal site, portfolio, repos), which `fetch_page` reads directly for free.
- The collector paces Firecrawl credits (a search costs 2, a scrape 1) so the night's budget lasts until 09:00 Toronto, at most 30 credits a minute. The pacer counts what every process on the key spends.
- Swarm work never calls OpenRouter.

## Evidence rules (in code, before anything is written)

1. The quote must be found verbatim on a page this agent read (`quoteInPage`). Markup is evened out first: markdown links and images become their text, and HTML tags, escapes, entities, emphasis, heading marks and curly quotes are normalised. A skill tag may be a single word on the page; everything else needs at least 12 characters.
2. A tie, role or event role must name its people in the quote. The exception is the person's own profile pages.
3. People resolve in only two ways:
   - by their Devpost or GitHub link on that page, or
   - by exactly one person already tied to that page.

   A name alone never resolves a person, and nothing is merged on a name.
4. A second Qwen call, the verifier, sees the claim, the quote and one context line when there is one: "from X's own profile page" or "from the page of event Y". There, a first-person or unnamed line ("I'm a CS student at …", "Hosted by …") refers to that person or event. Everything else in the claim must still be stated by the quote. Only supported findings are written:
   - ties become teammate edges: `Co-founders (read by an agent): "…"`
   - roles become `company_people` rows, and new companies are created with their source page
   - event roles become `hosted` / `role_at` edges
   - sponsors become `company_sponsors` rows

   Rejected findings are kept on the agent's row with `verified: false`.
5. Every finding stores `extractor: qwen-telus`, the model, the quote (up to 400 characters) and the source URL.

Ties from the team list on a Devpost project page are skipped and not counted as rejections, because the parser already reads that team.

## Storage (no schema change)

- Each agent call is a `jobs` row: kind `agent_<role>`, status running then done or dead.
  - `payload` holds the lane (slot), goal and the last 8 tool calls: tool, argument, ms, bytes, ok.
  - `result.data` holds the model, `ranOn: TELUS GPU`, prompt and completion tokens from the response usage, the URL and title, `recalled`, what it found, and its findings.
- In a session, the agent row is linked through `session_jobs` (depth 3). Each tool call writes a start and an end line to `agent_events`, and each agent writes a final line.
  - The message column holds a readable line, then U+241E, then JSON.
  - `agentEventsAfter` splits it into `message` and `data`.
  - `data` holds: `phase` (start, end or final), `callId`, `slot`, `role`, `tool`, `query`, `url`, `domain`, `ms`, `ok`, `cached`, `tokens {in, out}` (on the first tool call a model turn asked for), `fromSlot` (the slot whose finding queued this task), `runId`, `finding {claim, quote, source, verified, newPerson}`, `final`, `recalled` and `gpu`.
  - `gpu` is always null: Model Hub load-balances the replicas and does not say which one served a call.
- Writes are buffered and flushed every 300 ms in multi-row inserts. No database connection is held during a model or tool call.
- Pages that agents fetch are stored as a markdown excerpt (at most 20k characters), with no HTML.

## Limiter and fallback

- One `GpuLimiter` per process owns TELUS concurrency:
  - cap `GPU_CAP=128`: Model Hub has 64 slots per GPU and is shared
  - start `GPU_START=64`
- The `live` and `answer` lanes come first. `batch` takes a slot only while no live run is going.
- Fair share between live runs:
  - one user gets the full width
  - several users split it evenly, with a floor of 8 each
- Fallback ladder:
  - The limiter halves on trouble: 409/429/5xx, timeouts, or a p95 above 20 s. A burst of trouble counts once per 3 s. The width drops 128 → 64 → 32 → 16 → 8.
  - It recovers by 8 slots per 10 s clean.
  - A `model_in_use` answer clamps it to 16.
  - If the endpoint is unreachable, the run ends quietly and the session keeps working from the parsers.
- No call is retried.
- The worker logs slots in use every 10 s.

## Chat: `ask_swarm`

- The chat model has an `ask_swarm` tool. It calls it when the graph tools leave a factual question unanswered. Demo questions are answered by code before the model and never reach it.
- `askSwarm(question, session)` writes a `swarm_ask` job.
- Each answer agent writes start, end and final events with role `answer`.
- The worker answers it with up to 64 `answer` agents over full-text-ranked stored pages: the session's world first, then everything.
- The time box is about 4 s. Only answers whose quote is on the page come back, with their source.

## API (additive)

- `GET /api/sessions/:id/swarm`:
  - Agents carry `url`, `title` and `recalled`. `ms` is null for recalled rows.
  - GPU agents also carry `gpu = {role, slot, goal, steps, model, ranOn, promptTokens, completionTokens, found}`.
  - `totals.pages`.
  - `gpu = {session, global}` with these counters: agent runs by role, pages read, tokens on TELUS, ties and roles added, verifier rejection rate.
  - `revision`.
  - `run` (null before the session's live run starts):
    - `active`, `startedAt`, `finishedAt`, `seconds`, `maxWidth`
    - `width`: lanes the limiter allows now
    - `inUse`, `peak`, `limiterWidth`, `clampedFor`
    - `replicas`: from Model Hub `/health`; there is no per-GPU split
    - `stats` once the run is done
  - The worker writes these real numbers every 2 s. A settled swarm is not cached while its run is active.
- `GET /api/sessions/:id/briefing` adds `revision`. It grows whenever an agent writes; refresh when it changes.

## Person pages (GET /api/sessions/:id/people/:personId)

- One person, built from stored data by SQL only. There is no model call; warm reads take about 300–450 ms.
- Every fact names a source id listed in `sources`, which also says whether a parser or `qwen-telus` read it.
- The tier (self, known, oneHop or outside) is relative to the session's picked person.
- Opening someone no agent has read queues a `swarm_person` job: their agents run for 45 s at 32 lanes. The job has no session link, so the worker claims it before deeper work. `revision` grows as the agents write.
- Never merged on a name. Email is never returned. Instagram and TikTok links are left out. `sample` marks people who appear only through a StreetPass sample pass.

## Landing counts (GET /api/stats/world)

- Returns `{people, projects, events, ties, sourcePages, agentRuns, tokensOnTelus, at}`. All are real counts, cached 60 s.
