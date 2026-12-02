import { type BlockInput, type BlockView, BlockViewSchema, WIDGET_BLOCK_KINDS } from "../blocks/schema";
import type { CapabilityActionCallReview } from "../contracts/capabilities";
import { LegacyCapabilityReviewContentSchema } from "./legacy-review-schema";
import { boundReviewView } from "./reviews";

/** JSON-in-text preserves NUL and lone surrogates through Postgres JSONB. Never convert before hashing. */
export const serializeReviewSnapshot = (review: unknown): string => {
  if (!review || typeof review !== "object") return JSON.stringify(review);
  const copy: Record<string, unknown> = { ...review };
  if (copy.view && "sentence" in copy)
    copy._boundViewBytes = Buffer.byteLength(JSON.stringify(boundReviewView(copy as CapabilityActionCallReview)));
  for (const key of ["content", "view"] as const)
    if (key in copy && copy[key] !== undefined) Object.assign(copy, { [key]: JSON.stringify(copy[key]) });
  return JSON.stringify(copy);
};
export const parseStoredReviewContent = (value: unknown) => {
  try {
    return LegacyCapabilityReviewContentSchema.safeParse(typeof value === "string" ? JSON.parse(value) : value);
  } catch {
    return LegacyCapabilityReviewContentSchema.safeParse(null);
  }
};
const reviewable = (blocks: readonly BlockInput[]): boolean =>
  blocks.every((block) => !WIDGET_BLOCK_KINDS.has(block.kind) && (block.kind !== "Section" || reviewable(block.children)));
/** The stored view under today's approval rules, or `null` when it may not stand in an approval any more. */
const storedView = (value: unknown): BlockView | null => {
  let view = value;
  try {
    if (typeof value === "string") view = JSON.parse(value);
  } catch {
    return null;
  }
  const parsed = BlockViewSchema.safeParse(view);
  return parsed.success && reviewable(parsed.data.blocks) ? parsed.data : null;
};
const holdsView = (review: unknown): review is Record<string, unknown> =>
  !!review && typeof review === "object" && "view" in review && review.view !== undefined;
/** Whether a recorded review has a view that cannot be shown any more: nobody approves it, its Action asks again. */
export const reviewNeedsRenewal = (review: unknown): boolean => holdsView(review) && storedView(review.view) === null;

/** What stands in place of such a view. Presentation only: the stored row and its digests stay as they are. */
const renewalView = (locale: unknown): BlockView => {
  const de = typeof locale === "string" && locale.startsWith("de");
  return {
    version: 1,
    blocks: [
      {
        kind: "Notice",
        tone: "warning",
        title: de ? "Muss neu geprüft werden" : "Needs a new review",
        text: de
          ? "Dieser Vorschlag lässt sich nicht mehr vollständig anzeigen. Lehne ihn ab und lass ihn neu vorschlagen."
          : "This proposal can no longer be shown in full. Decline it and ask for a new one.",
      },
    ],
  };
};
export const restoreReviewSnapshot = (review: unknown): unknown => {
  if (!review || typeof review !== "object") return review;
  const copy: Record<string, unknown> = { ...review };
  delete copy._boundViewBytes;
  if ("content" in copy) {
    const parsed = parseStoredReviewContent(copy.content);
    copy.content = parsed.success ? parsed.data : null;
  }
  if (holdsView(review)) {
    const view = storedView(review.view);
    copy.view = view ?? renewalView(copy.locale);
    if (!view) {
      // Nothing of the old view remains to edit, and no place takes the notice for the whole proposal.
      delete copy.draft;
      copy.incomplete = true;
    }
  }
  return copy;
};
