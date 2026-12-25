// The page editor's actions (issue #189). Saving is the editor page's own POST; these are the rest. The middleware has checked
// the session, 2FA and Origin and lets only Editors and administrators reach /api/admin/pages; the permission is checked again
// here and inside every write.
import type { APIRoute } from 'astro';
import {
  changePagePhoto, copyLibraryToPage, deletePage, getPage, listPageVersions, pageLastChange, publishPage, restorePageVersion,
  unpublishPage, uploadPagePhotos, applyFields, PageError, PAGE_SHA, type PageResult,
} from '../../../../../lib/pages';
import { readPageFields } from '../../../../../lib/page-form';
import { renderPageBody, photoLine } from '../../../../../lib/page-render';
import { loadActor } from '../../../../../lib/draft-access';
import { can } from '../../../../../lib/permissions';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
import { intParam } from '../../../../../lib/draft-form';
import { jsonResponse, readFormLimited, redirectTo, siteUrl } from '../../../../../lib/draft-http';
import { ERRORS, type ErrorCode } from '../../../../../lib/messages';
import { LIMITS } from '../../../../../lib/limits';
import { escapeHtml, restrictPreviewImages } from '../../../../../lib/markdown';
import { usesPhotoSize, PHOTO_SIZE_CSS, PHOTO_SIZE_PREVIEW_CSS } from '../../../../../lib/photo-float';
import { INLINE_MEDIA_CSS } from '../../../../../lib/story-media-render';
import { clientIp } from '../../../../../lib/request';

export const prerender = false;

const ACTIONS = ['preview', 'photos', 'publish', 'unpublish', 'delete', 'revisions'];

export const GET: APIRoute = ({ params, locals }) => {
  if (!can(loadActor(locals.user!.id), 'page.manage')) return jsonResponse(403, { ok: false, error: ERRORS.not_allowed });
  const id = intParam(params.id);
  if (params.action !== 'revisions' || id === null || !getPage(id)) return jsonResponse(404, { ok: false, error: 'Not found.' });
  return jsonResponse(200, { ok: true, revisions: listPageVersions(id) });
};

