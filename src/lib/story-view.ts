// What a story page needs, for /stories/<slug>/ and the administrator's theme preview (issue #196).
import { getPublicStories, getPublicStory, renderStoryContent } from './public-stories';
import { relatedStories } from './related';
import { startsWithPlainLetter } from './story-design';
import { visibleAuthor } from './authors';

/** null when the slug is unknown or not live. Throws StoriesUnavailable when the stories can't be read. */
export async function loadStoryView(slug: string) {
  const story = await getPublicStory(slug);
  if (!story) return null;
  const all = await getPublicStories();
  const author = story.data.authorPage ? visibleAuthor(story.data.authorPage) ?? undefined : undefined;
  const { related, tagged } = relatedStories(story, all);
  const { html, used, usedPhotoIndices, audioTop, videoTop } = await renderStoryContent(story);
  return { story, related, tagged, author, html, used, usedPhotoIndices, audioTop, videoTop, dropCapFits: startsWithPlainLetter(html) };
}
