// "Link existing stories" for author profiles (issue #184): stories whose typed author is one of the profile's names.
import { authorNames, getAuthor, listAuthors, type Author } from './authors';
import { profileLinks } from './profile-links';

export const authorLinks = profileLinks<Author>({ kind: 'author', column: 'author_id', field: 'author', permission: 'author.link', audit: 'author', get: getAuthor, list: listAuthors, names: authorNames });
