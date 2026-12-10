# Doors

This is your companion. It opens doors: who you already know who can get you in, and the message to send.

(The code and packages still use the working name `rooms`.)

Type your name. Agents read the public web (Devpost and Luma first), rebuild the events you've been to and the people you shared them with on a 3D map, and show who can get you to a company, an event or a person, with a drafted message.

Built at HackAI Toronto @ Stan, Dec 5–6 2026.

## Screenshots

![Type your name](docs/screenshots/landing.jpg)
*Type your name. Doors finds your public profiles and asks you to pick yours.*

![Your network on a 3D map of Toronto](docs/screenshots/map.jpg)
*Every event you have been to sits where it happened, with the people you shared it with.*

![Who can get me hired at RBC?](docs/screenshots/rbc-door.jpg)
*"Who can get me hired at RBC?": who you already know there, and who is one hop away.*

![A drafted intro](docs/screenshots/draft.jpg)
*Drafts are researched and checked: every name and shared history comes from a stored fact.*

![Who have I built the most with?](docs/screenshots/built-with.jpg)
*"Who have I built the most with?", counted from public Devpost projects, each with its source.*

![A person page](docs/screenshots/person.jpg)
*A person page: how you know them, where they work and study, and what they built, with their ties on the map.*

![StreetPass](docs/screenshots/streetpass.jpg)
*StreetPass (opt-in on both sides) remembers who you crossed paths with at an event. Rows tagged "sample" are demo data.*

## Layout

- `apps/web` – Next.js site and API routes
- `apps/worker` – job consumer: crawling, extraction, graph building
- `packages/core` – types, graph logic, parsers, queue, model clients
- `supabase/migrations` – database schema

## Run

```bash
cp .env.example .env   # fill in
pnpm install
pnpm migrate
pnpm dev               # site on :3000
pnpm worker            # in a second terminal
```

### Firecrawl Local (optional)

Pages that a plain fetch can't read (blocked, or built with JavaScript) go to [Firecrawl Local](https://github.com/firecrawl/firecrawl/tree/main/apps/local) on your own machine first, then to Firecrawl Cloud. Local reads cost no credits, so the agent swarm can use them too.

```bash
cargo install firecrawl-local
firecrawl-local serve   # v2 API on :3002; set FIRECRAWL_LOCAL_URL=http://localhost:3002
```

## Map data

The city view's Greater Toronto map (Lake Ontario, freeways, rivers, parks, municipal boundaries, TTC and GO lines, the downtown streets) and the 3D buildings round you are © OpenStreetMap contributors, available under the Open Database License (https://www.openstreetmap.org/copyright). The static files are `apps/web/public/geo/gta.json` (the overview, including the TTC subway, light rail and every streetcar route) and `apps/web/public/geo/core.json` (every street from Eglinton Ave to the lake, Dufferin St to the DVP, loaded only when the city view first comes close). Both are rebuilt with `node scripts/osm-geography.mts` (add `--refetch` to download fresh Overpass extracts).

## StreetPass and privacy

StreetPass remembers who you crossed paths with at events, so you can find them later ("Who did I meet today?").

- **Opt-in, both sides.** It is off by default. It only records while you have it on *and* location shared, and only matches you with people who also turned it on. Nobody who has it off is ever recorded or shown.
- **What is stored.** While it is on, the location call stores a ping: your person id, latitude, longitude, the event you are at (if one is on there) and the time (`streetpass_pings`). When two opted-in people's pings are within about 40 m and 5 minutes (or both are at the same small event), one encounter row is kept per pair, event and day: the two people, the event and place, a rough point, first and last time seen, total minutes and how many separate times (`streetpass_encounters`). Your opt-in itself is one row (`streetpass_optin`).
- **Retention.** A ping stores only the person, a position rounded to about 11 m (4 decimals) and the time. Pings are deleted after 24 hours; only the derived encounter is kept, until you forget it.
- **The rule.** Two people who both have StreetPass on pass when their pings are within 40 m and 5 minutes of each other, or both are at the same small event (60 registered or fewer) that is on now. The encounter is tied to that event when there is one. Dwell sets the strength: under 3 min brief, 3-20 min talked, over 20 min or 3+ separate times hung out.
- **Turn off / forget.** Turning StreetPass off stops recording at once and deletes your pings. "Forget my passes" in the StreetPass panel (or `DELETE /api/sessions/:id/streetpass`) deletes every encounter you are part of, and your pings.
- **How it is used.** A pass of 3 minutes or more counts as knowing someone (door tiers, routes, "we met at ..." in drafts); a shorter pass only ranks people. Test sessions record nothing, except with the dev test token (below).
- **Sample data.** `scripts/streetpass-demo.mts` seeds sample passes for the demo, flagged `demo`; the API returns `demo: true` and the UI tags them "sample". Sample passes never change door tiers or answers outside StreetPass, and appear only in demo mode (`?demo=1`) when there is no real pass. `--clear` removes them.
- **Testing with two browsers (dev only).** Set `ROOMS_TEST_TOKEN` (16+ characters) on the server. Pick a different person in each session, turn location and StreetPass on, then post the same fake spot for both: `curl -X POST -H "x-rooms-test-token: $ROOMS_TEST_TOKEN" -H 'content-type: application/json' -d '{}' "$HOST/api/sessions/$SID/location?fakeLat=43.6446&fakeLng=-79.3951"`. Repeat a few minutes apart to build dwell. Without the env var and header, fake positions are ignored and test sessions record nothing.

API: `GET /api/sessions/:id/streetpass` -> `{ enabled, since, encounters: [{ personId, name, photoUrl, role, eventId, eventName, placeId, placeName, lat, lng, firstAt, lastAt, minutes, count, strength: 'brief' | 'talked' | 'hung out', demo }] }` (newest first); `POST` `{ enabled }`; `DELETE` forgets.
