import { stats } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** -> { sessions, agentsRunning, pagesRead } across all sessions */
export async function GET() {
  return Response.json(await stats());
}
