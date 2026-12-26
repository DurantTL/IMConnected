// Puts the new editor together; fetched when it is first shown.
//   preference.ts  the classic/new choice, per person, in this browser
//   frame.ts       the page inside the canvas (the public styles, kept apart from the dashboard's) and the server's render
//   view.ts        text to elements and back
//   model.ts       what the canvas holds and how it changes (and model/)
//   input.ts       typing, keys, paste, copy, composition
//   controls.ts    the tool bar, the selection tool bar, the + button, handle and menu
//   words.ts       the headline and summary
import { editorBus } from '../editor-bus';
import { initControls } from './controls';
import { initDrag } from './drag';
import { initPhotos } from './photos';
import { createFrame } from './frame';
import { initInput } from './input';
import { createModel } from './model';
import { initWords } from './words';

export interface Canvas { open(focus: boolean): void; goTo(where: 'title' | 'body'): void; readOnly(): boolean }

export async function startCanvas({ root, host, form, shown }: { root: HTMLElement; host: HTMLElement; form: HTMLFormElement; shown: () => boolean }): Promise<Canvas> {
  const bridge = editorBus.builder;
  if (!bridge) throw new Error('The editor has not started.');
  const frame = await createFrame(host.querySelector<HTMLElement>('[data-canvas-page]')!);
  const model = createModel({ root, host, form, bridge, frame });
  model.words = initWords(model);
  const drag = initDrag(model);
  const photos = initPhotos(model, drag);
  model.isDragging = drag.active;
  const controls = initControls(model, drag, photos);
  initInput(model, controls, drag);
  // The list changed under a drag (an undo, the sidebar): the drag ends and the page shows the story.
  bridge.onChange(() => { if (shown()) { drag.cancel('Move cancelled: the story changed.'); model.changed(); } });
  // Settings, photos and the rest of the form: the page is drawn again when something it shows has changed.
  form.addEventListener('input', () => { if (!shown()) return; model.words!.sync(); model.scheduleRender(); });
  editorBus.canvas = {
    active: shown,
    caret: () => (shown() ? model.lastCaret() : undefined),
    restored: (caret) => { if (shown()) model.restore(caret); },
    announce: (message) => { if (shown()) model.announce(message); },
    flush: () => { if (shown()) model.flush(); },
    reveal: () => { if (shown()) model.reveal(); },
  };
  return model;
}

export async function showReadOnly(into: HTMLElement): Promise<void> {
  const frame = await createFrame(into);
  const answer = await frame.fetch(into.dataset.canvasReadonly!, new FormData(), into.dataset.user ?? '');
  if (answer) frame.showAll(answer);
}
