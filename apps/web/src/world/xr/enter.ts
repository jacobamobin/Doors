/**
 * The way into the tabletop view: Apple's Quick Look where it exists (Vision Pro, iPhone, iPad), else any WebXR headset. Small and eager: the scene
 * itself (./table) loads only when someone steps in. `?xr=emu` runs the same scene in a desktop
 * overlay with the mouse, for checking it without a headset.
 */
import type { XrHooks } from './types';

type XrSystem = { isSessionSupported(mode: string): Promise<boolean>; requestSession(mode: string, init?: unknown): Promise<unknown> };
const xrOf = () => (typeof navigator !== 'undefined' ? (navigator as unknown as { xr?: XrSystem }).xr : undefined);

export const xrEmulated = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('xr') === 'emu';

/** Apple's Quick Look can show a model in your space (Vision Pro, iPhone, iPad): an <a rel="ar"> link opens it */
export const quickLook = () => {
  if (typeof document === 'undefined') return false;
  if (new URLSearchParams(location.search).get('ql') === 'file') return true;
  const rl = document.createElement('a').relList as DOMTokenList | undefined;
  return !!rl?.supports?.('ar');
};

/** true when this browser can show the table: an immersive headset session, or the desktop emulation */
export async function xrAvailable(): Promise<boolean> {
  if (xrEmulated() || quickLook()) return true;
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
export function enterXr(hooks: XrHooks): Promise<void> {
  if (busy) return Promise.resolve();
  busy = true;
  let finish = () => {};
  const over = new Promise<void>((r) => { finish = r; });
  const done = () => { busy = false; finish(); };
  if (xrEmulated()) {
    import('./table')
      .then((m) => m.runEmulated(hooks, done))
      .catch((e) => { console.warn('xr: emulation failed', e); done(); });
    return over;
  }
  // Quick Look first: on Vision Pro the model stands in your room with the window behind it
  if (quickLook()) {
    import('./table')
      .then((m) => m.openQuickLook(hooks))
      .catch((e) => console.warn('xr: quick look failed', e))
      .finally(done);
    return over;
  }
  const xr = xrOf();
  if (!xr) { done(); return over; }
  // 'local-floor' puts the table at a real table height when the headset knows where the floor is
  const asked = xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
  Promise.all([asked, import('./table')])
    .then(([session, m]) => m.runImmersive(session as XRSession, hooks, done))
    .catch((e) => { console.warn('xr: could not start', e); done(); });
  return over;
}
