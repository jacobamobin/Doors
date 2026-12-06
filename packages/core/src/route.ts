// Which handler answers a chat question. The fast paths in chat.ts use these same patterns, so the tests here pin the routing of the demo questions.
import { parseCityQuestion } from './cityq';

export const CONNECT_RE = /\bhow (?:do|are|does|did)\s+(.+?)\s+(?:and|&)\s+(.+?)\s+(?:connect|connected|related|know each other|linked)\b/i;
export const JOB_RE = /\b(?:get me|help me get|find me)\s+(?:an?\s+(?:job|role|position|internship)|hired|an?\s+interview|in|into)\s+(?:at|by|with|for)?\s*(.+?)\s*[?.!]*$/i;
export const DOOR_RE = /\bwho (?:can|could|might) (?:get|help|introduce|connect|bring|put) me\b[^?]*?\b(?:into|in at|in to|hired (?:at|by)|a job at|an? (?:interview|intro(?:duction)?) (?:at|with|to)|to|at|in)\s+(.+?)\s*[?.!]*$/i;
/** "Introduce me to someone at Shopify", "connect me with anyone at RBC", "who do I know at X", "who works at X", "who can I reach at X": a company (or place) door. */
export const COMPANY_RE = /\b(?:(?:introduce|intro|connect|link)\s+me\s+(?:to|with)|put me in touch with|get me (?:an?\s+)?intro(?:duction)?\s+to|(?:can|could) i (?:meet|reach|talk to))\s+(?:someone|anyone|somebody|anybody|people|a person|folks|a recruiter|an? (?:engineer|employee|manager|recruiter))\s+(?:who works\s+)?(?:at|from|in|inside)\s+(.+?)\s*[?.!]*$|\bwho (?:do i know|works|work|is working|else works|can i talk to|could i talk to|can i reach|could i reach|can i contact|could i contact)\s+(?:at|for|in)\s+(.+?)\s*[?.!]*$|\b(?:do i know|i know)\s+(?:anyone|someone|anybody|people)\s+(?:at|from|who works at)\s+(.+?)\s*[?.!]*$/i;
/** A draft request ("Draft an intro asking X to introduce me to someone at Y") is a draft, never a company door. */
export const DRAFT_ASK_RE = /^\s*(?:please\s+)?(?:can you\s+)?(?:draft|write|compose)\b/i;
export const companyPhrase = (text: string): string | null => { if (DRAFT_ASK_RE.test(text)) return null; const m = COMPANY_RE.exec(text); return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() || null : null; };
/** Team-up questions are answered by the model with the team-up tools, never by a list fast path. */
export const TEAM_RE = /\bteam(?:\s+up|mates?)?\s+(?:with|at|for)\b|\bteam up\b|\bwho should i team\b|\bteammates?\b/i;
export const COMING_UP_RE = /^\s*(?:so\s+)?(?:what'?s|what is|what are|anything|show me what'?s|tell me what'?s)\s+(?:coming up|up next|next|on|happening|upcoming)(?:\s+(?:for me|next|soon|now))?\s*[?.!]*\s*$/i;
export const BUILT_MOST_RE = /\bwho (?:have|did|do) i (?:built?|made|worked|hacked|shipped|teamed)\b[^?]*\b(?:most|the most|more than anyone)\b|\bwho (?:have|do) i (?:built|worked|hacked) (?:with )?(?:the )?most\b|\bwho have i built the most with\b/i;
export const INTRO_RE = /\bhow (?:do|can|could) i (?:get|be) (?:introduced|intro'?d)\b|\bintro(?:duce)? me to\b/i;

export type Route = 'city' | 'coming_up' | 'built_most' | 'connect' | 'door' | 'team_up' | 'intro' | 'model';

export function routeOf(text: string): Route {
  const t = text.trim();
  if (TEAM_RE.test(t)) return 'team_up';
  if (BUILT_MOST_RE.test(t)) return 'built_most';
  if (COMING_UP_RE.test(t)) return 'coming_up';
  if (parseCityQuestion(t)) return 'city';
  if (CONNECT_RE.test(t)) return 'connect';
  if (!DRAFT_ASK_RE.test(t) && (DOOR_RE.test(t) || JOB_RE.test(t) || COMPANY_RE.test(t))) return 'door';
  if (INTRO_RE.test(t)) return 'intro';
  return 'model';
}
