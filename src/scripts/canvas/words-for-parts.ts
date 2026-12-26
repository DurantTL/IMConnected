// What the parts of a story are called on the canvas: ordinary words, never "module".
import type { StoryBlock } from '../../lib/story-blocks';

export const NAMES: Record<StoryBlock['type'], string> = {
  text: 'Paragraph', heading: 'Heading', quote: 'Quote', list: 'List', image: 'Photo', gallery: 'Photo gallery', flyer: 'Flyer', video: 'Video', audio: 'Audio', clip: 'Video',
  section: 'Two columns', button: 'Button', divider: 'Divider', pullquote: 'Pull quote', factbox: 'Fact box', timeline: 'Timeline', qa: 'Questions and answers',
};
export const nameOf = (block: StoryBlock): string => (block.type === 'section' && block.content?.length === 1 ? 'One column' : NAMES[block.type]);

/** A message written for the classic editor, in the canvas's words. */
export const plainWords = (message: string): string => message
  .replace(/Module change/g, 'Change').replace(/Module text/g, 'The text').replace(/modules together/g, 'the parts together')
  .replace(/\bModules\b/g, 'Parts').replace(/\bModule\b/g, 'Part').replace(/\bmodules\b/g, 'parts').replace(/\bmodule\b/g, 'part')
  .replace(/two-column section/g, 'two-column part');
