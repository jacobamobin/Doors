import { useRooms } from '@/state/store';

/** Ask the browser where you are and tell the session; resolves false when it is refused or times out. */
export async function turnLocationOn(): Promise<boolean> {
  const loc = await new Promise<{ lat: number; lng: number } | null>((res) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { timeout: 6000 });
  });
  if (!loc) return false;
  await useRooms.getState().setLocated(true, loc);
  return true;
}
