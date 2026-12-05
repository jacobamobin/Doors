# Doors

This is your companion. It opens doors: who you already know who can get you in, and the message to send.

(The code and packages still use the working name `rooms`.)

Type your name. Agents read the public web (Devpost and Luma first), rebuild the events you've been to and the people you shared them with on a 3D map, and show who can get you to a company, an event or a person, with a drafted message.

Built at HackAI Toronto @ Stan, Dec 5–6 2026.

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

## Map data

The city view's Greater Toronto map (Lake Ontario, freeways, rivers, parks, municipal boundaries, TTC and GO lines, the downtown streets) and the 3D buildings round you are © OpenStreetMap contributors, available under the Open Database License (https://www.openstreetmap.org/copyright). The static files are `apps/web/public/geo/gta.json` (the overview, including the TTC subway, light rail and every streetcar route) and `apps/web/public/geo/core.json` (every street from Eglinton Ave to the lake, Dufferin St to the DVP, loaded only when the city view first comes close). Both are rebuilt with `node scripts/osm-geography.mts` (add `--refetch` to download fresh Overpass extracts).

## StreetPass and privacy

StreetPass remembers who you crossed paths with at events, so you can find them later ("Who did I meet today?").

- **Opt-in, both sides.** It is off by default. It only records while you have it on *and* location shared, and only matches you with people who also turned it on. Nobody who has it off is ever recorded or shown.
- **What is stored.** While it is on, the location call stores a ping: your person id, latitude, longitude, the event you are at (if one is on there) and the time (`streetpass_pings`). When two opted-in people's pings are within about 40 m and 5 minutes (or both are at the same small event), one encounter row is kept per pair, event and day: the two people, the event and place, a rough point, first and last time seen, total minutes and how many separate times (`streetpass_encounters`). Your opt-in itself is one row (`streetpass_optin`).
- **Retention.** Pings are deleted after 48 hours. Encounters stay until you forget them.
- **Turn off / forget.** Turning StreetPass off stops recording at once and deletes your pings. "Forget my passes" in the StreetPass panel (or `DELETE /api/sessions/:id/streetpass`) deletes every encounter you are part of, and your pings.
- **How it is used.** A pass of 3 minutes or more counts as knowing someone (door tiers, routes, "we met at ..." in drafts); a shorter pass only ranks people. Test sessions record nothing.
- **Sample data.** `scripts/streetpass-demo.mts` seeds sample passes for the demo, flagged `demo`; the API returns `demo: true` and the UI tags them "sample". Sample passes never change door tiers or answers outside StreetPass. `--clear` removes them.

API: `GET /api/sessions/:id/streetpass` -> `{ enabled, since, encounters: [{ personId, name, photoUrl, role, eventId, eventName, placeId, placeName, lat, lng, firstAt, lastAt, minutes, count, strength: 'brief' | 'talked' | 'hung out', demo }] }` (newest first); `POST` `{ enabled }`; `DELETE` forgets.
