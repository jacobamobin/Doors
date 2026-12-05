import { z } from 'zod';
import { extract } from './llm';

/** Instagram, X and TikTok ids carry their creation time. Returns an ISO date or null. */
export function postTime(platform: string, url: string): string | null {
  try {
    if (platform === 'instagram') {
      const code = url.match(/\/(?:reel|p)\/([A-Za-z0-9_-]+)/)?.[1]; if (!code) return null;
      const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      let id = BigInt(0); for (const ch of code.slice(0, 11)) { const i = A.indexOf(ch); if (i < 0) return null; id = id * BigInt(64) + BigInt(i); }
      return new Date(Number(id / BigInt(8388608)) + 1314220021721).toISOString();
    }
    if (platform === 'x') { const id = BigInt(url.match(/status\/(\d+)/)?.[1] ?? ''); return new Date(Number(id / BigInt(4194304)) + 1288834974657).toISOString(); }
    if (platform === 'tiktok') { const id = BigInt(url.match(/video\/(\d+)/)?.[1] ?? ''); return new Date(Number(id / BigInt(4294967296)) * 1000).toISOString(); }
  } catch { /* no time */ }
  return null;
}

/** Page chrome that search snippets sometimes start with ("Close menu.", "Log in", cookie text). */
export function stripChrome(caption: string): string {
  let c = caption.replace(/\s+/g, ' ').trim();
  const chrome = /^(?:close menu|log ?in|sign ?up|sign in|skip to (?:main )?content|menu|home|cookies?[^.]*\.|we use cookies[^.]*\.|accept (?:all )?cookies|join now|see more|more|share|follow)\b[\s.·|:,-]*/i;
  for (let i = 0; i < 6 && chrome.test(c); i++) c = c.replace(chrome, '');
  return c.trim();
}

export interface PostJudgeInput { i: number; platform: string; caption: string; url: string; postedAt: string | null }
/** Qwen's verdict per post for one event edition. */
export async function judgePosts(event: { name: string; startsAt: string | null; hosts: string[] }, posts: PostJudgeInput[]): Promise<{ verdict: 'keep' | 'earlier' | 'drop' }[]> {
  const out = await extract(z.object({ results: z.array(z.object({ i: z.number(), verdict: z.enum(['keep', 'earlier', 'drop']) })) }),
    `You check whether public social posts are about ONE specific event edition: "${event.name}" (starts ${event.startsAt?.slice(0, 10) ?? 'unknown'}, hosts: ${event.hosts.join(', ') || 'unknown'}). For each numbered post answer "keep" only if its text or link is clearly about this specific edition (the event name together with a matching year, host, venue or hashtag). Answer "earlier" if it is clearly about an earlier edition of the same event, and "drop" if it is about something else, unrelated content, or too vague to tell. Return {"results":[{"i":number,"verdict":string}]} with one entry per post.`,
    posts.map((p) => `${p.i}. [${p.platform}] posted ${p.postedAt?.slice(0, 10) ?? 'date unknown'}: ${p.caption.slice(0, 300)} (${p.url})`).join('\n'));
  return posts.map((p) => ({ verdict: out.results.find((r) => r.i === p.i)?.verdict ?? 'drop' }));
}
