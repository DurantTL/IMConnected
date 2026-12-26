// A document item's PDF (issue #310); the route's rules are media-upload.ts's. The upload is a plain form, with or without
// JavaScript: the file becomes the draft's document through the ordinary save (version, permissions, a revision).
import { adminDocumentSrc, documentStore, keepDocument } from '../../../../../lib/document-files';
import { DOCUMENT_LIMITS } from '../../../../../lib/document-limits';
import { getDraft, saveDraft } from '../../../../../lib/drafts';
import { kindOn } from '../../../../../lib/features';
import { documentHeaders } from '../../../../../lib/document-send';
import { mediaRoutes } from '../../../../../lib/media-upload';

export const prerender = false;

const routes = mediaRoutes({
  name: 'document', store: documentStore, limits: DOCUMENT_LIMITS, type: () => 'application/pdf',
  headers: () => documentHeaders('document', false),
  async keep(read, draftId, userId, temp) {
    if (!kindOn('document')) return { error: 'feature_off' };
    const stored = await keepDocument(draftId, userId, temp);
    if ('error' in stored) return stored;
    return {
      bytes: stored.bytes, answer: { ...stored, src: adminDocumentSrc(draftId, stored.file) },
      attach(id, version, user) {
        const result = saveDraft(id, version, { ...getDraft(id)!, document: stored }, new Map(), user);
        return result.ok ? null : result.code ?? 'save_invalid';
      },
    };
  },
});
export const GET = routes.GET;
export const HEAD = routes.GET;
export const POST = routes.POST;
