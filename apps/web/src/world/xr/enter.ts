/**
 * The way into the tabletop view (Apple Vision Pro, any WebXR headset). Small and eager: the scene
 * itself (./table) loads only when someone steps in. `?xr=emu` runs the same scene in a desktop
 * overlay with the mouse, for checking it without a headset.
 */
import type { XrHooks } from './types';

type XrSystem = { isSessionSupported(mode: string): Promise<boolean>; requestSession(mode: string, init?: unknown): Promise<unknown> };
const xrOf = () => (typeof navigator !== 'undefined' ? (navigator as unknown as { xr?: XrSystem }).xr : undefined);

export const xrEmulated = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('xr') === 'emu';

/** true when this browser can show the table: an immersive headset session, or the desktop emulation */
export async function xrAvailable(): Promise<boolean> {
  if (xrEmulated()) return true;
  try {
    return (await xrOf()?.isSessionSupported('immersive-vr')) === true;
  } catch {
    return false;
  }
}

let busy = false;

/**
 * Step in. Call it straight from the click: Safari grants an immersive session only inside the
 * user's gesture, so the session is asked for before anything is loaded.
 */
export function enterXr(hooks: XrHooks): void {
  if (busy) return;
  busy = true;
  const done = () => { busy = false; };
  if (xrEmulated()) {
    import('./table')
      .then((m) => m.runEmulated(hooks, done))
      .catch((e) => { console.warn('xr: emulation failed', e); done(); });
    return;
  }
  const xr = xrOf();
  if (!xr) { done(); return; }
  // 'local-floor' puts the table at a real table height when the headset knows where the floor is
  const asked = xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
  Promise.all([asked, import('./table')])
    .then(([session, m]) => m.runImmersive(session as XRSession, hooks, done))
    .catch((e) => { console.warn('xr: could not start', e); done(); });
}
