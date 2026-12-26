// The audio module's settings (issue #257): upload with progress and Cancel, or a link, then title, caption, transcript and
// "show at the top". The upload only stores the file and answers its name, which goes into the module like any other change,
// so an answer lost on the way adds nothing twice: choosing Upload again gives the same name.
import { editorBus } from './editor-bus';
import { AUDIO_TEXT, type StoryBlock } from '../lib/story-blocks';
import { AUDIO_EXTENSIONS, AUDIO_LIMITS } from '../lib/audio-limits';

export interface AudioTools {
  editable: boolean;
  node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K];
  button(text: string, act: () => void, label?: string): HTMLButtonElement;
  plainField(parent: HTMLElement, label: string, value: string, limit: number, set: (v: string) => void, multiline: boolean, key: string, placeholder: string): void;
  update(block: StoryBlock, key: string, value: unknown, rerender?: boolean): void;
  /** Writes the finished upload into the module (by its id: it may have moved). False when the module is gone. */
  attach(id: string, file: string, seconds: number, bytes: number): boolean;
  detach(block: StoryBlock): void;
  redraw(): void;
  announce(message: string): void;
  inSection: boolean;
}

interface Sending { percent: number; cancel?: () => void; error?: string }
const sending = new Map<string, Sending>();

export function audioFields(parent: HTMLElement, block: StoryBlock, tools: AudioTools): void {
  const { node, button } = tools;
  const draft = document.querySelector<HTMLElement>('.editor-studio')?.dataset.draft ?? '';
  const state = sending.get(block.id);
  if (block.file) {
    const player = node('audio');
    player.controls = true;
    player.preload = 'none';
    player.src = `/api/admin/drafts/${draft}/audio?file=${block.file}`;
    player.setAttribute('aria-label', block.label || 'Uploaded recording');
    const facts = [block.seconds ? `${Math.max(1, Math.round(block.seconds / 60))} min` : '', block.bytes ? `${(block.bytes / 1024 / 1024).toFixed(1)} MB` : ''].filter(Boolean).join(' · ');
    const remove = button('Remove recording', () => { tools.detach(block); tools.announce('Recording removed. Use Undo module change to restore it.'); });
    remove.dataset.moduleField = 'audio-remove';
    remove.disabled = !tools.editable;
    parent.append(node('p', `Uploaded recording${facts ? `: ${facts}` : ''}`, 'admin-note'), player, remove);
  } else {
    const label = node('label', 'Recording (MP3 or M4A, up to 60 MB)');
    const input = node('input');
    input.type = 'file';
    input.accept = AUDIO_EXTENSIONS;
    input.disabled = !tools.editable || !!state?.cancel;
    input.dataset.moduleField = 'audio-file';
    input.dataset.editorLocal = '';
    label.append(input);
    const note = node('p', state?.error ?? '', 'sb-field-error');
    note.setAttribute('role', 'alert');
    note.dataset.audioError = '';
    note.hidden = !state?.error;
    const start = button('Upload recording', () => {
      const file = input.files?.[0];
      const fail = (message: string) => { note.textContent = message; note.hidden = false; };
      if (!file) return fail('Choose a recording first.');
      if (file.size > AUDIO_LIMITS.fileMB * 1024 * 1024) return fail(`A recording can be up to ${AUDIO_LIMITS.fileMB} MB.`);
      const upload = editorBus.draft?.audio;
      if (!upload) return fail('Uploading is not available on this page.');
      const mine: Sending = { percent: 0 };
      sending.set(block.id, mine);
      const job = upload(file, (percent) => {
        mine.percent = percent;
        for (const bar of document.querySelectorAll<HTMLProgressElement>(`[data-audio-progress="${CSS.escape(block.id)}"]`)) bar.value = percent;
      });
      mine.cancel = job.cancel;
      tools.redraw();
      void job.done.then((answer) => {
        if (sending.get(block.id) !== mine) return;
        if ('error' in answer) {
          sending.set(block.id, { percent: 0, error: answer.error });
          tools.announce(answer.error);
        } else {
          sending.delete(block.id);
          tools.announce(tools.attach(block.id, answer.file, answer.seconds, answer.bytes) ? 'Recording uploaded and added.' : 'The module was removed while the recording uploaded, so it was not added.');
        }
        tools.redraw();
      });
    });
    start.dataset.moduleField = 'audio-upload';
    start.disabled = !tools.editable || !!state?.cancel;
    parent.append(label, start, note);
    if (state?.cancel) {
      const bar = node('progress');
      bar.max = 100;
      bar.value = state.percent;
      bar.dataset.audioProgress = block.id;
      bar.setAttribute('aria-label', 'Upload progress');
      const cancel = button('Cancel upload', () => { state.cancel?.(); });
      cancel.dataset.moduleField = 'audio-cancel';
      parent.append(bar, cancel);
    }
    tools.plainField(parent, 'Or a link to an audio file (https://)', block.url || '', AUDIO_TEXT.link, (v) => tools.update(block, 'url', v.trim()), false, 'url', 'https://…');
  }
  tools.plainField(parent, 'Title', block.label || '', AUDIO_TEXT.title, (v) => tools.update(block, 'label', v), false, 'label', 'What readers will hear…');
  tools.plainField(parent, 'Caption (optional)', block.caption || '', AUDIO_TEXT.caption, (v) => tools.update(block, 'caption', v), false, 'caption', 'Who, where, when…');
  tools.plainField(parent, 'Transcript', block.transcript || '', AUDIO_TEXT.transcript, (v) => tools.update(block, 'transcript', v), true, 'transcript', 'The words of the recording, as plain text…');
  parent.append(node('p', 'Please add a transcript: readers who can’t hear, or can’t play sound just now, read it instead. Leave a blank line between paragraphs.', 'admin-note'));
  if (!tools.inSection) {
    const top = node('label', 'Show at the top, under the headline', 'ed-check');
    const box = node('input');
    box.type = 'checkbox';
    box.checked = !!block.top;
    box.disabled = !tools.editable;
    box.dataset.moduleField = 'top';
    box.style.cssText = 'width:22px;height:22px;min-height:0;margin:0;flex:none';
    box.addEventListener('change', () => tools.update(block, 'top', box.checked || undefined, true));
    top.prepend(box);
    parent.append(top);
  }
}
