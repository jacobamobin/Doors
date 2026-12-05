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
