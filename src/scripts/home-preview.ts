/**
 * The small picture of the public home page on the new dashboard Home (#350). The page is read as a
 * visitor gets it (no cookies) and every script is taken out before it is shown, so nothing runs,
 * no visit is counted and the browser has no blocked script to report. The frame's sandbox also
 * forbids scripts; without this script the frame stays empty and "View site" is beside it.
 */
const frame = document.querySelector<HTMLIFrameElement>('iframe[data-home-preview]');
if (frame) {
  fetch(frame.dataset.homePreview!, { credentials: 'omit' })
    .then((res) => (res.ok ? res.text() : ''))
    .then((html) => {
      if (!html) return;
      const page = new DOMParser().parseFromString(html, 'text/html');
      page.querySelectorAll('script, link[rel="modulepreload"], link[as="script"], iframe, object, embed, meta[http-equiv]').forEach((el) => el.remove());
      for (const el of page.querySelectorAll('*')) for (const { name } of [...el.attributes]) if (name.startsWith('on')) el.removeAttribute(name);
      frame.srcdoc = `<!DOCTYPE html>${page.documentElement.outerHTML}`;
    })
    .catch(() => {});
}
