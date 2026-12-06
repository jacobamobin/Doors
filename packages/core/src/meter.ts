/** Live counters for one swarm run: every GPU chat completion and tool call as it happens (cheap: no row scans). */
export type ToolKind = 'search' | 'fetch' | 'readStored' | 'listLinks' | 'save' | 'verify';
const KIND: Record<string, ToolKind> = { search_web: 'search', fetch_page: 'fetch', read_stored: 'readStored', list_links: 'listLinks', save_finding: 'save', verify: 'verify' };

export interface MeterSnapshot {
  modelCalls: number;
  toolCalls: Record<ToolKind, number> & { total: number };
  steps: number; pagesRead: number; findings: number; verified: number;
  /** Model calls plus tool calls per second over the trailing 10 s. */
  callsPerSecond: number;
}

export class RunMeter {
  modelCalls = 0;
  tools: Record<ToolKind, number> = { search: 0, fetch: 0, readStored: 0, listLinks: 0, save: 0, verify: 0 };
  findings = 0; verified = 0;
  private pages = new Set<string>();
  /** Calls per whole second (epoch s -> count), for the trailing rate. */
  private buckets = new Map<number, number>();
  constructor(private now: () => number = Date.now) {}
  private tick() {
    const s = Math.floor(this.now() / 1000);
    this.buckets.set(s, (this.buckets.get(s) ?? 0) + 1);
    if (this.buckets.size > 20) for (const k of this.buckets.keys()) if (k < s - 12) this.buckets.delete(k);
  }
  model() { this.modelCalls++; this.tick(); }
  tool(name: string, ok = true, url?: string | null) {
    const k = KIND[name]; if (!k) return;
    this.tools[k]++; this.tick();
    if (ok && url && (k === 'fetch' || k === 'readStored') && /^https?:\/\//.test(url)) this.pages.add(url);
  }
  finding(verified: boolean | null) { this.findings++; if (verified === true) this.verified++; }
  snapshot(): MeterSnapshot {
    const total = Object.values(this.tools).reduce((a, b) => a + b, 0);
    const s = Math.floor(this.now() / 1000);
    // The current second is partial: the window is the 10 full seconds before it.
    let n = 0; for (let k = s - 10; k < s; k++) n += this.buckets.get(k) ?? 0;
    return { modelCalls: this.modelCalls, toolCalls: { ...this.tools, total }, steps: this.modelCalls + total, pagesRead: this.pages.size,
      findings: this.findings, verified: this.verified, callsPerSecond: Math.round(n / 10 * 10) / 10 };
  }
}

export const emptyMeter = (): MeterSnapshot => new RunMeter().snapshot();
