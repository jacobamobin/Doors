import { ATTRIBUTION } from '@rooms/core';

export const dynamic = 'force-static';

/** GET /api/attribution -> { overture, osm }: the strings the map must show wherever places or offices are drawn. */
export function GET() { return Response.json(ATTRIBUTION); }
