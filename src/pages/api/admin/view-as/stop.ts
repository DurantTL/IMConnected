import type { APIRoute } from 'astro';
import { stopViewing } from '../../../../lib/view-as';

export const prerender = false;

// The way out of "See the dashboard as this role" (issue #245): the only change that view allows, besides signing out.
export const POST: APIRoute = ({ cookies }) => {
  stopViewing(cookies);
  return new Response(null, { status: 303, headers: { Location: '/admin/roles', 'Cache-Control': 'no-store' } });
};
