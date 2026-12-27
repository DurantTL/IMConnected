// Story page designs (issue #193): the values, and the rule for when a chosen design can be used. Pure and import-free:
// used by the pages, the editor (also in the browser), the save readers and the feeds.

export const STORY_DESIGNS = [
  { value: 'standard', label: 'Standard', hint: 'The usual story page.' },
  { value: 'feature', label: 'Feature', hint: 'A wide opening photo with a larger headline and summary. Optional drop cap.' },
  { value: 'photoEssay', label: 'Photo essay', hint: 'A wide opening photo, a narrower text column, then the other photos large, one after another. The photo layout is not used.' },
  { value: 'scrollScenes', label: 'Scroll scenes', hint: 'Each photo stays on screen while the words move over it, photo by photo. It stays still for readers who ask for less motion.' },
] as const;

export type StoryDesign = (typeof STORY_DESIGNS)[number]['value'];
export const DEFAULT_STORY_DESIGN: StoryDesign = 'standard';
export const STORY_DESIGN_VALUES: readonly string[] = STORY_DESIGNS.map((d) => d.value);

/** Strict: what a save may send. */
export const isStoryDesign = (v: unknown): v is StoryDesign => typeof v === 'string' && STORY_DESIGN_VALUES.includes(v);
/** Lenient: a stored or imported value. Anything unknown or missing is Standard. */
export const storyDesignOrDefault = (v: unknown): StoryDesign => (isStoryDesign(v) ? v : DEFAULT_STORY_DESIGN);

/** The smallest suitable opening photo, measured in a 16:9 crop. Feature draws up to 1600 CSS pixels wide, so the
 *  smallest one is enlarged by a third on a very wide screen: slightly soft, and better than refusing most photos. */
export const OPENER = { width: 1200, height: 675, minShape: 1.2 } as const;

export type DesignProblem = 'announcement' | 'type' | 'video' | 'no_photo' | 'photo_inline' | 'unknown_size' | 'too_narrow' | 'too_small';

export interface OpenerPhoto {
  /** False when the story has no first photo. */
  present: boolean;
  /** The first photo is placed in the story text (a marker or a module), so it cannot also open the page. */
  inline?: boolean;
  /** A video is shown instead of it (issue #258). */
  video?: boolean;
  /** Pixel size as displayed (after camera rotation); undefined when it cannot be read. */
  width?: number;
  height?: number;
  zoom?: number;
  fit?: string;
}

/** Why Feature, Photo essay and Scroll scenes cannot be used for this story, or null when they can. Announcements and events never use them. */
export function designProblem(isAnnouncement: boolean, photo: OpenerPhoto): DesignProblem | null {
  if (isAnnouncement) return 'announcement';
  if (!photo.present) return 'no_photo';
  if (photo.video) return 'video';
  if (photo.inline) return 'photo_inline';
  const { width, height } = photo;
  if (!width || !height) return 'unknown_size';
  if (width / height < OPENER.minShape) return 'too_narrow';
  // A photo shown whole is never cropped or zoomed: it is enlarged only when both sides are smaller than the frame.
  if (photo.fit === 'contain') return width >= OPENER.width || height >= OPENER.height ? null : 'too_small';
  // Otherwise: the pixels left in the 16:9 crop, after the editor's zoom.
  const shown = Math.min(width, (height * OPENER.width) / OPENER.height) / Math.max(1, photo.zoom ?? 1);
  return shown >= OPENER.width - 0.5 ? null : 'too_small';
}

/** What the page actually uses: the choice, unless something stops it. */
export function effectiveDesign(chosen: unknown, isAnnouncement: boolean, photo: OpenerPhoto): { design: StoryDesign; problem: DesignProblem | null } {
  const design = storyDesignOrDefault(chosen);
  if (design === 'standard') return { design, problem: null };
  const problem = designProblem(isAnnouncement, photo);
  return { design: problem ? 'standard' : design, problem };
}

/** The editor's words for a problem. */
export function designProblemText(problem: DesignProblem, photo?: { width?: number; height?: number }): string {
  const size = photo?.width && photo.height ? ` (${photo.width} × ${photo.height} pixels)` : '';
  switch (problem) {
    case 'announcement': return 'Announcements and events always use Standard, so a flyer is never cropped.';
    case 'type': return 'Video, audio, photo gallery and live stream items always use Standard.';
    case 'no_photo': return 'There is no photo yet. Feature, Photo essay and Scroll scenes open with the first photo.';
    case 'video': return 'A video is shown instead of the main photo, so the page uses the Standard design.';
    case 'photo_inline': return 'The first photo is placed inside the story text. Take it out of the text so it can open the page.';
    case 'unknown_size': return 'The size of the first photo can’t be checked. Upload the photo itself instead of linking to it.';
    case 'too_narrow': return `The first photo${size} is upright or nearly square. A wide photo is needed.`;
    case 'too_small': return `The first photo${size} is too small to open the page. It needs at least ${OPENER.width} × ${OPENER.height} pixels after any zoom; 1600 pixels wide or more looks best.`;
  }
}

/** The editor's note beside the choice; empty when nothing stops a design. */
export function designNoteText(chosen: unknown, problem: DesignProblem | null, photo?: { width?: number; height?: number }): string {
  if (!problem) return '';
  const lead = storyDesignOrDefault(chosen) !== 'standard' ? 'Readers will see Standard for now. ' : problem === 'announcement' || problem === 'type' ? '' : 'Feature, Photo essay and Scroll scenes can’t be used yet. ';
  return `${lead}${designProblemText(problem, photo)}`;
}

/** A drop cap spans about two lines of text, so the first paragraph must be long enough to wrap beside it at the widest
 *  text column (66ch, about 80 characters of this serif a line): two lines and a little over. */
export const DROP_CAP_MIN = 150;

/**
 * Whether the rendered body starts with a paragraph whose first character is a plain letter and that is at least
 * DROP_CAP_MIN characters long: the only case that gets a drop cap. A body starting with a quotation mark, a digit, a
 * heading, a list, a photo, a link, bold or italic text or any module other than a paragraph has none. The drop cap itself
 * is CSS only (::first-letter), so the text is unchanged.
 */
export function startsWithPlainLetter(html: string): boolean {
  const first = /^\s*(?:<div class="story-module story-module-text"[^>]*>\s*)?<p>(\p{L}[\s\S]*?)<\/p>/u.exec(html)?.[1];
  // As a reader counts it: tags dropped, each character reference one character, runs of white space one space.
  return !!first && first.replace(/<[^>]*>/g, '').replace(/&[#\w]+;/g, '.').replace(/\s+/g, ' ').trim().length >= DROP_CAP_MIN;
}
