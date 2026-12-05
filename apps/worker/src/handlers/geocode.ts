import { geocodeText } from '@rooms/core';

export async function geocode(q: string): Promise<{ lat: number; lng: number; placeId: string | null } | null> {
  const p = await geocodeText(q);
  return p ? { lat: p.lat, lng: p.lng, placeId: p.id } : null;
}
