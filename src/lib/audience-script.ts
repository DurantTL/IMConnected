// Visitor numbers (issue #279): the one small script a public page carries while the feature is on. It sets no cookie and
// keeps nothing in the browser. After a page has been in front of someone for a second it says which page, and for an
// arrival the other site's host name and any campaign tags. It says nothing for a browser that asks not to be followed
// (Do Not Track, Global Privacy Control), a driven browser, a frame, or a page only loaded ahead of time. A reload, Back or
// Forward and a restored tab are page views but never a second arrival (`back`).
export const COUNT_SCRIPT = `(function(){var n=navigator,d=document,t,done,e=performance.getEntriesByType('navigation')[0],back=d.wasDiscarded||e&&!/^(nav|pre)/.test(e.type);
if(n.doNotTrack==='1'||n.globalPrivacyControl||n.webdriver||self!==top)return;
function send(){done=1;var o={p:location.pathname},q=new URLSearchParams(location.search);
if(!back){o.r='';try{var u=new URL(d.referrer);if(/^https?:$/.test(u.protocol))o.r=u.hostname}catch(e){}
['source','medium','campaign'].forEach(function(k){var v=q.get('utm_'+k);if(v)o[k]=v.slice(0,100)})}
fetch('/api/count',{method:'POST',body:JSON.stringify(o),keepalive:true,referrerPolicy:'origin'}).catch(function(){})}
function arm(){clearTimeout(t);if(!done&&!d.prerendering&&d.visibilityState==='visible')t=setTimeout(send,1000)}
d.addEventListener('visibilitychange',arm);d.addEventListener('prerenderingchange',arm);
addEventListener('pageshow',function(e){if(e.persisted){done=0;back=1;arm()}});arm()})();`.replace(/\n/g, '');

/** The script added to a page built ahead of time, which is made without it. */
export function stampCounting(html: string): string {
  const at = html.lastIndexOf('</body>');
  return at < 0 ? html : `${html.slice(0, at)}<script>${COUNT_SCRIPT}</script>${html.slice(at)}`;
}
