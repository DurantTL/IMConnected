// What the story design rule sees for a draft (issue #193), used by the editor page, the private preview and the answer to
// each save, so the editor's note can never disagree with the page. Server only.
import { designProblem, designNoteText, type DesignProblem, type OpenerPhoto } from './story-design';
import { draftPhotoSize } from './story-design-photo';
import { storyBlockPhotos, type StoryBlock } from './story-blocks';
import { renderMediaMarkdown } from './story-media-render';

export interface DesignStateInput {
  chosen: unknown;
  announcement: boolean;
  /** Issue #259: a video, audio, gallery or live item. */
  typed?: boolean;
  body: string;
  storyBlocks?: StoryBlock[];
  /** The draft's photos in order, with any unsaved crop already applied. */
  photos: { id: number; path?: string | null; url?: string | null; alt?: string; zoom?: number; fit?: string }[];
  slug?: string | null;
}

export interface DesignState {
  /** The first photo's id, or null without photos. */
  lead: number | null;
  announcement: boolean;
  photo: OpenerPhoto;
  problem: DesignProblem | null;
  /** The editor's note; empty when nothing stops a design. */
  note: string;
}

export async function draftDesignState(input: DesignStateInput): Promise<DesignState> {
  const lead = input.photos[0];
  // The first photo is in the text when a module shows it, or (a Markdown story) a photo or gallery line does.
  const inline = !!lead && (input.storyBlocks?.length
    ? storyBlockPhotos(input.storyBlocks).some((b) => b.photoId === lead.id)
    : (await renderMediaMarkdown(input.body, input.photos.map((p) => ({ src: p.path ? `/api/admin/photos/${p.id}` : p.url ?? '', alt: p.alt ?? '' })), true)).used.has(0));
  const size = lead ? draftPhotoSize(lead, input.slug) : undefined;
  const photo: OpenerPhoto = { present: !!lead, inline, ...size, zoom: lead?.zoom, fit: lead?.fit, video: !!input.storyBlocks?.some((b) => b.type === 'clip' && b.top && b.file) };
  const problem = input.typed ? 'type' : designProblem(input.announcement, photo);
  return { lead: lead?.id ?? null, announcement: input.announcement, photo, problem, note: designNoteText(input.chosen, problem, photo) };
}