export const POST: APIRoute = async ({ params, request, locals, clientAddress }) => {
  const user = locals.user!;
  if (!can(loadActor(user.id), 'page.manage')) return jsonResponse(403, { ok: false, error: ERRORS.not_allowed });
  const action = params.action ?? '';
  const id = intParam(params.id);
  const wantsJson = /application\/json/i.test(request.headers.get('accept') ?? '') || action === 'preview' || action === 'revisions';
  const here = id === null ? '/admin/pages' : `/admin/pages/${id}`;
  const mixedUp = () => (wantsJson ? jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER }) : redirectTo(here, { e: 'other_user' }));
  if (otherUser(request.headers.get('x-page-user'), user.id)) return mixedUp();
  const page = id === null ? null : getPage(id);
  if (id === null || !page || !ACTIONS.includes(action)) return jsonResponse(404, { ok: false, error: 'Not found.' });
  const refuse = (code: ErrorCode, status = 400) => (wantsJson ? jsonResponse(status, { ok: false, error: ERRORS[code] }) : redirectTo(here, { e: code }));

  const form = await readFormLimited(request, action === 'photos' ? (LIMITS.maxPhotos * LIMITS.maxPhotoMB + 2) * 1024 * 1024 : 400 * 1024);
  if (form === 'too_big') return refuse('too_big', 413);
  if (!form) return refuse('form_unreadable');
  if (otherUser(form.get('page_user'), user.id)) return mixedUp();
  const version = intParam(form.get('version'));

  if (action === 'preview') {
    let content = page.content;
    if (!content.unreadable) {
      try { content = applyFields(content, readPageFields(form)); } catch (e) {
        return jsonResponse(400, { ok: false, error: e instanceof PageError ? ERRORS[e.code] : (e as Error).message });
      }
    }
    const urlFor = (p: { sha: string }) => `/api/admin/pages/${page.id}/photos/${p.sha}`;
    let { html, rest } = await renderPageBody(content, urlFor, true);
    const ownHosts = [new URL(request.url).hostname];
    try { ownHosts.push(new URL(siteUrl()).hostname); } catch { /* the request host alone is used */ }
    const more = rest.map((p) => `<figure><img src="${urlFor(p)}" alt="${escapeHtml(p.alt)}">${photoLine(p) ? `<figcaption>${escapeHtml(photoLine(p))}</figcaption>` : ''}</figure>`).join('');
    html = restrictPreviewImages(html + (more ? `<section aria-label="Photos">${more}</section>` : ''), ownHosts);
    const photoSize = usesPhotoSize(content.blocks);
    if (photoSize) html = `<div class="prose">${html}</div>`;
    const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(content.title || 'Untitled page')} — private preview</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:"><style>body{font:17px/1.6 Georgia,serif;margin:0;padding:16px;color:#1b1b1b;background:#fff;overflow-wrap:anywhere}h1{font-size:1.7rem;line-height:1.2;margin:.2em 0}.dek{font-size:1.1rem;color:#444}img{max-width:100%;height:auto}figure{margin:16px 0}blockquote{margin:1em 0;padding-left:1em;border-left:4px solid #bbb;color:#333}a{color:#0b5cad}</style><style>${INLINE_MEDIA_CSS}${photoSize ? PHOTO_SIZE_CSS + PHOTO_SIZE_PREVIEW_CSS : ''}</style></head><body><article><h1>${escapeHtml(content.title || 'Untitled')}</h1>${content.description ? `<p class="dek">${escapeHtml(content.description)}</p>` : ''}${html || '<p><em>Nothing to preview yet.</em></p>'}</article></body></html>`;
    return jsonResponse(200, { ok: true, doc });
  }

  if (version === null) return refuse('stale_page');
  const ip = clientIp(request, clientAddress);
  const failed = (r: Extract<PageResult, { ok: false }>) => refuse(r.code, r.reason === 'conflict' ? 409 : r.reason === 'gone' ? 404 : r.reason === 'forbidden' ? 403 : 400);

  if (action === 'revisions') {
    const versionId = intParam(form.get('revisionId'));
    const r = versionId === null ? { ok: false as const, reason: 'invalid' as const, code: 'revision_gone' as const } : restorePageVersion(id, version, user.id, versionId, ip);
    if (!wantsJsonAccept(request)) return r.ok ? redirectTo(here, { n: 'page_restored' }) : redirectTo(here, { e: r.code });
    if (!r.ok) return jsonResponse(r.reason === 'conflict' ? 409 : 400, { ok: false, error: ERRORS[r.code], ...(r.reason === 'conflict' ? { lastChange: pageLastChange(getPage(id)!, user.id) } : {}) });
    return jsonResponse(200, { ok: true, updatedAt: r.updatedAt, warnings: [] });
  }

  if (action === 'photos') {
    const op = String(form.get('op') ?? '');
    let r: PageResult;
    const move = /^(up|down|delete):(\d{1,12})$/.exec(op);
    const library = /^library:(.*)$/.exec(op);
    if (op === 'upload') {
      const files = form.getAll('photos').filter((f): f is File => f instanceof File && f.size > 0);
      if (files.some((f) => f.size > LIMITS.maxPhotoMB * 1024 * 1024)) return redirectTo(here, { e: 'photo_big' });
      r = uploadPagePhotos(id, version, user.id, await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer()))), ip);
    } else if (library && PAGE_SHA.test(library[1])) r = copyLibraryToPage(id, version, user.id, library[1], ip);
    else if (move) r = changePagePhoto(id, version, user.id, move[1] as 'up' | 'down' | 'delete', Number(move[2]), ip);
    else return redirectTo(here, { e: 'photo_op' });
    if (!r.ok) return redirectTo(here, { e: r.code });
    return redirectTo(here, { n: r.warning === 'markers' ? 'page_photos_markers' : r.warning === 'some_skipped' ? 'page_photos_skipped' : 'page_photos' });
  }

  // Publish, unpublish and delete are posted only by their confirmation pages.
  if (form.get('confirm') !== 'yes') return refuse('stale_page');
  const r = action === 'publish' ? await publishPage(id, version, user.id, ip) : action === 'unpublish' ? unpublishPage(id, version, user.id, ip) : deletePage(id, version, user.id, ip);
  if (!r.ok) return failed(r);
  if (action === 'delete') return redirectTo('/admin/pages', { n: 'page_deleted' });
  return redirectTo(here, { n: action === 'publish' ? 'page_published' : 'page_unpublished' });
};

function wantsJsonAccept(request: Request): boolean {
  return !/text\/html/i.test(request.headers.get('accept') ?? '');
}
