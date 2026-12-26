// Every word a module story holds, in order, for "Copy my text": nothing a person typed may be left behind.
const WORDS = /^(text|items|alt|by|cite|label|title|caption|attribution|heading|question|answer|url|transcript)$/;

export function moduleWords(blocks: unknown): string[] {
  const words: string[] = [];
  const walk = (node: unknown, key = '') => {
    if (typeof node === 'string') { if (WORDS.test(key) && node.trim()) words.push(node); }
    else if (Array.isArray(node)) node.forEach((child) => walk(child, key));
    else if (node && typeof node === 'object') for (const [k, child] of Object.entries(node)) walk(child, k);
  };
  walk(blocks);
  return words;
}
