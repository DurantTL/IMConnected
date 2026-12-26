// What the audio and video settings share (issues #257, #258): one file chosen, uploaded with progress and Cancel. The upload
// only stores the file and answers its name, which goes into the module like any other change, so an answer lost on the way
// adds nothing twice: choosing Upload again gives the same name.
import { editorBus, type MediaAnswer, type MediaKind } from './editor-bus';
import type { StoryBlock } from '../lib/story-blocks';

export interface MediaTools {
  editable: boolean;
  node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K];
  button(text: string, act: () => void, label?: string): HTMLButtonElement;
  plainField(parent: HTMLElement, label: string, value: string, limit: number, set: (v: string) => void, multiline: boolean, key: string, placeholder: string): void;
  update(block: StoryBlock, key: string, value: unknown, rerender?: boolean): void;
  /** Writes a finished upload or choice into the module (by its id: it may have moved). False when the module is gone. */
  attach(id: string, changes: Partial<StoryBlock>): boolean;
  redraw(): void;
  announce(message: string): void;
  inSection: boolean;
}

interface Sending { percent: number; cancel?: () => void; error?: string }
const sending = new Map<string, Sending>();

export function uploadControl(parent: HTMLElement, block: StoryBlock, tools: MediaTools, o: {
  kind: MediaKind; key: string; label: string; accept: string; maxMB: number; tooBig: string; choose: string; button: string;
  done(answer: MediaAnswer): Partial<StoryBlock>; added: string; gone: string;
}): void {
  const { node, button } = tools;
  const slot = `${o.key}:${block.id}`;
  const state = sending.get(slot);
  const label = node('label', o.label);
  const input = node('input');
  input.type = 'file';
  input.accept = o.accept;
  input.disabled = !tools.editable || !!state?.cancel;
  input.dataset.moduleField = `${o.key}-file`;
  input.dataset.editorLocal = '';
  label.append(input);
  const note = node('p', state?.error ?? '', 'sb-field-error');
  note.setAttribute('role', 'alert');
  note.dataset.mediaError = o.key;
  if (o.key === 'audio') note.dataset.audioError = '';
  note.hidden = !state?.error;
  const start = button(o.button, () => {
    const file = input.files?.[0];
    const fail = (message: string) => { note.textContent = message; note.hidden = false; };
    if (!file) return fail(o.choose);
    if (file.size > o.maxMB * 1024 * 1024) return fail(o.tooBig);
    const upload = editorBus.draft?.media;
    if (!upload) return fail('Uploading is not available on this page.');
    const mine: Sending = { percent: 0 };
    sending.set(slot, mine);
    const job = upload(o.kind, file, (percent) => {
      mine.percent = percent;
      for (const bar of document.querySelectorAll<HTMLProgressElement>(`[data-media-progress="${CSS.escape(slot)}"]`)) bar.value = percent;
    });
    mine.cancel = job.cancel;
    tools.redraw();
    void job.done.then((answer) => {
      if (sending.get(slot) !== mine) return;
      if ('error' in answer) {
        sending.set(slot, { percent: 0, error: answer.error });
        tools.announce(answer.error);
      } else {
        sending.delete(slot);
        tools.announce(tools.attach(block.id, o.done(answer)) ? o.added : o.gone);
      }
      tools.redraw();
    });
  });
  start.dataset.moduleField = `${o.key}-upload`;
  start.disabled = !tools.editable || !!state?.cancel;
  parent.append(label, start, note);
  if (state?.cancel) {
    const bar = node('progress');
    bar.max = 100;
    bar.value = state.percent;
    bar.dataset.mediaProgress = slot;
    if (o.key === 'audio') bar.dataset.audioProgress = block.id;
    bar.setAttribute('aria-label', 'Upload progress');
    const cancel = button('Cancel upload', () => { state.cancel?.(); });
    cancel.dataset.moduleField = `${o.key}-cancel`;
    parent.append(bar, cancel);
  }
}

/** A tick box of a module's settings. */
export function checkField(parent: HTMLElement, block: StoryBlock, tools: MediaTools, key: 'top' | 'wide' | 'loop', text: string): void {
  const row = tools.node('label', text, 'ed-check');
  const box = tools.node('input');
  box.type = 'checkbox';
  box.checked = !!block[key];
  box.disabled = !tools.editable;
  box.dataset.moduleField = key;
  box.style.cssText = 'width:22px;height:22px;min-height:0;margin:0;flex:none';
  box.addEventListener('change', () => tools.update(block, key, box.checked || undefined, true));
  row.prepend(box);
  parent.append(row);
}
