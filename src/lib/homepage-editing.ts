// The home page layout form's server side (issues #155, #282), shared by /admin/homepage and the Website screen (#351):
// both post the same fields, so a button does the same thing on either. Only "save" saves; everything else stages.
import { can } from './permissions';
import { featureOn } from './features';
import { keptPartCount, pollsLost, readHomepageLayout, saveHomepageLayout } from './homepage-layout-store';
import { inPlaceWords } from './organization';
import { defaultBlocks, newRailKey, isRailKey, BLOCK_INFO, DEFAULT_DESIGN, RAIL_LIMIT, normalizeHomepageDesign, type HomepageBlock, type HomepageDesign, type FixedBlockKey } from './homepage-layout';
import { readHomepageBlocks, readHomepageDesignField, HOMEPAGE_FORM_MAX_BYTES } from './homepage-form';
import { isPartKey, isPartType, newPartKey, partName, PART_INFO, PART_TYPES, PART_FIELDS, PART_LIMIT, INTERACTIVE_TYPES, type PartType } from './homepage-parts';
import { pollTotals, resetPoll, savedPoll } from './poll';
import { listAuthors } from './authors';
import { getLibraryItem, libraryFile, listLibrary } from './media-library';
import { parseLibraryFilter } from './media-library-query';
import { otherUser, OTHER_USER } from './page-user';
import { deadPageLinks } from './page-links';
import { sections, getSection } from './sections';
import { readFormLimited } from './draft-http';
import { clientIp } from './request';
import type { Picking } from '../components/AdminHomePartFields.astro';

type Context = { request: Request; clientAddress: string; locals: App.Locals; response: { status?: number } };

