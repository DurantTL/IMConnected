// Uploaded PDFs on disk (issue #310), kept like recordings (upload-store.ts): DATA_DIR/uploads/documents/<sha256>.pdf holds
// the checked and cleaned file (never public; publishing copies it into the story's media folder).
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { uploadStore } from './upload-store';
import { cleanPdf, PdfRefusal } from './pdf-clean.mjs';
import { DOCUMENT_KEY, type DocumentFile } from './content-types';
import { DOCUMENT_LIMITS } from './document-limits';
import type { ErrorCode } from './messages';

export const documentStore = uploadStore({
  folder: 'documents', table: 'draft_documents', key: DOCUMENT_KEY, column: 'document',
  limits: DOCUMENT_LIMITS, errors: { day: 'document_day_limit', total: 'document_total_limit' },
  freeEnv: 'DOCUMENT_TEST_FREE_BYTES', log: 'documents',
});

export const adminDocumentSrc = (draftId: number, file: string) => `/api/admin/drafts/${draftId}/document?file=${file}`;

/** Check and clean the upload at `from`, and keep it for the draft. `from` is rewritten in place. */
export async function keepDocument(draftId: number, userId: number, from: string): Promise<{ error: ErrorCode } | DocumentFile> {
  let out: Buffer;
  try {
    out = cleanPdf(await fs.promises.readFile(from));
  } catch (err) {
    if (err instanceof PdfRefusal) return { error: `document_${err.reason}` };
    throw err;
  }
  await fs.promises.writeFile(from, out, { flush: true });
  const file = `${createHash('sha256').update(out).digest('hex')}.pdf`;
  return documentStore.add(draftId, userId, from, file, out.length) ?? { file, bytes: out.length };
}
