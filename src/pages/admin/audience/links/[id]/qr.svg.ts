// A campaign link's code as an SVG file (issue #280), for print: 50 mm (2 inches) wide until
// someone makes it another size. No script needed.
import type { APIRoute } from 'astro';
import { can } from '../../../../../lib/permissions';
import { siteUrl } from '../../../../../lib/draft-http';
import { getLink } from '../../../../../lib/campaign-links';
import { linkAddress } from '../../../../../lib/campaign-link-rules';
import { encodeQr, qrSvg } from '../../../../../lib/qr';

export const prerender = false;

export const GET: APIRoute = ({ params, locals }) => {
  const user = locals.user!;
  if (!can(user, 'audience.links')) return new Response('You don’t have permission to open this page.', { status: 403 });
  const link = /^\d{1,12}$/.test(params.id ?? '') ? getLink(user, Number(params.id)) : null;
  if (!link) return new Response('Not found.', { status: 404 });
  const url = linkAddress(siteUrl(), link.path, link.source, link.medium, link.campaign);
  return new Response(qrSvg(encodeQr(url), `QR code for ${link.name}`, '50mm'), {
    headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Disposition': `attachment; filename="qr-${link.campaign}.svg"`, 'X-Content-Type-Options': 'nosniff' },
  });
};
