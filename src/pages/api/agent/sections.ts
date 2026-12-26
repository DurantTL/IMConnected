import { currentGroups, groupsOn, groupWord } from '../../../lib/groups';
import { languageChoices, languagesOn, mainLanguage } from '../../../lib/translations';
import { languageName } from '../../../lib/languages';
import { featureOn, kindOn } from '../../../lib/features';
import { CONTENT_TYPES } from '../../../lib/content-types';
import type { APIRoute } from 'astro';
import { agentAuth, agentJson } from '../../../lib/agent-api';
import { AGENT_JSON_ALLOWANCE_BYTES, AGENT_LIMITS, agentRateLimited, batchStoriesPerHour, maxImageBytesPerRequest } from '../../../lib/agent';
import { PHOTO_LAYOUT_VALUES } from '../../../lib/photo-layouts';
import { LIMITS } from '../../../lib/limits';
import { sections, requiresArea, visibleAreas } from '../../../lib/sections';
import { KEY_POINT_LIMITS } from '../../../lib/key-points';
import { IMAGE_TYPES } from '../../../lib/image-formats.mjs';
import { readGuide } from '../../../lib/style-guide-store';

// Lets the agent pick valid section and area keys. Same bearer token as POST /api/agent/stories; no CORS.
export const prerender = false;

