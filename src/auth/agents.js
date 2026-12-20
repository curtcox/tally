/**
 * Agent browsers (task B7; DBA OA §13.3, as DBA did it before money moved here). An agent
 * browser (ChatGPT agent, Google's agents) may start a top-up of the user's own money, but those
 * are capped per day and shown on the statement.
 *
 * Telling an agent apart needs no proof of which agent it is: a request that carries Web Bot Auth
 * headers (Signature-Agent, or a Signature-Input tagged web-bot-auth) or that Cloudflare marks as a
 * verified bot is treated as an agent, whether or not its signature verifies, so nothing is
 * fetched. The name is the one it claims, used only in messages and memos. Unsigned agents look
 * like any browser and are not caught here.
 */
import { KNOWN_AGENTS } from '../vendor/devicebasedauth/index.js';

function claimedKnownAgent(raw) {
  const claimed = /"(https:\/\/[^"]{1,200})"/.exec(raw || '')?.[1];
  return claimed && Object.hasOwn(KNOWN_AGENTS, claimed) ? claimed : null;
}

/**
 * `{ agent, name }` for agent traffic, with `agent` the claimed Signature-Agent origin when it is a
 * known agent (else null), or null for ordinary traffic.
 * @param {Request & { cf?: { verifiedBotCategory?: string } }} request
 */
export function agentOf(request) {
  const raw = request.headers.get('signature-agent');
  const tagged = /;\s*tag="web-bot-auth"/.test(request.headers.get('signature-input') || '');
  const category = request.cf?.verifiedBotCategory;
  if (raw === null && !tagged && !category) return null;
  const agent = claimedKnownAgent(raw);
  return { agent, name: agent ? KNOWN_AGENTS[agent].name : 'an agent browser' };
}
