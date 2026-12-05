import { sql } from './sql';

/**
 * Accounts (migration 0021): a normalised email linked to a session and the person it picked. No password, no email sending.
 * The full email is never returned, logged, put in a prompt or written to events: callers get an id and a masked form only.
 */
export class AccountsDisabled extends Error { override name = 'AccountsDisabled'; }

/** Lower-cased, trimmed, and checked for a plausible address (one @, a dotted domain, no spaces). Null when invalid. */
export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  if (e.length < 6 || e.length > 254) return null;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(e) && !e.includes('..') ? e : null;
}
/** "j***@g***.com": first letters only. */
export function maskEmail(e: string): string {
  const [user, domain = ''] = e.split('@');
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain, tld = dot > 0 ? domain.slice(dot) : '';
  return `${user.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`;
}

const missing = (e: unknown) => (e as { code?: string })?.code === '42P01';

/** Creates (or finds) the account for an email and links it to the session and its picked person. */
export async function linkAccount(sessionId: string, email: string): Promise<{ accountId: string }> {
  const db = sql();
  try {
    const [s] = await db`select person_id from sessions where id = ${sessionId}`;
    const [a] = await db`insert into accounts (email, person_id) values (${email}, ${s?.person_id ?? null})
      on conflict (email) do update set person_id = coalesce(accounts.person_id, excluded.person_id) returning id`;
    await db`insert into account_sessions (account_id, session_id) values (${a.id}, ${sessionId}) on conflict do nothing`;
    return { accountId: a.id as string };
  } catch (e) { if (missing(e)) throw new AccountsDisabled('accounts not enabled'); throw new Error('account write failed'); }
}

/** The session's account, masked; null when none. */
export async function sessionAccount(sessionId: string): Promise<{ id: string; emailMasked: string; createdAt: string } | null> {
  try {
    const [a] = await sql()`select a.id, a.email, a.created_at from account_sessions x join accounts a on a.id = x.account_id where x.session_id = ${sessionId} order by x.created_at desc limit 1`;
    return a ? { id: a.id as string, emailMasked: maskEmail(a.email as string), createdAt: new Date(a.created_at).toISOString() } : null;
  } catch (e) { if (missing(e)) throw new AccountsDisabled('accounts not enabled'); throw new Error('account read failed'); }
}
