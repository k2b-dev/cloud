import type { LumaErrorCode } from "../error";
import type { EditorMessages } from "./messages";

/** `unknown` is everything that is no known failure of the package: a mistake in the editor itself. */
export type FailureCode = LumaErrorCode | "unknown";

const opening = {
  "not-a-picture": "notAPicture",
  unsupported: "unsupported",
  damaged: "damaged",
  unreadable: "unreadable",
  "too-large": "tooLargeToOpen",
  "cannot-encode": "cannotEncode",
  "invalid-state": "invalidState",
  "font-missing": "fontMissing",
  unknown: "unknown",
} as const satisfies Record<FailureCode, keyof EditorMessages>;

/** What a person reads when a photo cannot be opened. */
export const openingText = (t: EditorMessages, code: FailureCode): string => t[opening[code]];
/** What a person reads when the picture cannot be made. */
export const savingText = (t: EditorMessages, code: FailureCode): string => (code === "too-large" ? t.saveTooLarge : t[opening[code]]);