/** Call only after the page has checked `homepage.manage`. Sets the response status of a refused post. */
export async function editHomepage(Astro: Context, saveName = 'Save layout') {
const user = Astro.locals.user!;
/** Blocks a feature that is off leaves out of the page (issue #296); their place and choice are kept. */
const blockOff = (key: string) => (key === 'archive' && !featureOn('newsletter')) || (key === 'cta' && !featureOn('form')) || (key === 'spotlight' && !featureOn('events'));
const canPick = can(user, 'media.use');
const nameOf = (b: HomepageBlock) => b.part ? partName(b.part) : isRailKey(b.key) ? `${getSection(b.section ?? '')?.label ?? 'Section'} rail` : inPlaceWords(BLOCK_INFO[b.key as FixedBlockKey]?.label ?? b.key);
let layout = readHomepageLayout(), blocks: HomepageBlock[] = layout.blocks, version = layout.version, design: HomepageDesign = layout.design;
let error = '', status = '', staged = false, focusId = '', submitted = false;
// A design from a newer version shows as Classic, which is selected: saving that keeps the newer one.
let keepDesign = !!layout.unknownDesign;
let confirmReset = '';
// “Restore default layout” was pressed: saving then also removes the parts of a newer version that are kept but not shown.
let dropKept = false;
let selected = '';
let openKey = '', wrongKey = '', picking: (Picking & { key: string }) | undefined;
let kept = 0;
try { kept = keptPartCount(); } catch { /* the page still opens; nothing is said about them */ }
const keptWords = (n: number, then: string) => `${n === 1 ? 'One part' : `${n} parts`} from a newer version of this site ${n === 1 ? 'is' : 'are'} saved but not shown, and ${then}.`;
if (Astro.request.method === 'POST') {
  // Only the "Save layout" buttons save. Every other button re-renders the page with the changed, unsaved layout carried in the form.
  const fail = (code: number, message: string) => { Astro.response.status = code; error = message; };
  try {
    const form = await readFormLimited(Astro.request, HOMEPAGE_FORM_MAX_BYTES);
    if (!form || form === 'too_big') throw new Error('The layout form is unreadable or too large.');
    const sent = String(form.get('version'));
    if (!/^\d{1,12}$/.test(sent)) throw new Error('Reload the layout before saving.');
    version = Number(sent);
    selected = String(form.get('selected') ?? '').slice(0, 80);
    let action = String(form.get('action') ?? 'stage');
    dropKept = action === 'reset' || form.has('drop_kept');
    // Enter in a field presses the form's first button, the unseen one that only stages. While the photo library is open that
    // is its search box, so it searches (the script does the same without this).
    if (action === 'stage' && form.has('pick_at')) action = `pick:${String(form.get('pick_at'))}`;
    if (action === 'reset') { blocks = defaultBlocks(); design = DEFAULT_DESIGN; keepDesign = false; }
    else {
      blocks = readHomepageBlocks(form);
      keepDesign = keepDesign && (!form.has('design') || form.get('design') === DEFAULT_DESIGN);
      const sentDesign = readHomepageDesignField(form, design);
      try { design = normalizeHomepageDesign(sentDesign); } catch (e) { submitted = blocks.length > 0; throw e; } // the radios then show the stored design
    }
    if (!blocks.length) throw new Error('The layout form was empty. Reload the page.');
    // A profile that was deleted is nobody to keep, and must not count toward the limit.
    if (blocks.some((b) => b.part?.people?.length)) {
      const there = new Set(listAuthors().map((a) => a.id));
      for (const b of blocks) if (b.part?.people) b.part.people = b.part.people.filter((id) => there.has(id));
    }
    submitted = true; staged = action !== 'save';
    if (otherUser(form.get('page_user'), user.id)) { staged = true; fail(409, OTHER_USER); }
    else {
    const [verb, at, slotText, extra] = action.split(':'), i = Number(at), slot = Number(slotText);
    const partAt = () => { const b = blocks[i]; if (!b?.part || !PART_FIELDS[b.part.type]?.photos || !Number.isInteger(slot) || slot < 0 || slot >= PART_FIELDS[b.part.type].photos!) throw new Error('Choose a layout action.'); return b; };
      if (verb === 'up' || verb === 'down') {
        const j = verb === 'up' ? i - 1 : i + 1;
        if (!Number.isInteger(i) || !blocks[i] || !blocks[j]) throw new Error('That block cannot move further.');
        const moved = blocks[i];
        [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
        status = `Moved ${nameOf(moved)} to position ${j + 1} of ${blocks.length}.`;
        focusId = `act-${moved.key}-${j === 0 ? 'down' : j === blocks.length - 1 ? 'up' : verb}`;
      } else if (verb === 'remove') {
        if (!Number.isInteger(i) || !blocks[i] || !(isRailKey(blocks[i].key) || isPartKey(blocks[i].key))) throw new Error('Only a section rail or a page part can be removed.');
        status = `Removed the ${nameOf(blocks[i])}.`;
        blocks.splice(i, 1);
        focusId = 'staged-status';
      } else if (verb === 'add') {
        const rails = blocks.filter((b) => isRailKey(b.key));
        if (rails.length >= RAIL_LIMIT) throw new Error(`Use at most ${RAIL_LIMIT} section rails.`);
        const unused = sections().find((s) => !rails.some((r) => r.section === s.key));
        if (!unused) throw new Error('Every section already has a rail.');
        let last = -1; blocks.forEach((b, n) => { if (isRailKey(b.key)) last = n; });
        const added = { key: newRailKey(new Set(blocks.map((b) => b.key))), visible: true, section: unused.key };
        blocks.splice(last >= 0 ? last + 1 : blocks.length, 0, added);
        status = `Added a ${unused.label} rail.`;
        focusId = `section-${added.key}`;
      } else if (verb === 'add-part') {
        if (!isPartType(at)) throw new Error('Choose a layout action.');
        if (blocks.filter((b) => isPartKey(b.key)).length >= PART_LIMIT) throw new Error(`Use at most ${PART_LIMIT} page parts.`);
        const added = { key: newPartKey(new Set(blocks.map((b) => b.key))), visible: true, part: { type: at } };
        const end = blocks.findIndex((b) => b.key === 'cta');
        blocks.splice(end < 0 ? blocks.length : end, 0, added);
        openKey = added.key;
        status = `Added “${PART_INFO[at].label}”. Fill it in ${saveName === 'Save layout' ? 'below' : 'under its name'}, then ${saveName}.`;
        focusId = PART_FIELDS[at].heading || PART_FIELDS[at].text ? `first-${added.key}` : `part-${added.key}`;
      } else if (verb === 'pick') {
        if (!canPick) throw new Error('You don’t have permission to use the photo library.');
        const b = partAt();
        const list = listLibrary(parseLibraryFilter(new URLSearchParams({ q: String(form.get('pq') ?? ''), page: extra ?? '1' })));
        openKey = b.key; focusId = `picker-${b.key}`;
        picking = { key: b.key, slot, q: String(form.get('pq') ?? ''), page: list.page, pages: list.pages, total: list.total, items: list.items.map((x) => ({ sha: x.sha, alt: x.alt })) };
      } else if (verb === 'use') {
        if (!canPick) throw new Error('You don’t have permission to use the photo library.');
        const b = partAt(), item = getLibraryItem(extra ?? '');
        openKey = b.key;
        if (!item) throw Object.assign(new Error('That photo is no longer in the library. Choose another.'), { blockKey: b.key });
        const photos = b.part!.photos ??= [];
        for (let n = 0; n < slot; n++) photos[n] ??= { sha: '', alt: '' };
        photos[slot] = { sha: item.sha, alt: photos[slot]?.alt.trim() || item.alt.slice(0, 300) };
        status = `Photo chosen. Check its description, then ${saveName}.`; focusId = `block-${b.key}-alt-${slot}`;
      } else if (verb === 'unpick') {
        const b = partAt();
        openKey = b.key;
        // The other photo of a comparison keeps its place: “After” stays “After”.
        if (b.part!.type === 'compare' && b.part!.photos?.[slot]) b.part!.photos[slot] = { sha: '', alt: '' };
        else b.part!.photos?.splice(slot, 1);
        status = 'Photo removed from this part. The photo stays in the library.'; focusId = `part-${b.key}`;
      } else if (verb === 'poll-reset' || verb === 'poll-reset-yes') {
        const b = blocks[i];
        if (b?.part?.type !== 'poll') throw new Error('Choose a layout action.');
        openKey = b.key; focusId = `votes-${b.key}`;
        if (verb === 'poll-reset') confirmReset = b.key;
        else if (resetPoll(b.key, version, user.id, clientIp(Astro.request, Astro.clientAddress))) status = 'The votes of this poll are now zero.';
        else fail(409, 'Someone else changed this layout since you opened it, so the votes were not reset. Reload to see the current layout.');
      } else if (verb === 'drop-people') {
        const b = blocks[i];
        if (!b?.part?.people) throw new Error('Choose a layout action.');
        const shown = new Set(listAuthors().filter((a) => a.visible).map((a) => a.id));
        b.part.people = b.part.people.filter((id) => shown.has(id));
        openKey = b.key; status = 'Removed the people who are no longer shown.'; focusId = `part-${b.key}`;
      } else if (verb === 'close') { focusId = 'staged-status'; }
      else if (verb === 'stage') { status = 'Nothing was saved yet.'; focusId = 'staged-status'; }
      else if (verb === 'reset') { status = `Default layout and the Classic design restored here.${kept ? ` ${keptWords(kept, 'will be removed when you save')}` : ''}`; focusId = 'staged-status'; }
      else if (verb !== 'save') throw new Error('Choose a layout action.');
    if (action === 'save') {
      if (saveHomepageLayout(blocks, keepDesign ? null : design, version, user.id, clientIp(Astro.request, Astro.clientAddress), dropKept)) {
        dropKept = false; kept = keptPartCount();
        layout = readHomepageLayout(); blocks = layout.blocks; version = layout.version; design = layout.design; keepDesign = !!layout.unknownDesign; staged = false;
        status = 'Home page layout saved. The home page will use it on the next visit.'; focusId = 'staged-status';
      } else { staged = true; fail(409, 'Someone else changed this layout, so nothing was saved. Your changes are shown below; reload to see the current layout and apply them again.'); }
    }
    }
  } catch (e) {
    // Only words written for a person are shown. Anything else (the database, a fault) is logged and said plainly.
    if (e instanceof Error && e.constructor === Error && !('code' in e)) fail(400, e.message);
    else {
      console.error('[homepage-layout] the layout form failed:', e instanceof Error ? e.message.slice(0, 200) : 'unknown error');
      fail(503, 'Something went wrong on the server, so nothing was saved. Try again in a moment.');
    }
    staged = submitted && blocks.length > 0;
    // Open the part that was refused and put the person in it, where the reason is said again.
    const at = (e as { blockKey?: string }).blockKey;
    if (at && blocks.some((b) => b.key === at)) { openKey = wrongKey = at; focusId = `part-${at}`; }
  }
  if (error && !wrongKey) focusId = 'layout-error';
}
// Issue #270: the family notices block is offered, hidden, only while the feature is on. While it is off the stored one
// is left out of the form and kept by the save (keepUnknownBlocks).
if (!featureOn('familynotices')) blocks = blocks.filter((b) => b.key !== 'notices');
else if (!blocks.some((b) => b.key === 'notices')) {
  const at = blocks.findIndex((b) => b.key === 'cta');
  blocks = blocks.toSpliced(at < 0 ? blocks.length : at, 0, { key: 'notices', visible: false });
}
const railCount = blocks.filter((b) => isRailKey(b.key)).length;
const offeredSections = sections();
const partCount = blocks.filter((b) => isPartKey(b.key)).length;
const authors = blocks.some((b) => b.part?.type === 'people') ? listAuthors().map((a) => ({ id: a.id, name: a.name, visible: a.visible })) : [];
// A saved poll's totals, shown beside its fields.
const votes = (key: string) => {
  const saved = savedPoll(key);
  return saved ? { totals: pollTotals(key, saved), choices: saved.choices!, confirming: confirmReset === key } : undefined;
};
const offeredTypes = { plain: PART_TYPES.filter((t) => !INTERACTIVE_TYPES.includes(t)), interactive: PART_TYPES.filter((t) => INTERACTIVE_TYPES.includes(t)) };
const firstField = (t: PartType) => (PART_FIELDS[t].heading || PART_FIELDS[t].text);
// What a part has that visitors don't see: links to pages that are not on the site, and photos the library no longer offers.
const missing = (sha: string) => { try { return !!sha && !libraryFile(sha); } catch { return false; } };
const dead = deadPageLinks(), gone = new Set(blocks.flatMap((b) => b.part?.photos ?? []).map((p) => p.sha).filter(missing));
const unseen = (b: HomepageBlock): string[] => {
  const part = b.part, out: string[] = [];
  const links = [...(part?.links ?? []), ...(part?.href ? [{ label: part.label ?? '', href: part.href }] : [])].filter((l) => l.href.trim() && dead(l.href.trim()));
  if (links.length) out.push(`${links.map((l) => `“${l.label.trim() || l.href}”`).join(', ')} ${links.length === 1 ? 'points' : 'point'} to a page that is not on the site, so visitors don’t see ${part!.type === 'button' ? 'this part' : links.length === 1 ? 'that link' : 'those links'}. Publish the page, or change the address.`);
  const lost = (part?.photos ?? []).filter((p) => gone.has(p.sha)).length, left = (part?.photos ?? []).filter((p) => p.sha && !gone.has(p.sha)).length;
  if (lost && (part!.type === 'compare' || (part!.type === 'flipbook' && left < 2))) out.push(`${lost === 1 ? 'One photo is' : `${lost} photos are`} no longer in the photo library, so visitors don’t see this part.`);
  else if (lost) out.push(`${lost === 1 ? 'One photo is' : `${lost} photos are`} no longer in the photo library, so visitors don’t see ${lost === 1 ? 'it' : 'them'}.`);
  return out;
};
// Saving a layout without a poll deletes its votes, so that is said while it can still be put back.
const lostVotes = (() => { try { return staged ? pollsLost(blocks, dropKept) : []; } catch { return []; } })();
const spare = offeredSections.some((s) => !blocks.some((b) => isRailKey(b.key) && b.section === s.key));
return { user, blockOff, canPick, nameOf, blocks, version, design, error, status, staged, focusId, confirmReset, dropKept, openKey, wrongKey, selected, picking, kept, keepDesign, keptWords, railCount, offeredSections, partCount, authors, votes, offeredTypes, gone, unseen, lostVotes, spare };
}
