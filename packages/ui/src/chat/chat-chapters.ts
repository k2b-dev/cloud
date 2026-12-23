/** The distance between two marks in px. The marks' click areas have the same height, so they leave no gap. */
export const CHAPTER_PITCH = 10;

/** Fewer chapters than this need no marks: the reader sees them all by scrolling a little. */
export const MIN_CHAPTERS = 5;

/** Marks drawn beyond each end of the rail, so a fast scroll shows no gap. */
const OVERSCAN = 8;

/** Room kept between the current mark and the rail's end: the fade and one more mark stay visible. */
const REVEAL_EDGE = 3 * CHAPTER_PITCH;

/**
 * The rail in a reading area of `readingHeight` px: as high as its marks, at most half the area, in the middle.
 * `scrolls` says that more marks exist than fit.
 */
export const chapterRail = (count: number, readingHeight: number): { height: number; top: number; scrolls: boolean } => {
  const full = count * CHAPTER_PITCH;
  const height = Math.max(0, Math.min(full, Math.floor(readingHeight / 2)));
  return { height, top: Math.round((readingHeight - height) / 2), scrolls: full > height };
};

/** The marks to draw for a rail scrolled to `scrollTop`: `from` inclusive, `to` exclusive. */
export const chapterWindow = (count: number, scrollTop: number, height: number): { from: number; to: number } => ({
  from: Math.max(0, Math.min(count, Math.floor(scrollTop / CHAPTER_PITCH) - OVERSCAN)),
  to: Math.max(0, Math.min(count, Math.ceil((scrollTop + height) / CHAPTER_PITCH) + OVERSCAN)),
});

/** The mark under a point `y` px below the rail's top edge. Every point of the rail belongs to one mark. */
export const chapterAt = (count: number, scrollTop: number, y: number): number | undefined => {
  const index = Math.floor((scrollTop + y) / CHAPTER_PITCH);
  return index >= 0 && index < count ? index : undefined;
};

/** Where the rail scrolls so that mark `index` stands clear of its ends; unchanged when it already does. */
export const revealedScrollTop = (index: number, count: number, scrollTop: number, height: number): number => {
  const start = index * CHAPTER_PITCH;
  const end = start + CHAPTER_PITCH;
  const edge = Math.min(REVEAL_EDGE, Math.max(0, (height - CHAPTER_PITCH) / 2));
  const next = start - edge < scrollTop ? start - edge : end + edge > scrollTop + height ? end + edge - height : scrollTop;
  return Math.max(0, Math.min(count * CHAPTER_PITCH - height, next));
};

/** The mark a navigation key leads to, or `undefined` for another key. A page is one rail height. */
export const chapterForKey = (key: string, index: number, count: number, height: number): number | undefined => {
  const page = Math.max(1, Math.floor(height / CHAPTER_PITCH) - 1);
  const next =
    key === "ArrowUp"
      ? index - 1
      : key === "ArrowDown"
        ? index + 1
        : key === "PageUp"
          ? index - page
          : key === "PageDown"
            ? index + page
            : key === "Home"
              ? 0
              : key === "End"
                ? count - 1
                : undefined;
  return next === undefined ? undefined : Math.max(0, Math.min(count - 1, next));
};

/**
 * The chapter being read: the last one whose message has passed the reading line, a quarter below the top of the
 * reading area. `anchors` stand in reading order with their distance to the area's top edge.
 */
export const readingChapter = (anchors: readonly { id: string; top: number }[], readingHeight: number): string | undefined => {
  const line = Math.min(180, Math.max(72, readingHeight * 0.28));
  let current = anchors[0]?.id;
  for (const anchor of anchors) {
    if (anchor.top > line) break;
    current = anchor.id;
  }
  return current;
};
