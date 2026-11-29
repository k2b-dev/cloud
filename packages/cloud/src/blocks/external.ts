/**
 * The host of a link that leaves Cloud, or `undefined` for a Cloud path. Only `https:` addresses leave Cloud in a view
 * (`validateBlockLink`). A view's text may come from a model or an app, so a link that leaves Cloud always names where
 * it goes, on screen and in its accessible name, and never passes as one of Cloud's own.
 */
export const externalHost = (href: string): string | undefined => {
  if (!href.startsWith("https://")) return undefined;
  try {
    return new URL(href).hostname || undefined;
  } catch {
    return undefined;
  }
};
