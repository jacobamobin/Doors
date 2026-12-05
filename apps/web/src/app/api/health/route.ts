import { sql } from '@rooms/core';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [row] = await sql()`select count(*)::int as sessions from sessions`;
    return Response.json({ ok: true, sessions: row.sessions });
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
