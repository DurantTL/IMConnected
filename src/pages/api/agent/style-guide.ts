import type { APIRoute } from 'astro';
import { agentAuth, agentJson } from '../../../lib/agent-api';
import { agentRateLimited } from '../../../lib/agent';
import { readGuide } from '../../../lib/style-guide-store';

// How the organization writes (issue #260), for the AI agent: read only, the same token and limits as the other agent
// routes, no CORS. With the guide off it says so and nothing else.
export const prerender = false;

export const GET: APIRoute = ({ request }) => {
  const denied = agentAuth(request);
  if (denied) return denied;
  if (agentRateLimited()) return agentJson(429, { ok: false, error: 'rate_limited', message: 'Too many requests. The limit is 60 per hour.' }, { 'Retry-After': '3600' });
  const guide = readGuide();
  if (!guide.on) return agentJson(200, { ok: true, on: false });
  const { voice, names, dates, photos } = guide.parts;
  return agentJson(200, { ok: true, on: true, format: 'Plain text. A blank line starts a new paragraph; lines starting "- " or "1. " are a list.', voice, names, datesAndNumbers: dates, photos, wording: guide.words.map((w) => ({ write: w.write, insteadOf: w.instead, reason: w.why })) });
};

export const ALL: APIRoute = () => agentJson(405, { ok: false, error: 'method_not_allowed', message: 'Use GET.' }, { Allow: 'GET' });
