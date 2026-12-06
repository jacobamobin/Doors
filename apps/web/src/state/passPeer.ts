/**
 * StreetPass preview: how a pass forms from proximity readings, with the readings coming from a transport.
 *
 * Today the only transport is a demo peer (a simulated second phone walking into range), used by the "Try it"
 * preview in the account panel. A real device-to-device transport (Bluetooth, nearby-share, ...) can implement
 * PassTransport later; the dwell rule below does not change. Nothing here talks to the server: a preview pass is
 * kept for this browser session only, tagged demo, and never counted as a real pass.
 */

export interface PassPeer { id: string; name: string; photoUrl: string | null }
/** one proximity reading: how far the peer is, at a time (ms) */
export interface ProximitySample { peerId: string; metres: number; at: number }
export interface PassTransport {
  peer: PassPeer;
  /** starts reporting readings; returns a stop function */
  start(onSample: (s: ProximitySample) => void): () => void;
}

/** the real rule: within 40 m for 5 minutes */
export const PASS_RANGE_M = 40;
export const PASS_DWELL_MS = 5 * 60_000;

export interface DwellState { inRangeMs: number; lastAt: number | null; metres: number | null; passed: boolean }
export const startDwell = (): DwellState => ({ inRangeMs: 0, lastAt: null, metres: null, passed: false });

/**
 * One reading folded into the dwell: time in range accumulates while the peer stays within `range`; leaving
 * range resets it (the rule asks for one continuous stretch). Pure.
 */
export function dwellStep(s: DwellState, sample: ProximitySample, dwellMs = PASS_DWELL_MS, range = PASS_RANGE_M): DwellState {
  const dt = s.lastAt == null ? 0 : Math.max(0, sample.at - s.lastAt);
  const near = sample.metres <= range;
  const wasNear = s.metres != null && s.metres <= range;
  const inRangeMs = near ? (wasNear ? s.inRangeMs + dt : 0) : 0;
  return { inRangeMs, lastAt: sample.at, metres: sample.metres, passed: s.passed || inRangeMs >= dwellMs };
}

/**
 * The demo peer: a simulated phone that walks from `fromM` metres to `toM` over `walkMs`, then stays, reporting
 * every `everyMs`. Clock and timers are injectable for tests.
 */
export function demoPeerTransport(peer: PassPeer, opts: { fromM?: number; toM?: number; walkMs?: number; everyMs?: number; now?: () => number } = {}): PassTransport {
  const { fromM = 120, toM = 7, walkMs = 2600, everyMs = 120, now = () => performance.now() } = opts;
  return {
    peer,
    start(onSample) {
      const t0 = now();
      const tick = () => {
        const p = Math.min(1, (now() - t0) / walkMs);
        const ease = 1 - Math.pow(1 - p, 2);
        onSample({ peerId: peer.id, metres: fromM + (toM - fromM) * ease, at: now() });
      };
      tick();
      const id = setInterval(tick, everyMs);
      return () => clearInterval(id);
    },
  };
}
