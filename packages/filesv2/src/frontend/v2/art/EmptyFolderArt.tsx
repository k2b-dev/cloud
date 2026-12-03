/**
 * The picture of an empty folder: a folder with a page above it and an arrow into it (cloud-dev/files-v2-mockup v4,
 * image 11), drawn at 4:3 so it never looks stretched; its size comes from its place, its proportions never change.
 * Decoration only: the sentence beside it says what is the matter. Its colours are the page's tokens, so it follows
 * the light and the dark theme. One component, meant to move into a shared set of illustrations of `@k2b/ui`.
 */
export function EmptyFolderArt() {
  return (
    <svg class="fz-art" viewBox="0 0 132 100" aria-hidden="true" focusable="false">
      <path class="fz-art-back" d="M14 30a8 8 0 0 1 8-8h22l9 11h57a8 8 0 0 1 8 8v46a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8z" />
      <path class="fz-art-front" d="M14 46h104v41a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8z" />
      <rect class="fz-art-page" x="48" y="6" width="36" height="46" rx="4" />
      <path class="fz-art-lines" d="M55 17h22M55 25h22M55 33h14" />
      <path class="fz-art-arrow" d="M66 88V64m-10 10l10-10 10 10" />
    </svg>
  );
}
