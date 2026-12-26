// robots.txt and the one site-wide choice in it (issue #264): which AI crawlers are asked to stay away. Pure and
// import-free. The names are the makers' own, checked against their documentation in December 2026; a new one is added
// here and nowhere else. Fetchers that open a page because a person asked for it (ChatGPT-User, Claude-User,
// Perplexity-User and the like) are in neither list: several say they may not follow robots.txt.

export interface Crawler { name: string; maker: string; note: string }

/** Collect pages that may be used to train AI. Blocking them does not take the site out of search results. */
export const TRAINING_CRAWLERS: Crawler[] = [
  { name: 'GPTBot', maker: 'OpenAI', note: 'training its models' },
  { name: 'ClaudeBot', maker: 'Anthropic', note: 'training its models' },
  { name: 'Google-Extended', maker: 'Google', note: 'training Gemini; Google Search is not affected' },
  { name: 'Applebot-Extended', maker: 'Apple', note: 'training its models; Apple search is not affected' },
  { name: 'meta-externalagent', maker: 'Meta', note: 'training its models and improving its products' },
  { name: 'Amazonbot', maker: 'Amazon', note: 'improving its products, which may include training' },
  { name: 'CCBot', maker: 'Common Crawl', note: 'a public copy of the web that AI is often trained on' },
];
/** Let people find the site in AI search answers. */
export const AI_SEARCH_CRAWLERS: Crawler[] = [
  { name: 'OAI-SearchBot', maker: 'OpenAI', note: 'ChatGPT search' },
  { name: 'Claude-SearchBot', maker: 'Anthropic', note: 'search in Claude' },
  { name: 'PerplexityBot', maker: 'Perplexity', note: 'Perplexity search' },
  { name: 'meta-webindexer', maker: 'Meta', note: 'Meta AI search' },
  { name: 'Amzn-SearchBot', maker: 'Amazon', note: 'Alexa and Amazon search' },
];

export interface RobotsChoice { training: boolean; aiSearch: boolean }
/** Both allowed: what the site did before it had a robots.txt. */
export const DEFAULT_ROBOTS: RobotsChoice = { training: true, aiSearch: true };

export function readRobotsChoice(raw: string | null | undefined): RobotsChoice {
  try {
    const v = JSON.parse(raw || '{}') as Record<string, unknown>;
    return { training: v.training !== false, aiSearch: v.aiSearch !== false };
  } catch {
    return DEFAULT_ROBOTS;
  }
}

export function robotsTxt(choice: RobotsChoice, sitemaps: string[]): string {
  const blocked = [...(choice.training ? [] : TRAINING_CRAWLERS), ...(choice.aiSearch ? [] : AI_SEARCH_CRAWLERS)];
  const groups = blocked.length ? [[...blocked.map((c) => `User-agent: ${c.name}`), 'Disallow: /'].join('\n')] : [];
  const all = [['User-agent: *', 'Disallow:'].join('\n'), ...groups, sitemaps.map((s) => `Sitemap: ${s}`).join('\n')];
  return `${all.filter(Boolean).join('\n\n')}\n`;
}
