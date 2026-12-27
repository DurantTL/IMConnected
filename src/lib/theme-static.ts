// The color theme on the prerendered pages (/submit/, /search/, /confirm/, 404; issue #196). They are files written at
// build time, when there is no database, so the server adds the same <html> attributes as the server-rendered pages
// while sending them. No script, no flash, works without JavaScript. With the Current theme and no section accents this
// does nothing and the file is served exactly as built. astro.config.mjs hooks it into the Node adapter.
// The setting is read on its own read-only connection: a request for a built page must never create, migrate or adopt
// anything (getDb() would), so on a brand new or not yet upgraded database these pages are simply Current.
import { featureOn, featuresOff, sitePathOff } from './features';
import { stampCounting } from './audience-script';
import { stampFeatures } from './features-static';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './db/db-core.mjs';
import { defaultAppearance, readableTheme, stampHtml, type Appearance } from './themes';
import { organization } from './organization';
import { isDefaultOrganization } from './organization-rules';
import { stampOrganization } from './organization-static';
import { sendForward } from './redirect-serve';

function peekAppearance(): Appearance {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path.join(dataDir(), 'imconnected.db'), { readOnly: true });
    db.exec('PRAGMA busy_timeout = 50;'); // this read blocks the whole server, so a locked database is not waited for
    const r = db.prepare('SELECT version,theme,section_accents FROM site_appearance WHERE id=1').get() as { version: number; theme: string; section_accents: number } | undefined;
    return r ? { version: r.version, theme: readableTheme(r.theme), sectionAccents: r.section_accents === 1 } : defaultAppearance();
  } catch {
    return defaultAppearance(); // no database or no table yet, or unreadable: the file as built
  } finally {
    db?.close();
  }
}

/** The stamped page for a built HTML file, or null to serve the file as it is. */
export function themedHtmlFile(file: string): string | null {
  try {
    const appearance = peekAppearance(), org = organization(); // the organization details (issue #255) too
    const themed = appearance.theme !== 'current' || appearance.sectionAccents;
    const off = featuresOff(); // and what is turned off (issue #296)
    // Visitor numbers (issue #279). Not the "not found" page, nor the page an emailed link with a secret opens.
    const counted = featureOn('visitors') && !/[\\/](?:404\.html|confirm[\\/]index\.html)$/.test(file);
    if (!themed && isDefaultOrganization(org) && !off.length && !counted) return null;
    let html = stampFeatures(stampOrganization(fs.readFileSync(file, 'utf8'), org), off);
    if (counted) html = stampCounting(html);
    return themed ? stampHtml(html, appearance) : html;
  } catch {
    return null;
  }
}

/** The built page a request path means (the same files the static handler would send), or null. */
export function builtPage(client: string, url: string): string | null {
  let pathname = url.split(/[?#]/)[0];
  try { pathname = decodeURIComponent(pathname); } catch { return null; }
  if (pathname.includes('\0') || pathname.startsWith('/_astro/') || pathname.split('/').some((part) => part.startsWith('.'))) return null;
  const root = path.resolve(client), file = path.resolve(root, `.${path.posix.normalize(`/${pathname}`)}`);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  const page = file.endsWith('.html') ? file : path.join(file, 'index.html');
  try { return fs.statSync(page).isFile() ? page : null; } catch { return null; }
}

/** True when the request was answered here (a built page under a theme); false leaves it to the adapter. */
export function themedStatic(req: IncomingMessage, res: ServerResponse, client: string): boolean {
  const reads = req.method === 'GET' || req.method === 'HEAD';
  let file = builtPage(client, req.url ?? '/');
  // A built page of a feature that is off (the Submit page) is the ordinary 404, never cached.
  let status = 200;
  if (file && sitePathOff(`/${path.relative(path.resolve(client), path.dirname(file)).split(path.sep).join('/')}`)) {
    status = 404;
    file = builtPage(client, '/404.html');
  } else if (!reads) return false;
  // A page that is turned off is "not found", so a forward for its address applies (issue #263).
  if (status === 404 && sendForward(req, res)) return true;
  const body = file ? themedHtmlFile(file) ?? (status === 404 ? fs.readFileSync(file, 'utf8') : null) : null;
  if (body === null) return false;
  // No validators: a browser asks again and gets the theme that is saved at that moment.
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': status === 404 ? 'no-store' : 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
