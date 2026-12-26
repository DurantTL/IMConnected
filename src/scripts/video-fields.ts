// The settings of an uploaded clip (issue #258): the file, title, caption, credit, poster, captions, transcript and how it is
// shown. A poster can be one of the story's photos or a frame picked from the video here, which goes through the ordinary
// photo upload.
import { editorBus, type BuilderPhoto } from './editor-bus';
import { checkField, uploadControl, type MediaTools } from './media-fields';
import { AUDIO_TEXT, VIDEO_TEXT, type StoryBlock } from '../lib/story-blocks';
import { CAPTION_EXTENSIONS, VIDEO_EXTENSIONS, VIDEO_LIMITS } from '../lib/video-limits';
import { audioLength, audioSize } from '../lib/audio-limits';

/** Said by both ways of adding a video. */
export const LONG_VIDEO = 'For anything longer than a few minutes, put it on YouTube or Vimeo and add the link: it plays better and keeps the site quick.';

export function videoFields(parent: HTMLElement, block: StoryBlock, tools: MediaTools, photos: BuilderPhoto[]): void {
  const { node, button } = tools;
  const draft = document.querySelector<HTMLElement>('.editor-studio')?.dataset.draft ?? '';
  const src = (file: string) => `/api/admin/drafts/${draft}/video?file=${file}`;
  const focusOn = (field: string) => document.querySelector<HTMLElement>(`[data-module-field="${field}"]`)?.focus();
  if (block.file) {
    const player = node('video');
    player.controls = true;
    player.playsInline = true;
    player.preload = 'metadata';
    player.src = src(block.file);
    player.setAttribute('aria-label', block.label || 'Uploaded video');
    player.style.cssText = 'display:block;width:100%;max-height:50vh;margin:0 0 8px';
    const facts = [block.seconds ? audioLength(block.seconds) : '', block.bytes ? audioSize(block.bytes) : ''].filter(Boolean).join(' · ');
    const note = node('p', '', 'sb-field-error');
    note.setAttribute('role', 'alert');
    note.hidden = true;
    const frame = button('Use this frame as the poster', () => {
      const fail = (message: string) => { note.textContent = message; note.hidden = false; frame.disabled = false; };
      if (player.readyState < 2 || !player.videoWidth) return fail('Play the video, or move to the moment you want, then press the button again.');
      const scale = Math.min(1, 1920 / player.videoWidth);
      const canvas = node('canvas');
      canvas.width = Math.round(player.videoWidth * scale);
      canvas.height = Math.round(player.videoHeight * scale);
      canvas.getContext('2d')!.drawImage(player, 0, 0, canvas.width, canvas.height);
      note.hidden = true;
      frame.disabled = true;
      canvas.toBlob(async (blob) => {
        const upload = editorBus.draft?.upload;
        if (!blob || !upload) return fail('That frame could not be taken. Choose one of the story’s photos instead.');
        const answer = await upload([new File([blob], 'poster.jpg', { type: 'image/jpeg' })]);
        if ('error' in answer) return fail(answer.error);
        if (answer.added[0]) tools.attach(block.id, { photoId: answer.added[0].id, url: undefined, photoIndex: undefined });
        tools.announce('The frame was added to the story’s photos and is now the poster.');
        tools.redraw();
      }, 'image/jpeg', 0.9);
    });
    frame.dataset.moduleField = 'video-frame';
    frame.disabled = !tools.editable;
    frame.hidden = !!block.top;
    const remove = button('Remove video', () => {
      tools.attach(block.id, { file: undefined, seconds: undefined, bytes: undefined, vw: undefined, vh: undefined });
      tools.announce('Video removed. Use Undo module change to restore it.');
      tools.redraw();
      focusOn('video-file');
    });
    remove.dataset.moduleField = 'video-remove';
    remove.disabled = !tools.editable;
    parent.append(node('p', `Uploaded video${facts ? `: ${facts}` : ''}`, 'admin-note'), player, frame, note, remove);
  } else {
    uploadControl(parent, block, tools, {
      kind: 'video', key: 'video', label: `Video (MP4, H.264, up to ${VIDEO_LIMITS.fileMB} MB)`, accept: VIDEO_EXTENSIONS, maxMB: VIDEO_LIMITS.fileMB,
      tooBig: `A video can be up to ${VIDEO_LIMITS.fileMB} MB. Put a longer one on YouTube or Vimeo and add the link.`, choose: 'Choose a video first.', button: 'Upload video',
      done: (answer) => ({ file: answer.file, seconds: answer.seconds, bytes: answer.bytes, vw: answer.width, vh: answer.height }),
      added: 'Video uploaded and added.', gone: 'The module was removed while the video uploaded, so it was not added.',
    });
    parent.append(node('p', LONG_VIDEO, 'admin-note'));
  }
  tools.plainField(parent, 'Title', block.label || '', VIDEO_TEXT.title, (v) => tools.update(block, 'label', v), false, 'label', 'What readers will see…');
  tools.plainField(parent, 'Caption (optional)', block.caption || '', VIDEO_TEXT.caption, (v) => tools.update(block, 'caption', v), false, 'caption', 'Who, where, when…');
  tools.plainField(parent, 'Video credit (optional)', block.credit || '', VIDEO_TEXT.credit, (v) => tools.update(block, 'credit', v), false, 'credit', 'Who filmed it…');
  if (block.top) parent.append(node('p', 'The story’s main photo is the picture shown before the video plays, and stays the picture in lists and when shared.', 'admin-note'));
  else {
    const label = node('label', 'Poster picture (shown before it plays)');
    const select = node('select');
    select.dataset.moduleField = 'photoId';
    select.disabled = !tools.editable;
    const none = node('option', 'No poster');
    none.value = '';
    select.append(none);
    for (const [i, photo] of photos.entries()) { if (!photo.src) continue; const option = node('option', `${i + 1}. ${photo.alt || 'Photo'}`); option.value = String(photo.id); option.selected = photo.id === block.photoId; select.append(option); }
    select.addEventListener('change', () => { tools.update(block, 'photoId', select.value ? Number(select.value) : undefined, true); tools.redraw(); focusOn('photoId'); });
    label.append(select);
    parent.append(label, node('p', 'A poster chosen here is shown on the video instead of with the other photos.', 'admin-note'));
  }
  if (block.captions) {
    const link = node('a', 'Read the captions file');
    link.href = src(block.captions);
    link.target = '_blank';
    link.rel = 'noopener';
    const remove = button('Remove captions', () => { tools.attach(block.id, { captions: undefined }); tools.announce('Captions removed.'); tools.redraw(); focusOn('captions-file'); });
    remove.dataset.moduleField = 'captions-remove';
    remove.disabled = !tools.editable;
    parent.append(node('p', 'Captions added.', 'admin-note'), link, remove);
  } else {
    uploadControl(parent, block, tools, {
      kind: 'captions', key: 'captions', label: 'Captions file (VTT or SRT)', accept: CAPTION_EXTENSIONS, maxMB: VIDEO_LIMITS.captionsKB / 1024,
      tooBig: `A captions file can be up to ${VIDEO_LIMITS.captionsKB} KB.`, choose: 'Choose a captions file first.', button: 'Upload captions',
      done: (answer) => ({ captions: answer.captions }), added: 'Captions added.', gone: 'The module was removed while the captions uploaded.',
    });
    parent.append(node('p', 'Please add captions if anyone speaks: readers who can’t hear, or have the sound off, read them.', 'admin-note'));
  }
  tools.plainField(parent, 'Transcript', block.transcript || '', AUDIO_TEXT.transcript, (v) => tools.update(block, 'transcript', v), true, 'transcript', 'The words of the video, as plain text…');
  parent.append(node('p', 'Readers can open the transcript under the player, and search finds it.', 'admin-note'));
  checkField(parent, block, tools, 'loop', 'Play silently in a loop');
  parent.append(node('p', 'For a short moving scene. It does not start by itself for readers who ask for less motion or to save data.', 'admin-note'));
  if (!tools.inSection) {
    checkField(parent, block, tools, 'wide', 'Wider than the text');
    checkField(parent, block, tools, 'top', 'Use instead of the main photo');
  }
}
