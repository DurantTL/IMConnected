// The Website screen's Colors tab (#351): draws the home page in the chosen theme with the appearance preview.
import { websiteFrame } from './website-frame';

const form = document.querySelector<HTMLFormElement>('form.ws-colors');
if (form) {
  const picture = websiteFrame(form, { url: '/admin/appearance/preview', body: (data) => data.set('page', 'home') });
  form.addEventListener('change', () => picture.later(50));
}
