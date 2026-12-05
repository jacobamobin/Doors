import { AccountsDisabled, linkAccount, normaliseEmail, sessionAccount } from '@rooms/core';
import { allow, bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

const ipOf = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';

/**
 * POST { email } -> { ok: true, accountId }  (400 invalid email, 429 too many tries, 503 { error: 'accounts not enabled' } until migration 0021 is applied)
 * Stores the normalised email linked to this session and its picked person. No password, no email is sent. The email is never logged or returned.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  if (!allow(`account:ip:${ipOf(req)}`, 10, 10 * 60_000) || !allow(`account:s:${id}`, 5, 10 * 60_000)) return bad('Too many tries, wait a few minutes', 429);
  const b = (await req.json().catch(() => null)) as { email?: unknown } | null;
  const email = normaliseEmail(b?.email);
  if (!email) return bad('That does not look like an email address');
  try {
    return Response.json({ ok: true, ...(await linkAccount(id, email)) });
  } catch (e) {
    if (e instanceof AccountsDisabled) return bad('accounts not enabled', 503);
    console.error('account link failed'); // never the email
    return bad('Temporarily unavailable', 503);
  }
}

/** GET -> { account: null | { id, emailMasked, createdAt } } (503 { error: 'accounts not enabled' } until migration 0021 is applied) */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    return Response.json({ account: await sessionAccount(id) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof AccountsDisabled) return bad('accounts not enabled', 503);
    return bad('Temporarily unavailable', 503);
  }
}
