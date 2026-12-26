// How role-decisions.json was made: run ONCE, from the repository root, on the commit before issue #244 (the code where
// the four levels were fixed). It refuses to run on the newer code, so the record cannot be re-made from what it checks.
//   node scripts/fixtures/gen-role-decisions.mjs
import fs from 'node:fs';
import path from 'node:path';
import * as P from '../../src/lib/permissions.ts';
import { ACTORS, decide } from './role-matrix.mjs';

if ('PERMISSIONS' in P) throw new Error('This record is of the behaviour before roles became data; it must not be re-made.');

const root = process.cwd();
const files = [];
const walk = (dir) => { for (const e of fs.readdirSync(path.join(root, 'src/pages', dir), { withFileTypes: true })) e.isDirectory() ? walk(`${dir}/${e.name}`) : files.push(`${dir}/${e.name}`); };
walk('admin');
walk('api/admin');
const sample = { '[id]': '1', '[user]': '2', '[sha]': 'a'.repeat(64), '[token]': 'abc', '[provider]': 'google', '[action]': 'save' };
const addresses = new Set(files.filter((f) => !f.includes('[...')).map((f) => '/' + f.replace(/\.(astro|ts)$/, '').replace(/\/index$/, '').replace(/\[[a-z]+\]/g, (m) => sample[m])));
for (const extra of ['/admin', '/admin/nothing-here', '/api/admin/nothing', '/api/admin', '/api/admin/audit', '/api/admin/backups', '/api/admin/backups/run', '/api/admin/editors', '/api/admin/editors/1', '/admin/corrections/1', '/admin/pages/1/publish', '/admin/sections/new', '/admin/drafts/1/x', '/admin/%65ditors', '/api/admin/pages/1/publish', '/api/admin/pages/1/photos', '/api/admin/pages/1/photos/' + 'a'.repeat(64), '/api/admin/drafts/1/revisions', '/api/admin/drafts/1/presence', '/api/admin/pages/1/presence']) addresses.add(extra);
const paths = [...addresses].sort();

// The middleware's administrator-only rule of that commit, verbatim.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const adminOnly = (path, method) =>
  path === '/admin/navigation' ||
  path === '/admin/sections' || path.startsWith('/admin/sections/') ||
  path === '/admin/appearance' ||
  path === '/admin/appearance/preview' ||
  path === '/admin/homepage' ||
  path === '/admin/homepage/preview' ||
  path === '/admin/header-footer' ||
  path === '/admin/issues' ||
  path === '/admin/audit' ||
  path.startsWith('/admin/corrections/') ||
  path === '/api/admin/audit' ||
  path === '/admin/backups' ||
  path === '/api/admin/backups' || path.startsWith('/api/admin/backups/') ||
  path === '/api/admin/editors' || path.startsWith('/api/admin/editors/') ||
  (!SAFE_METHODS.has(method) && path === '/admin/editors');
const reach = (actor, p, method) => P.mayReachPath(actor, p) && !(actor.role !== 'admin' && adminOnly(p, method));

const out = { paths, actors: Object.fromEntries(Object.entries(ACTORS).map(([name, a]) => [name, decide(P, a, paths, reach)])) };
fs.writeFileSync(path.join(root, 'scripts/fixtures/role-decisions.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`wrote ${Object.keys(out.actors).length} actors over ${paths.length} addresses`);
