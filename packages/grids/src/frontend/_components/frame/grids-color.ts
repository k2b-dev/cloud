/**
 * The colour of Grids (its `accent` in `src/config.ts`): a base without a colour of its own shows its sign in it, and
 * the colour picker starts there. A page reads the app's colour as its token; this value is for a picker's swatch.
 * It imports nothing, so the settings can read it without reaching back into the frame (rule `cycles`).
 */
export const GRIDS_COLOR = "#008f4c";
