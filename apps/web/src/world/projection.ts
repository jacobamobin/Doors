/** Equirectangular projection around an origin, in metres. +x is east, -z is north (three.js convention). */
export interface LatLng {
  lat: number;
  lng: number;
}
export interface Local {
  x: number;
  z: number;
}

const M_PER_DEG_LAT = 111320;

export function toLocal(origin: LatLng, p: LatLng): Local {
  const k = Math.cos((origin.lat * Math.PI) / 180);
  return {
    x: (p.lng - origin.lng) * M_PER_DEG_LAT * k,
    z: -(p.lat - origin.lat) * M_PER_DEG_LAT,
  };
}

export function toLatLng(origin: LatLng, l: Local): LatLng {
  const k = Math.cos((origin.lat * Math.PI) / 180);
  return {
    lat: origin.lat - l.z / M_PER_DEG_LAT,
    lng: origin.lng + l.x / (M_PER_DEG_LAT * k),
  };
}

export function distanceM(a: LatLng, b: LatLng): number {
  const l = toLocal(a, b);
  return Math.hypot(l.x, l.z);
}

/** Stan HQ, 100 Queens Quay E. Fallback location and the pre-warmed building area. */
export const STAN_HQ: LatLng = { lat: 43.6435, lng: -79.369 };
