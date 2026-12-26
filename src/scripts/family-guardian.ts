// "I am a parent or guardian" becomes required as soon as the notice is about someone under 18 (issue #270), so the browser
// asks for it. The server checks the same without this.
const form = document.querySelector<HTMLFormElement>('form[data-family-kind]');
const box = (name: string) => form?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
const guardian = box('guardian'), minor = box('minor');
if (form && guardian && minor) {
  const age = form.dataset.familyKind === 'birthday' ? box('years') : null;
  const sync = () => { guardian.required = minor.checked || (!!age && /^\s*\d+\s*$/.test(age.value) && Number(age.value) < 18); };
  form.addEventListener('input', sync);
  window.addEventListener('pageshow', sync); // a page the browser kept comes back with its ticks
  sync();
}
export {};
