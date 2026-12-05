# Rooms

Pick any door; Rooms finds who's holding it.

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
