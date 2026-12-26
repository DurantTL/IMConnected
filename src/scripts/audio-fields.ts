// The audio module's settings (issue #257): upload with progress and Cancel, or a link, then title, caption, transcript and
// "show at the top".
import { checkField, uploadControl, type MediaTools } from './media-fields';
import { AUDIO_TEXT, type StoryBlock } from '../lib/story-blocks';
import { AUDIO_EXTENSIONS, AUDIO_LIMITS, audioLength, audioSize } from '../lib/audio-limits';

export function audioFields(parent: HTMLElement, block: StoryBlock, tools: MediaTools): void {
  const { node, button } = tools;
  const draft = document.querySelector<HTMLElement>('.editor-studio')?.dataset.draft ?? '';
  if (block.file) {
    const player = node('audio');
    player.controls = true;
    player.preload = 'none';
    player.src = `/api/admin/drafts/${draft}/audio?file=${block.file}`;
    player.setAttribute('aria-label', block.label || 'Uploaded recording');
    const facts = [block.seconds ? audioLength(block.seconds) : '', block.bytes ? audioSize(block.bytes) : ''].filter(Boolean).join(' · ');
    const remove = button('Remove recording', () => {
      tools.attach(block.id, { file: undefined, seconds: undefined, bytes: undefined });
      tools.announce('Recording removed. Use Undo module change to restore it.');
      tools.redraw();
      document.querySelector<HTMLElement>('[data-module-field="audio-file"]')?.focus();
    });
    remove.dataset.moduleField = 'audio-remove';
    remove.disabled = !tools.editable;
    parent.append(node('p', `Uploaded recording${facts ? `: ${facts}` : ''}`, 'admin-note'), player, remove);
  } else {
    uploadControl(parent, block, tools, {
      kind: 'audio', key: 'audio', label: 'Recording (MP3 or M4A, up to 60 MB)', accept: AUDIO_EXTENSIONS, maxMB: AUDIO_LIMITS.fileMB,
      tooBig: `A recording can be up to ${AUDIO_LIMITS.fileMB} MB.`, choose: 'Choose a recording first.', button: 'Upload recording',
      done: (answer) => ({ file: answer.file, seconds: answer.seconds, bytes: answer.bytes, url: '' }),
      added: 'Recording uploaded and added.', gone: 'The module was removed while the recording uploaded, so it was not added.',
    });
    tools.plainField(parent, 'Or a link to an audio file (https://)', block.url || '', AUDIO_TEXT.link, (v) => tools.update(block, 'url', v.trim()), false, 'url', 'https://…');
  }
  tools.plainField(parent, 'Title', block.label || '', AUDIO_TEXT.title, (v) => tools.update(block, 'label', v), false, 'label', 'What readers will hear…');
  tools.plainField(parent, 'Caption (optional)', block.caption || '', AUDIO_TEXT.caption, (v) => tools.update(block, 'caption', v), false, 'caption', 'Who, where, when…');
  tools.plainField(parent, 'Transcript', block.transcript || '', AUDIO_TEXT.transcript, (v) => tools.update(block, 'transcript', v), true, 'transcript', 'The words of the recording, as plain text…');
  parent.append(node('p', 'Please add a transcript: readers who can’t hear, or can’t play sound just now, read it instead. Leave a blank line between paragraphs.', 'admin-note'));
  if (!tools.inSection) checkField(parent, block, tools, 'top', 'Show at the top, under the headline');
}
