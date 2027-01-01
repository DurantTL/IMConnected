// The module builder (story-builder.ts) and the editor shell (editor-shell.ts) never import each other; they meet here.
// The shell replaces these no-ops when the page starts, so the builder can switch the sidebar tab or close the preview.
import type { StoryBlock } from '../lib/story-blocks';

export interface BuilderPhoto { id: number; src: string; alt: string }
export type MediaKind = 'audio' | 'video' | 'captions';
/** What an upload answered: a recording or clip (`file` and its facts), or a captions file (`captions`). */
export interface MediaAnswer { file?: string; seconds?: number; bytes?: number; width?: number; height?: number; captions?: string }
/** The editor's own saving and uploading, for photos dropped on the page (issue #222). */
export interface DraftHooks {
  /** Saves first, then sends the files by the ordinary upload route. The new photos, or the reason in plain words. */
  upload(files: File[]): Promise<{ added: BuilderPhoto[] } | { error: string }>;
  /** Saves first, then sends one recording, clip or captions file (issues #257, #258). Nothing in the draft changes until the module takes the name. */
  media(kind: MediaKind, file: File, progress: (percent: number) => void): { done: Promise<MediaAnswer | { error: string }>; cancel: () => void };
}

/** What the module builder gives the new editor's canvas (issue #221): one list of modules, one history, one set of limits. */
export interface BuilderBridge {
  editable: boolean;
  photos: BuilderPhoto[];
  state(): { blocks: StoryBlock[]; modular: boolean; body: string; selected: string };
  make(type: StoryBlock['type']): StoryBlock | null;
  uid(): string;
  label(type: StoryBlock['type']): string;
  /** Records the state before a change. A burst of typing under one key is one undo step. */
  remember(key?: string): void;
  /** The same for the headline or summary, which are fields of the form, not modules. */
  rememberField(name: 'title' | 'dek', key?: string): void;
  /** Takes a new module list (a Markdown story becomes modules here), without recording history. */
  apply(blocks: StoryBlock[], selected?: string): void;
  /** Marks a module as the chosen one, for the sidebar's settings; `open` shows the Module tab. */
  select(id: string, open?: boolean): void;
  undo(): boolean;
  redo(): boolean;
  onChange(listener: () => void): void;
  /** Photos uploaded without a reload: the list, and their cards in the Photos step. */
  addPhotos(added: BuilderPhoto[], items: HTMLElement[]): void;
}
/** The canvas as the builder and the shell see it. */
export interface CanvasHooks {
  active(): boolean;
  caret(): unknown;
  /** After an undo or redo: puts the caret back. */
  restored(caret: unknown): void;
  announce(message: string): void;
  /** Takes in changes on the page that came without a typing event, before the form is read. */
  flush(): void;
  /** Brings the caret back into view, after the page inside has taken another width. */
  reveal(): void;
}
/** The new editor's one panel (issue #223), as the shell sees it: a column beside the story, or a sheet on a small screen. */
export interface PanelHooks {
  active(): boolean;
  /** Is it a sheet over the page just now? */
  sheet(): boolean;
  /** True while the panel picks its own starting view: a sidebar the person hid stays hidden. */
  quiet(): boolean;
  /** A view of the panel was opened. */
  shown(view: string): void;
}

export const editorBus = {
  builder: null as BuilderBridge | null,
  canvas: null as CanvasHooks | null,
  draft: null as DraftHooks | null,
  panel: null as PanelHooks | null,
  /** Opens a sidebar tab ('modules', 'module', 'settings', 'review' or 'history'); showing a hidden sidebar first. */
  showTab: (_name: string, _focus = false): void => {},
  /** Closes the preview dialog; `restoreFocus` false leaves focus where the caller put it. */
  closePreview: (_restoreFocus = true): void => {},
  /** Scrolls the open preview to the selected module (the builder sets this). */
  revealSelected: (): void => {},
  /** Draws the preview again from the form as it stands (the editor sets this). */
  refreshPreview: (): void => {},
  /** Issue #347: the part the new editor is asked to open at (its module id, and its words for text that has none). */
  openAt: null as import('./preview-place').Place | null,
  showPart: (): void => {},
};
