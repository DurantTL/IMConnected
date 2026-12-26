declare namespace App {
  interface Locals {
    /** Set by src/middleware.ts on /admin* and /api/admin/* only. */
    user?: import('./lib/auth/session').SessionUser;
    session?: import('./lib/auth/session').Session;
    /** The color theme of this render (issue #196): the saved one, or the staged one in the administrator preview. */
    appearance?: import('./lib/themes').Appearance;
    /** Set by the middleware while someone sees the dashboard as a role (issue #245): then `user` holds only what both hold. */
    viewAs?: { roleName: string; sections: string[] };
    /** Set only by /admin/appearance/preview: Base shows the "Preview: not saved" banner and noindex. */
    appearancePreview?: boolean;
    /** The styles of a card that links to its group were already sent on this page (issue #268). */
    groupCardCss?: boolean;
  }
}
