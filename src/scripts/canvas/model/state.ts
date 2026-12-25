// What the canvas is showing and saying. The module list and its history are the builder's (story-builder.ts); a Markdown
// story is looked at as modules without being turned into them until something changes.
import { splitMarkdownIntoModules, storyBlocksToMarkdown, type StoryBlock } from '../../../lib/story-blocks';
import { editable as canType } from '../../../lib/canvas-ops';
import type { BuilderBridge } from '../../editor-bus';
import { plainWords } from '../words-for-parts';

export interface Showing { blocks: StoryBlock[]; virtual: boolean; exact: boolean }

export function createState(bridge: BuilderBridge, host: HTMLElement) {
  const noteEl = host.querySelector<HTMLElement>('[data-canvas-note]')!;
  const liveEl = host.querySelector<HTMLElement>('[data-canvas-live]')!;
  let virtual: { body: string; blocks: StoryBlock[]; exact: boolean } | null = null;

  function read(): Showing {
    const state = bridge.state();
    if (state.modular) return { blocks: state.blocks, virtual: false, exact: true };
    if (virtual?.body !== state.body) {
      const blocks = splitMarkdownIntoModules(state.body).map((text): StoryBlock => ({ id: bridge.uid(), type: 'text', text }));
      let exact = false;
      // Exact only when modules would say and show the same: photo lines in the text work in Markdown only.
      try { exact = storyBlocksToMarkdown(blocks) === state.body && !/^\s*\{\{\s*(?:photo|gallery)\b/m.test(state.body); } catch { exact = false; }
      virtual = { body: state.body, blocks, exact };
    }
    return { blocks: virtual.blocks, virtual: true, exact: virtual.exact };
  }
  /** A Markdown story is typed into only when modules would say the same and every one of them can be typed into. */
  const typeable = (state: Showing) => !state.virtual || state.exact && state.blocks.every(canType);

  return {
    read,
    typeable,
    blocks: () => read().blocks,
    canEdit: () => bridge.editable && typeable(read()),
    forget() { virtual = null; },
    say(message: string) {
      liveEl.textContent = '';
      liveEl.textContent = plainWords(message);
    },
    /** Said to screen readers and shown under the tool bar. */
    announce(message: string) {
      const text = plainWords(message);
      liveEl.textContent = '';
      liveEl.textContent = text;
      noteEl.textContent = text;
      noteEl.hidden = !text;
    },
  };
}
export type State = ReturnType<typeof createState>;
