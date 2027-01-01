// Behaviour for /admin/drafts/<id>: toolbar, server-side preview, autosave, conflict handling.
// Everything the server renders works without it except the toolbar, the preview and autosave.
import { magazineUnsaved, saveMagazine } from './magazine-choice';
import { DEFAULT_ORGANIZATION } from '../lib/organization-rules';
import './story-builder';
import './editor-shell';
import { revealEditorTarget } from './editor-groups';
import { appRefused, startPresence, type Lost } from './editor-presence';
import { startDock } from './editor-dock';
import { editorBus, type BuilderPhoto } from './editor-bus';
import type { MediaAnswer, MediaKind } from './editor-bus';
import { bindPhotoHandle } from './photo-reorder';
import { moduleWords } from '../lib/module-words';
import { createUploads, type Answer } from '../lib/upload-state';

// The organization's time zone (issue #255); layouts/Admin.astro says it only when it is not the built-in one.
const zone = () => document.body.dataset.zone ?? DEFAULT_ORGANIZATION.timeZone;
const zoneShort = () => document.body.dataset.zoneShort ?? 'CT';

const form = document.getElementById('draft-form') as HTMLFormElement | null;

// Show times in the viewer's own time zone (also used by the inbox and published lists).
for (const t of document.querySelectorAll<HTMLTimeElement>('time[data-local]')) {
  const d = new Date(t.dateTime);
  if (!Number.isNaN(d.getTime())) t.textContent = d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

if (form) {
  const body = document.getElementById('f-body') as HTMLTextAreaElement;
  const statusEl = document.getElementById('save-status') as HTMLElement;
  const saveBtn = document.getElementById('save-btn') as HTMLButtonElement;
  const conflictEl = document.getElementById('conflict') as HTMLElement;
  const preview = document.getElementById('preview') as HTMLIFrameElement;
  const section = document.getElementById('f-section') as HTMLSelectElement;
  const area = document.getElementById('f-area') as HTMLSelectElement;
  const editable = !form.querySelector('fieldset')?.disabled;
  // The page editor (issue #189) reuses this script; only the words differ.
  const noun = document.querySelector<HTMLElement>('.editor-studio')?.dataset.noun ?? 'draft';

  let dirty = false;
  let saving: Promise<boolean> | null = null;
  let conflict = false;
  // Issue #182: who else has this draft open, and whether this tab is still signed in.
  const dock = startDock();
  const presence = startPresence(() => {
    say('You’re signed in again.');
    if (dirty || uploads.pending()) void save();
  }, (message) => dock.unfold(message));
  // The person this page was opened by, sent with every save so it is never saved under someone else's sign-in.
  const pageUser = document.querySelector<HTMLElement>('.editor-studio')?.dataset.user ?? '';
  const asPage: Record<string, string> = pageUser ? { 'X-Page-User': pageUser } : {};
  const markPost = (target: HTMLFormElement) => {
    if (!pageUser || target.querySelector('input[name=page_user]')) return;
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'page_user';
    input.value = pageUser;
    target.append(input);
  };
  const kept: string[] = []; // each link choice a save has kept out, in order
  let stuck = false; // a save the server refused as it stands: not tried again until something changes
  let copied = false; // the text was copied and nothing has been typed since
  let reloading = false; // "Reload" was pressed on purpose

  const setVersion = (v: number | string) => {
    for (const el of document.querySelectorAll<HTMLInputElement>('input[name="version"]')) el.value = String(v);
  };
  const say = (msg: string, bad = false) => {
    statusEl.textContent = msg;
    statusEl.title = msg;
    statusEl.dataset.bad = bad ? 'true' : 'false'; // a problem is shown in full, a normal "Saved ..." may be cut short
    statusEl.style.color = bad ? 'var(--adm-bad-ink, #8a1f11)' : '';
    if (bad && /key point/i.test(msg)) revealEditorTarget(document.querySelector('.ed-key-points'));
  };

  // Said without the full-width row a longer problem takes, so the text below does not move while someone types (issue
  // #182); the floating message beside it says what happened and what to do.
  const notSaved = () => {
    say('Not saved');
    statusEl.style.color = 'var(--adm-bad-ink, #8a1f11)';
  };

  const revisionChoice = document.getElementById('draft-revision-choice') as HTMLSelectElement | null;
  const revisionRestore = document.getElementById('restore-draft-revision') as HTMLButtonElement | null;
  const revisionStatus = document.getElementById('draft-revision-status');
  let restoringRevision = false;
  async function loadRevisions() {
    if (!revisionChoice || !revisionRestore || !form!.dataset.revisions) return;
    try {
      const selected = revisionChoice.value;
      const response = await fetch(form!.dataset.revisions, { credentials: 'same-origin' }), data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || 'Could not load revision history.');
      revisionChoice.replaceChildren(new Option(data.revisions.length ? 'Choose a previous save' : 'No previous saves yet', ''));
      for (const revision of data.revisions) revisionChoice.append(new Option(`Before save ${new Date(revision.createdAt).toLocaleString('en-US', { timeZone: zone(), dateStyle: 'medium', timeStyle: 'short' })} ${zoneShort()} — ${revision.editor}`, String(revision.id)));
      const historyMeta = document.querySelector('[data-meta="history"]'); if (historyMeta) historyMeta.textContent = `${data.revisions.length} saved ${data.revisions.length === 1 ? 'version' : 'versions'}`;
      revisionChoice.value = selected; revisionRestore.disabled = restoringRevision || !editable || !revisionChoice.value;
    } catch (error) { if (revisionStatus) revisionStatus.textContent = error instanceof Error ? error.message : 'Could not load revision history.'; }
  }
  revisionChoice?.addEventListener('change', () => { if (revisionRestore) revisionRestore.disabled = restoringRevision || !editable || !revisionChoice.value; });
  revisionRestore?.addEventListener('click', async () => {
    const revisionId = revisionChoice?.value;
    if (restoringRevision || !editable || !revisionId || !window.confirm(noun === 'page' ? 'Save your current edits and restore this previous version? The page on the site does not change.' : 'Save your current edits and restore this previous revision? It will remain a draft.')) return;
    restoringRevision = true;
    revisionRestore.disabled = true;
    const workspace = form!.closest<HTMLElement>('.editor-studio');
    const fields = form!.querySelector('fieldset');
    const wasInert = workspace?.inert ?? false, wasDisabled = fields?.disabled ?? false;
    let navigating = false;
    try {
      if (!(await flushBeforeLeaving())) return;
      // A restore replaces the form on reload. Prevent edits and photo/module actions
      // after the final save, rather than silently losing input during its request.
      if (workspace) { workspace.inert = true; workspace.setAttribute('aria-busy', 'true'); }
      if (fields) fields.disabled = true;
      const data = new FormData(); data.set('version', String((form!.elements.namedItem('version') as HTMLInputElement).value)); data.set('revisionId', revisionId);
      const response = await fetch(form!.dataset.revisions!, { method: 'POST', credentials: 'same-origin', headers: asPage, body: data }), result = await response.json();
      if (!response.ok || !result.ok) throw new Error([result.lastChange, result.error || 'Could not restore this revision.'].filter(Boolean).join(' '));
      dirty = false; setVersion(result.updatedAt);
      window.location.assign(`${window.location.pathname}?revision_restored=1${result.warnings?.length ? '&missing_media=1' : ''}${result.replacedKept ? '&photo_replaced_kept=1' : ''}#history`);
      navigating = true;
    } catch (error) { if (revisionStatus) revisionStatus.textContent = error instanceof Error ? error.message : 'Could not restore this revision.'; }
    finally {
      if (!navigating) {
        if (workspace) { workspace.inert = wasInert; workspace.removeAttribute('aria-busy'); }
        if (fields) fields.disabled = wasDisabled;
        restoringRevision = false;
        revisionRestore.disabled = !editable || !revisionChoice?.value;
      }
    }
  });
  void loadRevisions();

  function showNotSaved(text: string) {
    conflictEl.querySelector('[data-conflict-text]')!.textContent = text;
    dock.unfold(conflictEl);
    conflictEl.hidden = false;
    notSaved();
  }
  function finallyRefused(why = `You can’t change this ${noun} any more, so your changes were not saved.`) {
    conflict = true;
    presence.stop();
    for (const link of conflictEl.querySelectorAll<HTMLElement>('[data-conflict-latest], [data-conflict-reload]')) link.hidden = true;
    showNotSaved(why);
  }
  // Short, so the text below does not move; the reason is almost always the connection.
  const couldNotSave = () => {
    say('Could not save');
    statusEl.title = 'Could not save. Check your connection.';
    statusEl.style.color = 'var(--adm-bad-ink, #8a1f11)';
  };

  /** What a refused save (or upload) means, said and done the same way for both. */
  function refusedAnswer(status: number, data: any) {
    if (!appRefused(data)) {
      // Not the app speaking (a proxy, a restart, a sign-in page): nothing is known about the draft. Autosave goes on.
      couldNotSave();
    } else if (data.conflict || data.locked || data.closed) {
      conflict = true;
      // Who and when (issue #182). The banner floats, so neither a Save nor an autosave moves the page or the focus.
      const who = data.lastChange || `Someone else changed this ${noun}.`;
      // Their own save says both possibilities itself (issue #182).
      let text = who.startsWith('You saved this in another tab') ? who : `${who} Your changes were not saved.`;
      if (data.locked) {
        text = `This draft is now with a reviewer, so your changes were not saved. ${data.lastChange ?? ''}`;
        conflictEl.querySelector('[data-conflict-reload]')!.textContent = 'Then reload and withdraw it from review';
      }
      showNotSaved(text);
    } else if (status === 401 || (status === 403 && data.reason === 'mfa') || data.reason === 'other_user') {
      const why: Lost = status === 401 ? 'signed_out' : data.reason === 'mfa' ? 'mfa' : 'other_user';
      presence.lost(why);
      notSaved();
    } else if (status === 404 || (status === 403 && !data.fixable)) {
      // Final: published, rejected, moved or no longer theirs. The answer says nothing about which, and neither does this
      // (a type that is turned off is no secret: issue #296).
      finallyRefused(data?.reason === 'feature_off' && typeof data.error === 'string' ? `Your changes were not saved. ${data.error}` : undefined);
    } else if (data.error) {
      // Refused as it stands (too long, a bad date, a section they don't look after, which choosing another one fixes): autosave waits for a change, so it can't keep the session alive.
      // Too busy or too slow (408, 429) and an unreadable transfer are not the draft's fault.
      stuck = status >= 400 && status < 500 && status !== 408 && status !== 429 && !data.retry;
      say(data.error, true);
    } else {
      couldNotSave();
    }
  }

  // ---- save ----
  async function save(): Promise<boolean> {
    try {
      editorBus.canvas?.flush();
    } catch {
      couldNotSave();
      return false;
    }
    if (!editable || conflict) return !conflict;
    // Words are waiting: whatever this save has to wait for first, the page does not go on saying "Last saved".
    if (dirty && uploads.pending()) say('Saving…');
    if (saving) return saving;
    if (!dirty && !uploads.pending()) return true;
    saving = (async () => {
      // Not before `saving` is set, or a save that ends at once would leave it set for good.
      await Promise.resolve();
      // One way out for everything: whatever is thrown, this save is over, it is said, and the next one tries again.
      try {
        // An upload on its way, or one nobody knows about, is settled first: saving under it would only be refused.
        if (uploads.pending()) {
          if ((await uploads.settle()).was === 'unknown') { couldNotSave(); return false; }
          if (conflict) return false;
        }
        if (!dirty) return true;
        return await send();
      } catch {
        dirty = true;
        couldNotSave();
        return false;
      } finally {
        saving = null;
      }
    })();
    return saving;
  }

  async function send(): Promise<boolean> {
    say('Saving…');
    dirty = false;
    stuck = false; // only the answer to this attempt counts
    const sent = new FormData(form!);
    const res = await fetch(form!.dataset.save!, { method: 'POST', body: sent, credentials: 'same-origin', headers: { Accept: 'application/json', ...asPage } });
    const data = (await res.json().catch(() => null)) ?? {};
    if (res.ok && data.ok) {
      presence.ok();
      setVersion(data.updatedAt);
      void showCards();
      void loadRevisions();
      form!.dispatchEvent(new CustomEvent('editor:saved', { detail: data }));
      if (data.design) form!.dispatchEvent(new CustomEvent('editor:design', { detail: data.design }));
      // Issue #274: what readers will see of the chosen opening design, in Settings and beside Publish.
      if (data.opening) {
        const { note, stops, fix } = data.opening as { note: string; stops: boolean; fix: string };
        for (const p of document.querySelectorAll('[data-opening-note]')) p.textContent = note;
        for (const p of document.querySelectorAll<HTMLElement>('[data-opening-fix]')) { p.hidden = !fix; if (fix) p.querySelector('a')!.setAttribute('href', fix); }
        const box = document.querySelector<HTMLElement>('[data-opening-stops]');
        if (box) box.hidden = !stops;
      }
      if (data.author) form!.dispatchEvent(new CustomEvent('editor:author', { detail: { ...data.author, posted: sent.get('authorProfile') } }));
      if (data.church) form!.dispatchEvent(new CustomEvent('editor:church', { detail: { ...data.church, posted: sent.get('churchPage') } }));
      if (data.topics) form!.dispatchEvent(new CustomEvent('editor:topics', { detail: { ...data.topics, posted: sent.getAll('topic') } }));
      if (data.series) form!.dispatchEvent(new CustomEvent('editor:series', { detail: { ...data.series, posted: sent.get('series'), postedPart: sent.get('seriesPart') } }));
      // The page editor shows the organization's time zone, like its other times.
      const t = new Date(data.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(noun === 'page' ? { timeZone: zone() } : {}) }) + (noun === 'page' ? ` ${zoneShort()}` : '');
      // Issues #184 and #185: a choice that was kept out is announced by its field's own note. When that note is out of
      // sight (another tab, a closed group) the save status says it instead.
      const refused = ['author', 'church', 'topics', 'series', 'newsletter', 'language'].filter((kind) => data[kind]?.refused);
      if (refused.length) kept.push(...refused);
      const unseen = refused.filter((kind) => !document.querySelector(`[data-${kind}-note]`)?.getClientRects().length).map((kind) => String(data[kind].note));
      say([`Last saved ${t} by ${data.savedBy}${unseen.length ? '.' : ''}`, ...unseen].join(' '), unseen.length > 0);
      return true;
    }
    dirty = true;
    refusedAnswer(res.status, data);
    return false;
  }

  // "Copy my text" on the not-saved banner: what is in the boxes now, so it can be pasted after reloading.
  async function copyText(status: HTMLElement) {
    const value = (name: string) => (form!.elements.namedItem(name) as HTMLInputElement | null)?.value ?? '';
    let text = body.value;
    // A module story keeps its words in the hidden module list; the body box holds only an older copy.
    try {
      const blocks = JSON.parse(value('storyBlocks') || '[]') as unknown[];
      if (blocks.length) {
        text = moduleWords(blocks).join('\n\n');
      }
    } catch { /* keep the body box */ }
    // Then every other text box that was changed on this page, under its own label.
    const others: string[] = [];
    for (const el of Array.from(form!.elements)) {
      if (!(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|url|date|number|search|email|tel)$/.test(el.type)))) continue;
      if (['title', 'dek', 'body'].includes(el.name) || !el.name || el.closest('[data-editor-local]') || el.value === el.defaultValue) continue;
      const label = el.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
      label?.querySelectorAll('.hint, input, select, textarea, output').forEach((part) => part.remove());
      const photo = /^photo_(\d+)_/.exec(el.name);
      const place = photo ? Array.from(document.querySelectorAll('[data-photo-item]')).findIndex((li) => (li as HTMLElement).dataset.photoItem === photo[1]) + 1 : 0;
      const name = (label?.textContent ?? el.name).replace(/\s+/g, ' ').trim();
      others.push(`${place ? `Photo ${place}, ` : ''}${name}: ${el.value.trim() || '(emptied)'}`);
    }
    const all = [value('title'), value('dek'), text, others.join('\n')].filter((v) => v.trim()).join('\n\n');
    try {
      await navigator.clipboard.writeText(all);
      copied = true;
      status.textContent = 'Copied. You can paste it after reloading.';
    } catch {
      const box = status.parentElement!.querySelector<HTMLTextAreaElement>('textarea[data-editor-local]') ?? document.createElement('textarea');
      box.value = all;
      box.readOnly = true;
      box.rows = 8;
      box.setAttribute('aria-label', 'Your unsaved text');
      box.setAttribute('data-editor-local', '');
      status.textContent = 'Select and copy this text:';
      status.after(box);
      box.select();
    }
  }
  for (const [button, status] of [['[data-copy-unsaved]', '[data-copy-status]'], ['[data-copy-signed-out]', '[data-signed-copy-status]']]) {
    document.querySelector(button)?.addEventListener('click', () => void copyText(document.querySelector<HTMLElement>(status)!));
  }
  conflictEl.querySelector('[data-conflict-reload]')?.addEventListener('click', (e) => {
    const click = e as MouseEvent;
    if (!(click.ctrlKey || click.metaKey || click.shiftKey || click.altKey)) reloading = true;
  });

  // A button that can't go ahead must be seen to answer: unfold whichever message says why.
  const showWhy = () => {
    for (const message of document.querySelectorAll<HTMLElement>('#ed-dock .ed-conflict:not([hidden])')) dock.unfold(message);
  };

  // A response for an older snapshot does not mean later edits were saved.
  async function flushSaves(): Promise<boolean> {
    if (!editable) return true; // nothing can change, so there is nothing to wait for
    while (dirty || saving || uploads.pending()) {
      if (!(await save())) { showWhy(); return false; }
    }
    if (conflict) showWhy();
    return !conflict;
  }

  // ---- photos dropped or chosen on the new editor's page (issue #222) ----
  // The same route, checks, limits and messages as the Upload button, without leaving the page. The answer is the app's
  // own JSON: the version the upload itself produced, and the new photos. Nothing else is believed, so someone else's save
  // is never taken on unseen. What happens when an answer is lost is in upload-state.ts; here are only the requests.
  const uploadNews = (message: string) => form!.dispatchEvent(new CustomEvent('editor:upload', { detail: message }));
  const unsureWords = 'It isn’t known whether the photo arrived. Your words are safe. The editor will ask again before it saves; look under Photos before adding it again.';

  async function post(data: FormData, ms: number): Promise<{ status: number; json: any }> {
    const route = document.getElementById('photo-form') as HTMLFormElement;
    const stop = new AbortController();
    const timer = window.setTimeout(() => stop.abort(), ms);
    try {
      const res = await fetch(route.action, { method: 'POST', body: data, credentials: 'same-origin', headers: { Accept: 'application/json', ...asPage }, signal: stop.signal });
      return { status: res.status, json: await res.json().catch(() => null) };
    } catch {
      return { status: 0, json: null };
    } finally {
      window.clearTimeout(timer);
    }
  }
  /** `asked`: this is the answer to a question about an upload, not to the upload itself. */
  function read(status: number, json: any, asked: boolean): Answer<BuilderPhoto> {
    if (json?.ok === true && json.arrived === true && Number.isInteger(json.updatedAt) && Array.isArray(json.photos)) return { was: 'arrived', photos: json.photos, updatedAt: json.updatedAt };
    if (json?.ok === true && json.arrived === false && !json.pending) return { was: 'not', ...(Number.isInteger(json.updatedAt) ? { updatedAt: json.updatedAt } : {}) };
    // Only the app's own refusal is proof of anything; "still working on it" is not one.
    if (!appRefused(json) || json.retry) return { was: 'unknown' };
    const signIn = status === 401 || (status === 403 && json.reason === 'mfa') || json.reason === 'other_user';
    // What is about the draft or the sign-in is shown as a refused save is; what is about the files is only said.
    if (signIn || json.conflict || json.locked || json.closed || status === 403 || status === 404) refusedAnswer(status, json);
    // Someone who has to sign in again has learned nothing about the upload: it is asked about again then.
    if (signIn && asked) return { was: 'unknown' };
    const message = asked && json.conflict
      ? 'The draft changed while the site could not say what became of the photo. Reload, and look under Photos before adding it again.'
      : String(json.error ?? 'The photo was not uploaded.');
    return { was: 'refused', message };
  }

  const uploads = createUploads<BuilderPhoto>({
    async ask(sent) {
      const data = new FormData();
      data.set('version', sent.version);
      data.set('op', 'upload_check');
      data.set('upload_id', sent.id);
      const { status, json } = await post(data, 15_000);
      return read(status, json, true);
    },
    // Saves wait for an upload, so the version on the page is still the one that was sent.
    take(updatedAt, sent) { if ((form!.elements.namedItem('version') as HTMLInputElement).value === sent.version) setVersion(updatedAt); },
    async show(photos) {
      const known = new Set(editorBus.builder?.photos.map((p) => p.id));
      const added = photos.filter((p) => !known.has(p.id));
      editorBus.builder?.addPhotos(added, []);
      cardsWanted.push(...added);
      // Not waited for: every save waits for the upload, and a card is never worth holding up someone's words.
      void showCards();
    },
    has: (photos) => photos.every((p) => editorBus.builder?.photos.some((q) => q.id === p.id)),
    pause: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
    asking: () => uploadNews('It isn’t known whether the photo arrived. Asking the site…'),
    // Only for an upload nobody is still waiting for. It may be said while a newer one is on its way, so it says which.
    decided(answer) {
      if (answer.was === 'arrived') uploadNews(`The earlier ${answer.photos.length === 1 ? 'photo had' : 'photos had'} arrived. ${answer.photos.length === 1 ? 'It is' : 'They are'} under Photos.`);
      else if (answer.was === 'not') uploadNews('The earlier photo did not arrive. Add it again if you still want it.');
      else if (answer.was === 'refused') uploadNews(answer.message);
    },
  });

  async function upload(files: File[]): Promise<{ added: BuilderPhoto[] } | { error: string }> {
    if (!editable || conflict || !document.getElementById('photo-form')) return { error: `This ${noun} can’t be changed here, so nothing was uploaded.` };
    const signature = files.map((f) => `${f.name}:${f.size}:${f.lastModified}`).join('|');
    const answer = await uploads.upload(signature, async () => {
      if (!(await flushSaves())) return null;
      const sent = { id: crypto.randomUUID(), version: (form!.elements.namedItem('version') as HTMLInputElement).value, files: signature };
      return {
        sent,
        post: async () => {
          const data = new FormData();
          data.set('version', sent.version);
          data.set('op', 'upload');
          data.set('upload_id', sent.id);
          for (const file of files) data.append('photos', file);
          const { status, json } = await post(data, 180_000);
          return read(status, json, false);
        },
      };
    });
    switch (answer.was) {
      case 'arrived': return { added: answer.photos };
      case 'not': return { error: 'The photo did not arrive. Check your connection and add it again.' };
      case 'refused': return { error: answer.message };
      case 'blocked': return { error: 'Your latest words could not be saved, so nothing was uploaded. Try again when they are saved.' };
      default: return { error: unsureWords };
    }
  }

  /** New photos whose cards could not be fetched yet. */
  const cardsWanted: BuilderPhoto[] = [];
  let showingCards = false;
  async function showCards() {
    if (showingCards || !cardsWanted.length) return;
    showingCards = true;
    try {
      // More photos can arrive while the first cards are on their way.
      while (cardsWanted.length) {
        const wanted = [...cardsWanted];
        const items = await addCards(wanted);
        if (items) {
          cardsWanted.splice(0, wanted.length);
          editorBus.builder?.addPhotos([], items);
          continue;
        }
        uploadNews('The photo is in the draft, but its card under Photos could not be loaded. It will be tried again when you save.');
        return;
      }
    } finally {
      showingCards = false;
    }
  }
  /**
   * Brings the new photos' cards into the Photos step, leaving the cards already there (and what is typed in them) alone,
   * and brings up to date what the page says about photos elsewhere. The markup comes from a fresh copy of this page;
   * nothing is taken from it but that.
   */
  async function addCards(added: BuilderPhoto[]): Promise<HTMLElement[] | null> {
    const body = document.getElementById('ed-photos-body');
    if (!body || !added.length) return [];
    let answer: Document;
    const stop = new AbortController();
    const timer = window.setTimeout(() => stop.abort(), 15_000);
    try {
      const res = await fetch(window.location.pathname, { credentials: 'same-origin', redirect: 'error', signal: stop.signal });
      if (!res.ok) return null;
      answer = new DOMParser().parseFromString(await res.text(), 'text/html');
    } catch { return null; } finally { window.clearTimeout(timer); }
    if (!answer.getElementById('ed-photos-body')) return null; // not this page: a sign-in or an error
    // Never a second card for a photo: two would share their field names, and what is typed in one would be lost.
    const missing = added.filter((p) => !body.querySelector(`li[data-photo-item="${p.id}"]`));
    const wanted = missing.map((p) => answer.querySelector(`li[data-photo-item="${p.id}"]`)).filter((li): li is Element => !!li);
    let ol = body.querySelector('ol.ed-photos');
    let items: HTMLElement[] = [];
    if (ol) {
      const last = ol.lastElementChild?.querySelector<HTMLButtonElement>('button[value^="down:"]');
      if (last && wanted.length) last.disabled = false;
      items = wanted.map((li) => ol!.appendChild(document.importNode(li, true)) as HTMLElement);
      // A card that was alone had no Drag handle; with company it gets one.
      for (const here of ol.querySelectorAll<HTMLElement>(':scope > li[data-photo-item]')) {
        const handle = answer.querySelector(`li[data-photo-item="${here.dataset.photoItem}"] [data-photo-handle]`);
        if (!handle || here.querySelector('[data-photo-handle]')) continue;
        const copy = document.importNode(handle, true) as HTMLElement;
        here.querySelector('.ed-photo-move')?.prepend(copy);
        bindPhotoHandle(copy);
      }
    } else {
      const fresh = answer.querySelector('ol.ed-photos');
      if (!fresh) return [];
      ol = document.importNode(fresh, true) as Element;
      // Only the photos asked for: another upload may have arrived meanwhile, and its card comes when that one is shown.
      for (const li of ol.querySelectorAll<HTMLElement>(':scope > li')) if (!missing.some((p) => String(p.id) === li.dataset.photoItem)) li.remove();
      const last = ol.lastElementChild?.querySelector<HTMLButtonElement>('button[value^="down:"]');
      if (last) last.disabled = true;
      body.querySelector('.sb-upload-zone')?.before(ol);
      items = [...ol.querySelectorAll<HTMLElement>(':scope > li')];
    }
    for (const item of items) {
      item.querySelector<HTMLDetailsElement>('details.ed-photo-more')?.removeAttribute('open');
      for (const handle of item.querySelectorAll<HTMLElement>('[data-photo-handle]')) bindPhotoHandle(handle);
    }
    // The Photos summary, the Publish tab's count and photo problems, and the Markdown photo and gallery menus.
    const copy = (selector: string) => {
      const from = answer.querySelector(selector), to = document.querySelector(selector);
      if (from && to) to.innerHTML = from.innerHTML;
    };
    copy('[data-card-summary="photos"]');
    copy('.studio-review-summary div:last-child > strong');
    const problems = document.querySelector<HTMLElement>('.ed-problems');
    if (problems) {
      for (const li of problems.querySelectorAll(':scope > li:not([data-problem])')) li.remove();
      for (const li of answer.querySelectorAll('.ed-problems > li:not([data-problem])')) problems.append(document.importNode(li, true));
      problems.hidden = !problems.querySelector(':scope > li:not([hidden])');
      const ok = document.querySelector<HTMLElement>('.ed-ok');
      if (ok) ok.hidden = !problems.hidden;
    }
    for (const id of ['inline-photo-choice', 'gallery-photo-start', 'gallery-photo-end']) {
      const menu = document.getElementById(id) as HTMLSelectElement | null;
      if (!menu) continue;
      const chosen = menu.value;
      copy(`#${id}`);
      if (chosen && [...menu.options].some((o) => o.value === chosen)) menu.value = chosen;
    }
    for (const id of ['inline-photo-placement', 'insert-inline-photo', 'insert-inline-gallery']) {
      const from = answer.getElementById(id) as HTMLButtonElement | null, to = document.getElementById(id) as HTMLButtonElement | null;
      if (from && to) to.disabled = from.disabled;
    }
    if (!answer.querySelector('.sb-upload-zone')) body.querySelector('.sb-upload-zone')?.remove();
    return items;
  }
  // A recording, clip or captions file (issues #257, #258): saved words first, then the file, with progress and Cancel. The
  // answer is only its name, which changes nothing in the draft until the module takes it, so a lost answer is safe to repeat.
  const sendingMedia: MediaKind[] = []; // on their way: leaving would lose them
  function media(kind: MediaKind, file: File, progress: (percent: number) => void) {
    const xhr = new XMLHttpRequest();
    let cancelled = false;
    const what = kind === 'audio' ? 'recording' : kind === 'video' ? 'video' : 'captions file';
    const done = (async (): Promise<MediaAnswer | { error: string }> => {
      if (!editable || conflict) return { error: `This ${noun} can’t be changed here, so nothing was uploaded.` };
      if (!(await flushSaves())) return { error: 'Your latest words could not be saved, so nothing was uploaded. Try again when they are saved.' };
      if (cancelled) return { error: 'Upload cancelled. Nothing was added.' };
      return new Promise((resolve) => {
        const data = new FormData();
        data.set('page_user', pageUser);
        data.set(kind, file);
        xhr.open('POST', `/api/admin/drafts/${document.querySelector<HTMLElement>('.editor-studio')?.dataset.draft}/${kind === 'audio' ? 'audio' : 'video'}`);
        xhr.setRequestHeader('Accept', 'application/json');
        if (pageUser) xhr.setRequestHeader('X-Page-User', pageUser);
        xhr.upload.addEventListener('progress', (e) => { if (e.lengthComputable) progress(Math.round((e.loaded / e.total) * 100)); });
        const lost = `The ${what} did not arrive, or its answer was lost. Choose it and upload again; it will not be added twice.`;
        xhr.addEventListener('abort', () => resolve({ error: 'Upload cancelled. Nothing was added.' }));
        for (const event of ['error', 'timeout'] as const) xhr.addEventListener(event, () => resolve({ error: lost }));
        xhr.addEventListener('load', () => {
          let json: any = null;
          try { json = JSON.parse(xhr.responseText); } catch { /* not the app speaking */ }
          if (xhr.status === 200 && json?.ok === true && typeof (kind === 'captions' ? json.captions : json.file) === 'string') return resolve(json);
          if (!appRefused(json) || json.retry) return resolve({ error: lost });
          if (xhr.status === 401 || json.reason === 'mfa' || json.reason === 'other_user') refusedAnswer(xhr.status, json);
          resolve({ error: String(json.error ?? `The ${what} was not uploaded.`) });
        });
        xhr.send(data);
      });
    })();
    sendingMedia.push(kind);
    void done.finally(() => { sendingMedia.splice(sendingMedia.indexOf(kind), 1); });
    return { done, cancel: () => { cancelled = true; xhr.abort(); } };
  }
  editorBus.draft = { upload, media };

  // Save before something that leaves or reloads the page. If that save kept a link choice out, stop here: the message would
  // be lost, and the person might publish without knowing. Pressing again goes ahead.
  async function flushBeforeLeaving(): Promise<boolean> {
    if (sendingMedia.length) { say(sendingMedia.some((k) => k !== 'audio') ? 'A video or captions file is still uploading. Wait for it to finish, or cancel it, then press the button again. Nothing else was done yet.' : 'A recording is still uploading. Wait for it to finish, or cancel it, then press the button again. Nothing else was done yet.', true); return false; }
    const before = kept.length;
    if (!(await flushSaves())) return false;
    if (kept.length === before) return true;
    document.querySelector(`[data-${kept[kept.length - 1]}-note]`)?.scrollIntoView({ block: 'nearest' });
    // Someone who pressed Schedule must not leave thinking it is scheduled.
    say(`${(statusEl.textContent ?? '').replace(/\.?$/, '.')} Nothing else was done yet. Press the button again to go on.`, true);
    return false;
  }

  // Before a button posts the page away: save, then ask that this is still the same person's session, so that a refusal
  // can't take typed text (a review note, a reason) with it.
  let posting = false; // one press at a time while it is being asked
  async function mayPost(own = false): Promise<boolean> {
    if (posting) return false;
    posting = true;
    try {
      return await askToPost(own);
    } finally {
      posting = false;
    }
  }
  async function askToPost(own: boolean): Promise<boolean> {
    if (!(await flushBeforeLeaving())) return false;
    const version = () => (form!.elements.namedItem('version') as HTMLInputElement).value;
    const checked = version();
    // A magazine month chosen and not saved goes first; its own button posts it itself.
    const filed = own ? '' : await saveMagazine();
    if (filed) { say(filed, true); return false; }
    const answer = await presence.check();
    if (answer === 'ok') {
      // Issue #352: the checks above take time, and the person can go on typing. What is posted carries only a version,
      // so anything changed since it was read is saved now and the button is pressed again, never left behind or sent unseen.
      try { editorBus.canvas?.flush(); } catch { couldNotSave(); return false; }
      // The magazine menu is a form of its own, so a month chosen meanwhile marks nothing else as changed.
      const month = !own && magazineUnsaved();
      if (!month && !dirty && !saving && !uploads.pending() && !sendingMedia.length && version() === checked) return true;
      if (!(await flushBeforeLeaving())) return false;
      const unfiled = month ? await saveMagazine() : '';
      say(unfiled || 'You changed something while this was being checked. It is saved now, but nothing else was done yet. Check it and press the button again.', true);
      return false;
    }
    if (answer === 'unreachable') couldNotSave();
    else if (answer === 'gone') finallyRefused();
    showWhy();
    return false;
  }

  form.addEventListener('input', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-editor-local]')) return;
    dirty = true;
    stuck = false;
    copied = false;
    schedulePreview();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    dirty = true; // an explicit Save always saves
    void flushSaves();
  });
  setInterval(() => {
    if ((dirty && !stuck || uploads.pending()) && !saving && !conflict && !presence.isSignedOut()) void save();
  }, 20000);
  window.addEventListener('beforeunload', (e) => {
    // Anything not saved is worth a warning, whatever stopped the save (issue #182).
    if (((dirty || saving || uploads.state() === 'sending') && !copied || sendingMedia.length || magazineUnsaved()) && !reloading) e.preventDefault();
  });

  // A reviewer's note is kept in this tab until it has been sent: a conflict or a reload must not lose it.
  const noteBox = document.getElementById('review-note-input') as HTMLTextAreaElement | null;
  const studio = form.closest<HTMLElement>('.editor-studio');
  const notePrefix = 'imc.reviewNote.';
  const mine = `${notePrefix}${studio?.dataset.user ?? ''}.`;
  const noteKey = `${mine}${studio?.dataset.draft ?? ''}`;
  const store = (fn: () => void) => { try { fn(); } catch { /* storage may be off: the note is then only on the page */ } };
  store(() => {
    // Another person's notes (the tab was shared) are dropped, and so is the note of a draft that is now closed.
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(notePrefix) && !key.startsWith(mine)) sessionStorage.removeItem(key);
    if (studio?.dataset.open === 'false') sessionStorage.removeItem(noteKey);
    // Issue #191: an unsent correction is kept by the publish screen until the draft is closed (published or rejected).
    if (studio?.dataset.open === 'false') sessionStorage.removeItem(`imc.correction.${studio.dataset.user}.${studio.dataset.draft}`);
    const result = new URLSearchParams(location.search).get('n') ?? '';
    if (sessionStorage.getItem(`${noteKey}.sent`) && /^review_(changes|changes_unscheduled|approved)$/.test(result)) sessionStorage.removeItem(noteKey);
    sessionStorage.removeItem(`${noteKey}.sent`);
    const kept = sessionStorage.getItem(noteKey);
    if (noteBox && kept) noteBox.value = kept;
  });
  noteBox?.addEventListener('input', () => store(() => { if (noteBox.value) sessionStorage.setItem(noteKey, noteBox.value); else sessionStorage.removeItem(noteKey); }));

  // Review (issue #179). Without JavaScript these buttons post the whole editor form, which the server saves first. Here
  // the pending edits are saved the usual way and only the version (and the note) is posted, so nothing older is ever sent.
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-review-action]')) button.addEventListener('click', (e) => {
    e.preventDefault();
    if (button.dataset.reviewAction === 'approve' && noteBox?.value.trim() && !window.confirm('You typed a note for “Request changes”. Approving does not send it. Approve anyway?')) return;
    void mayPost().then((ok) => {
      if (!ok) return;
      if (button.dataset.reviewAction !== 'submit') store(() => sessionStorage.setItem(`${noteKey}.sent`, '1'));
      const post = document.createElement('form');
      post.method = 'post';
      post.action = button.formAction;
      post.hidden = true;
      const add = (name: string, value: string) => { const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; post.append(input); };
      add('version', (form!.elements.namedItem('version') as HTMLInputElement).value);
      if (pageUser) add('page_user', pageUser);
      if (button.dataset.reviewAction === 'changes' && noteBox) add('review_note', noteBox.value);
      document.body.append(post);
      post.submit();
    });
  });
  // After "Add this photo" (issue #183) the page lands on the message in the Photos card: open the card if it was closed.
  const added = document.getElementById('library-added');
  if (added) {
    revealEditorTarget(added);
    added.focus({ preventScroll: true });
    added.scrollIntoView({ block: 'center' });
  }

  // "Choose from library" (issue #183). Without JavaScript it posts the editor form, which the server saves first. Here the
  // pending edits are saved the usual way, then the picker opens.
  // The page editor's Publish, Unpublish and Delete work the same way (issue #189): save, then open the confirmation.
  // A confirmation is told which version this tab has, so a tab left open never acts on someone else's unseen changes.
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-library-open], [data-save-then]')) button.addEventListener('click', (e) => {
    e.preventDefault();
    const go = () => {
      const version = (form!.elements.namedItem('version') as HTMLInputElement).value;
      window.location.assign(button.dataset.libraryOpen ?? `${button.dataset.saveThen}?version=${encodeURIComponent(version)}`);
    };
    void mayPost().then((ok) => {
      if (ok) go();
      // Delete needs no save. If what is typed can't be saved (an emptied title), ask before leaving it behind.
      else if (button.hasAttribute('data-save-optional') && dirty && stuck && !conflict && window.confirm('Your latest changes could not be saved and will be lost. Open the delete confirmation anyway?')) {
        reloading = true;
        go();
      }
    });
  });
  // "Submit for review" in the top bar opens the confirmation and moves to it.
  for (const link of document.querySelectorAll('[data-open-review]')) link.addEventListener('click', (e) => {
    const box = document.querySelector<HTMLDetailsElement>('[data-review-confirm]');
    if (!box) return;
    e.preventDefault();
    revealEditorTarget(box);
    box.open = true;
    box.querySelector('summary')!.focus();
    box.scrollIntoView({ block: 'center' });
  });

  // Photo, publish, reject, restore and withdraw are ordinary form posts; save pending edits first.
  for (const other of document.querySelectorAll<HTMLFormElement>('#photo-form, #document-form, #publish-form, #reject-form, #schedule-form, #suggest-form, #unschedule-form, #translation-form, #magazine-form')) {
    let resubmitting = false;
    other.addEventListener('submit', (e) => {
      if (resubmitting) return;
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (other.id === 'photo-form' && submitter?.value.startsWith('delete:') && !window.confirm('Delete this photo? Any image module using it will also be removed.')) {
        e.preventDefault();
        return;
      }
      // Issue #191: a schedule carries no public note; say so to someone who had chosen one.
      const chosen = document.querySelector<HTMLInputElement>('#publish-form input[name="publishNote"]:checked')?.value ?? 'none';
      if ((other.id === 'schedule-form' || other.id === 'suggest-form') && chosen !== 'none' && !window.confirm('A scheduled publish does not add your “Updated” or “Correction” note. Schedule it without a note?')) {
        e.preventDefault();
        return;
      }
      markPost(other);
      e.preventDefault();
      void mayPost(other.id === 'magazine-form').then((ok) => {
        if (!ok) return;
        resubmitting = true;
        other.requestSubmit(submitter ?? undefined); // the submit event is sent before this returns
        resubmitting = false;
      });
    });
  }

  // ---- toolbar ----
  const wrap = (before: string, after: string, placeholder: string) => {
    const { selectionStart: a, selectionEnd: b, value } = body;
    const sel = value.slice(a, b) || placeholder;
    body.setRangeText(before + sel + after, a, b, 'end');
    body.setSelectionRange(a + before.length, a + before.length + sel.length);
  };
  const prefixLines = (prefix: string) => {
    const { selectionStart: a, selectionEnd: b, value } = body;
    const start = value.lastIndexOf('\n', a - 1) + 1;
    const chunk = value.slice(start, b) || 'text';
    body.setRangeText(chunk.split('\n').map((l) => prefix + l).join('\n'), start, b, 'end');
  };
  const actions: Record<string, () => void> = {
    bold: () => wrap('**', '**', 'bold text'),
    italic: () => wrap('*', '*', 'italic text'),
    heading: () => prefixLines('## '),
    quote: () => prefixLines('> '),
    list: () => prefixLines('- '),
    link: () => {
      const url = window.prompt('Link address (https://…)', 'https://');
      if (url && /^(https?:\/\/|mailto:)/i.test(url.trim())) wrap('[', `](${url.trim()})`, 'link text');
    },
  };
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-md]')) {
    btn.addEventListener('click', () => {
      revealEditorTarget(body); body.focus();
      actions[btn.dataset.md!]?.();
      dirty = true;
      stuck = false;
      copied = false;
      schedulePreview();
    });
  }

  // ---- preview (rendered on the server; shown in a sandboxed frame that cannot run scripts) ----
  let previewTimer: number | undefined;
  let previewSeq = 0;
  // Said in the open dialog, so that an earlier drawing is never taken for what was typed last (issue #347).
  const previewStatus = (words: string) => { const status = document.getElementById('ed-preview-status'); if (status) status.textContent = words; };
  async function renderPreview() {
    const seq = ++previewSeq;
    previewStatus('Updating…');
    let words = 'The preview could not be updated, so it may be out of date.';
    try {
      const res = await fetch(form!.dataset.preview!, { method: 'POST', body: new FormData(form!), credentials: 'same-origin', headers: { 'X-Page-User': document.querySelector<HTMLElement>('.editor-studio')?.dataset.user ?? '' } });
      const type = res.headers.get('content-type') ?? '';
      let doc = '';
      // A simple page's preview answers with JSON; a story's is the story page itself. A sign-in page or a proxy's error
      // is never shown as either.
      if (!res.redirected && type.startsWith('application/json')) {
        const data = await res.json();
        if (res.ok && data.ok) doc = data.doc;
        else if (typeof data.error === 'string') words = `The preview could not be updated: ${data.error.slice(0, 300)}`;
      } else if (res.ok && !res.redirected && type.startsWith('text/html')) {
        const text = await res.text();
        if (text.includes('id="article-body"')) doc = text;
      } else if (res.status === 400 && type.startsWith('text/plain')) {
        words = `The preview could not be updated: ${(await res.text()).slice(0, 300)}`; // why the form was refused
      }
      if (seq !== previewSeq) return;
      if (doc) { preview.srcdoc = doc; words = ''; }
    } catch {
      /* the preview is a convenience */
    }
    if (seq === previewSeq) previewStatus(words);
  }
  editorBus.refreshPreview = () => { window.clearTimeout(previewTimer); void renderPreview(); };
  // Nothing is drawn while the preview is closed: a story's preview is the whole page with its photos, and opening it
  // always draws it afresh.
  function schedulePreview() {
    window.clearTimeout(previewTimer);
    if (preview.closest('dialog')?.open === false) return;
    previewTimer = window.setTimeout(renderPreview, 600);
  }

  // ---- section decides which categories and the column field are offered ----
  function syncSection() {
    if (!section || !area) return; // a page has no section
    for (const checkbox of document.querySelectorAll<HTMLInputElement>('input[name=additionalSections]')) { const primary = checkbox.value === section.value; checkbox.disabled = primary || checkbox.dataset.locked !== undefined; if (primary) checkbox.checked = true; }
    const hasAreas = Array.from(area.options).some((o) => o.value !== '' && o.dataset.section === section.value);
    // Issue #187: "None" also stays where a category is optional.
    const optional = (area.dataset.optional ?? '').split(' ').includes(section.value);
    for (const opt of Array.from(area.options)) opt.hidden = opt.value === '' ? hasAreas && !optional : opt.dataset.section !== section.value;
    if (area.selectedOptions[0]?.hidden) {
      const first = Array.from(area.options).find((o) => !o.hidden);
      if (first) area.value = first.value;
    }
  }
  section?.addEventListener('change', syncSection);
  syncSection();
}
