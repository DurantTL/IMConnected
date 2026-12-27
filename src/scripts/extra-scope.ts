// The "How far" menu of an extra permission on /admin/editors offers only the reaches the chosen permission has. Without
// JavaScript the permission's name says them, and the save checks.
for (const perm of document.querySelectorAll<HTMLSelectElement>('select[id^="x-perm-"]')) {
  const scope = document.getElementById(perm.id.replace('x-perm-', 'x-scope-')) as HTMLSelectElement | null;
  if (!scope) continue;
  const fit = () => {
    const only = perm.selectedOptions[0]?.dataset.scopes?.split(' ');
    for (const o of scope.options) o.disabled = o.hidden = !!only && !!o.value && !only.includes(o.value);
    if (scope.selectedOptions[0]?.disabled) scope.value = '';
  };
  perm.addEventListener('change', fit);
  fit();
}
