// The module buttons of a page's editor (issue #189). The list is filtered by the types this version knows, so a type added
// to story-blocks.ts (with a label below) appears for pages without any other change. The story editor keeps its own list.
// Audio (issue #257) and uploaded clips (`clip`, issue #258) have no label here: pages do not offer them, and pages.ts refuses them.
import { STORY_BLOCK_TYPES } from './story-blocks';

export type ModuleGroup = 'writing' | 'media' | 'layout' | 'actions';
const ALL: [string, string, ModuleGroup][] = [
  ['text', 'Paragraph', 'writing'], ['heading', 'Heading', 'writing'], ['quote', 'Quote', 'writing'], ['list', 'List', 'writing'],
  ['pullquote', 'Pull quote', 'writing'], ['factbox', 'Fact box', 'writing'],
  ['timeline', 'Timeline', 'layout'], ['qa', 'Q&A', 'layout'],
  ['image', 'Image', 'media'], ['gallery', 'Gallery', 'media'], ['flyer', 'Flyer', 'media'], ['video', 'Video', 'media'],
  ['button', 'Button / link', 'actions'], ['divider', 'Divider', 'layout'], ['section', 'Section / columns', 'layout'],
];
const known = new Set<string>(STORY_BLOCK_TYPES);
export const libraryModules = ALL.filter(([type]) => known.has(type));
export const libraryGroups: [ModuleGroup, string][] = [['writing', 'Writing'], ['media', 'Images & video'], ['layout', 'Layout & structure'], ['actions', 'Links & buttons']];