export const GET: APIRoute = ({ request }) => {
  const denied = agentAuth(request);
  if (denied) return denied;
  if (agentRateLimited()) return agentJson(429, { ok: false, error: 'rate_limited', message: 'Too many requests. The limit is 60 per hour.' }, { 'Retry-After': '3600' });
  // Issue #296: what is turned off is not described (with everything on the answer is unchanged).
  const kinds = (['announcement', 'event'] as const).filter(kindOn), issues = featureOn('newsletter');
  const types = CONTENT_TYPES.filter(kindOn);
  const gone = [...(kinds.length ? [] : ['announcement']), ...(issues ? [] : ['newsletterIssue']), ...(types.length ? [] : ['contentType', 'liveStream'])];
  const body = {
    ok: true,
    // Hidden categories are not listed (they are not offered for new stories) but are still accepted on a story that has one.
    // `areaRequired: false` marks a section whose categories are optional; it appears only once such a section has some.
    sections: sections().map((s) => ({ key: s.key, label: s.label, areas: visibleAreas(s).length ? visibleAreas(s).map((a) => ({ key: a.key, label: a.label })) : null, ...(visibleAreas(s).length && !requiresArea(s.key) ? { areaRequired: false } : {}) })),
    additionalSections: { field: 'additionalSections', values: sections().map((s) => s.key), semantics: 'Extra discovery memberships. Omission preserves existing assignments; [] clears extras. Area belongs to the primary section.' },
    ...(groupsOn() ? { group: { field: 'group', word: groupWord(), values: currentGroups().map((g) => ({ key: g.key, name: g.name })), appliesTo: ['create', 'update of a new untouched draft', 'reopen changes.group', 'each batch item'],
      semantics: 'The one group the item belongs to, by key. Omitted keeps the stored one; "" or null (in changes: "") means none. An unknown or retired key is 400 bad_group. Read-back returns group (a key or null).' } } : {}),
    ...(languagesOn() ? { language: { field: 'language', main: mainLanguage(), values: languageChoices().map((code) => ({ code, name: languageName(code) })), translationOf: 'the slug of a published story this is a version of', appliesTo: ['create', 'update of a new untouched draft', 'reopen changes.language and changes.translationOf', 'each batch item'],
      semantics: 'The language the item is written in. Omitted keeps the stored one; null or "" means the main language. translationOf needs language (400 language_required), must be a published story (400 bad_translation_of) in another language (400 translation_same_language) without a published version in yours (400 translation_exists); null unlinks. An unknown or unoffered code is 400 bad_language. A translation you send or change is marked as machine translated: a person must check it before it can be published, and you cannot set or clear that check. The site never translates anything itself. Read-back returns language, translationOf, machineTranslated and translationChecked.' } } : {}),
    newsletterIssue: { field: 'newsletterIssue', shape: { number: '1-9999', date: 'YYYY-MM-DD, the day the issue was sent; a real day, not in the future', title: 'optional text, up to 200 characters', position: 'optional, 1-999: where the story sat in the issue' }, appliesTo: ['create', 'update of a new untouched draft', 'reopen changes.newsletterIssue', 'each batch item'],
      semantics: 'An unknown number creates the issue with the draft. A known number with the same date is reused. A different date, or a different non-empty title, is 400 newsletter_issue_conflict naming the stored date: the agent never changes an existing issue (an administrator corrects it). The object sets issue and position together (a missing position clears it). Omitted keeps the stored value; null clears the draft\'s issue and position. Malformed is 400 bad_newsletter_issue. Read-back returns newsletterIssue {number, date, title, position} or null.' },
    keyPoints: { field: 'keyPoints', type: 'array of strings', maxItems: KEY_POINT_LIMITS.count, maxLength: KEY_POINT_LIMITS.length, appliesTo: ['create', 'update of a new untouched draft', 'reopen changes.keyPoints', 'each batch item'],
      semantics: 'Up to three short points shown in a "Key points" box above the story. Plain text, one line each: trimmed, empty entries dropped, never HTML or Markdown (shown literally, escaped). Omitted keeps the stored list; null or [] clears it. More than three, a point over the length limit, or a non-text entry is 400 bad_key_points. Read-back returns keyPoints (always a list).' },
    suggestedPublishAt: { field: 'suggestedPublishAt', type: 'ISO 8601 date-time with an offset, e.g. "2026-11-02T08:00:00-06:00" (or Z)', appliesTo: ['create', 'update of a new untouched draft', 'reopen changes.suggestedPublishAt', 'each batch item'],
      semantics: 'When you think editors should publish the story (not in the past, within a year). Editors see "AI agent suggests publishing at ..." with a one-click "Schedule for this time"; a person still schedules it, and nothing is ever published or scheduled by this field. Omitted keeps the stored suggestion; null clears it. An unreadable, offset-less, impossible or past time is 400 bad_publish_at. Read-back returns suggestedPublishAt as an ISO 8601 UTC string or null.' },
    // How the organization writes (issue #260): read it from the endpoint while `on` is true.
    styleGuide: { endpoint: '/api/agent/style-guide', method: 'GET', on: readGuide().on },
    photoFormats: Object.keys(IMAGE_TYPES),
    photoLayouts: [...PHOTO_LAYOUT_VALUES],
    photoMimeTypes: Object.values(IMAGE_TYPES),
    // Photos are base64 in the JSON, 4/3 their size: maxImageBytesPerRequest = floor(maxRequestBytes * 3 / 4) - jsonAllowanceBytes.
    photoBudget: {
      maxPhotos: LIMITS.maxPhotos,
      maxPhotoBytes: LIMITS.maxPhotoMB * 1024 * 1024,
      maxRequestBytes: AGENT_LIMITS.maxBodyBytes,
      maxImageBytesPerRequest: maxImageBytesPerRequest(),
      jsonAllowanceBytes: AGENT_JSON_ALLOWANCE_BYTES,
    },
    batch: { endpoint: '/api/agent/stories/batch', method: 'POST', required: ['requestId', 'stories'], maxBatchStories: AGENT_LIMITS.batchMaxStories, maxStoriesPerHour: batchStoriesPerHour(), note: 'Each item is the same object as POST /api/agent/stories and is written independently; the response lists one result per item. The whole request shares one photoBudget (maxImageBytesPerRequest, 40 MiB body), so photo-heavy batches must be split. A batch counts as one of the 60 calls per hour and its stories count against maxStoriesPerHour; over that, the whole batch is 429 and nothing is written. Retry the identical body with the same batch requestId. See docs/AGENT-BATCH.md.' },
    readBack: { byId: '/api/agent/stories/<id>', bySourceUrl: '/api/agent/stories?sourceUrl=<link>', method: 'GET' },
    requestId: { field: 'requestId', pattern: '8-128 characters: letters, digits, underscore, hyphen', behavior: 'An identical retry answers 200 with status "replayed" and changes nothing; the same requestId with a different body is 409 request_id_reused.' },
    announcement: { kinds, fields: ['kind', 'eventDate', 'location', 'links', 'videoUrl'], maxLinks: 3, videoProviders: ['YouTube', 'Vimeo'], flyer: 'First uploaded photo; JPG, PNG, WebP or AVIF. Use body text for an accessible summary.', omission: 'Preserves existing metadata on update; null clears it.',
      patch: { appliesTo: ['update of a new untouched draft (same sourceUrl)', 'reopen changes.announcement'], semantics: 'An object is a partial merge into the stored announcement: only the keys you send change; "" clears eventDate, location or videoUrl; links replaces the whole list; null removes the announcement. kind is required only when there is no announcement yet. The merged result is validated as a whole. Create takes the full object.' } },
    contentType: { field: 'contentType', values: types, appliesTo: ['create', 'update of a new untouched draft', 'reopen changes.contentType', 'each batch item'],
      semantics: 'What kind of item it is. Omitted keeps the stored type; "story" or null makes it an ordinary story. An item has one type: contentType removes any announcement, and an announcement removes the type; sending both is 400 bad_content_type, as is an unknown value. A video or audio item needs its video or recording, added by an editor, before it can be published; a gallery needs two photos; a live stream needs liveStream start and url.' },
    ...(types.includes('live') ? { liveStream: { field: 'liveStream', shape: { start: 'YYYY-MM-DDTHH:MM, what the clock says at the organization', end: 'optional, the same form, after start', url: 'an https YouTube or Vimeo link' }, appliesTo: ['the same places as contentType, for "live" only'],
      semantics: 'Only the keys you send change; "" or null clears one; liveStream null removes them all. A value that is not valid, an end before the start, or liveStream on any other type is 400 bad_live_stream. Read-back returns liveStream for a live item.' } } : {}),
    photoCrop: { fields: ['focalX', 'focalY', 'zoom'], ranges: { focalX: [0, 100], focalY: [0, 100], zoom: [1, 3] }, defaults: { focalX: 50, focalY: 50, zoom: 1 }, appliesTo: 'each object in photos (create, update, reopen appended photos); invalid is 400 bad_photo_crop', planned: [] },
    photoFit: { fields: ['fit', 'fitFill'], values: { fit: ['cover', 'contain'], fitFill: ['blur', 'paper', 'navy'] }, defaults: { fit: 'cover', fitFill: 'blur' }, appliesTo: 'each object in photos (create, update, reopen appended photos); "contain" shows the whole image over the fill instead of cropping, fitFill only matters when fit is contain; an unknown fit is 400 bad_photo_fit, an unknown fitFill is 400 bad_photo_fit_fill', note: 'Read-back returns fit and fitFill per photo. Existing photos keep their fit on reopen.' },
    photoCaption: { field: 'caption', maxLength: AGENT_LIMITS.caption, appliesTo: 'each object in photos (create, update, reopen appended photos); plain text on one line, shown under the photo, never HTML or Markdown; longer than the limit is 400 photo_caption_too_long', note: 'alt describes the image for screen readers; the caption is visible to everyone. Read-back returns caption per photo. Existing photos keep their captions on reopen.' },
    storyFields: { authorTitle: { maxLength: AGENT_LIMITS.authorTitle, clear: '""' }, photoCredit: { maxLength: AGENT_LIMITS.photoCredit, clear: '""' }, featured: { type: 'boolean', note: 'Stored on the draft only; an editor still reviews and publishes.' }, omission: 'Omitted keeps the stored value (update, reopen changes).' },
    photoMarkers: { syntax: '{{photo N}}', options: ['wide', 'full', 'left', 'right'], rule: 'A standalone line, optionally {{photo N wide}}, {{photo N full}}, {{photo N left}} or {{photo N right}} (lower case; an unknown option makes the renderer ignore the marker, and it is not validated); 1 = the lead photo. N may not exceed the photos the draft will have after the request (400 bad_photo_marker). This is a line-based check of standalone marker lines outside fenced or indented code (a backslash-escaped marker line counts). Markers in code, quotes, lists or mid-sentence are not checked, and malformed markers such as {{photo 0}} are ignored by the renderer and not validated.' },
    reopen: { endpoint: '/api/agent/stories/reopen', method: 'POST', required: ['slug', 'requestId'], photos: 'Append only, maximum six total; lead flyer retained.', changesFields: ['title', 'dek', 'body', 'section', 'area', 'author', 'authorTitle', 'church', 'date', 'photoCredit', 'photoLayout', 'featured', 'announcement', 'additionalSections', 'newsletterIssue', 'keyPoints', 'suggestedPublishAt', 'contentType', 'liveStream', ...(groupsOn() ? ['group'] : []), ...(languagesOn() ? ['language', 'translationOf'] : [])], sectionOnly: 'changes.section without changes.area moves the story to the new section\'s default area (its first area, or none).', review: 'An editor must publish the update. Open or rejected drafts cannot be overwritten.', retries: 'Retry the identical JSON body with the same requestId.' },
    limits: { title: LIMITS.title, dek: LIMITS.dek, body: LIMITS.bodyMax, bodyMin: AGENT_LIMITS.bodyMin, photos: LIMITS.maxPhotos, photoMB: LIMITS.maxPhotoMB, note: AGENT_LIMITS.note },
  };
  return agentJson(200, {
    ...Object.fromEntries(Object.entries(body).filter(([key]) => !gone.includes(key))),
    reopen: { ...body.reopen, changesFields: body.reopen.changesFields.filter((f) => !gone.includes(f)) },
  });
};

export const ALL: APIRoute = () => agentJson(405, { ok: false, error: 'method_not_allowed', message: 'Use GET.' }, { Allow: 'GET' });
