import { createContext, type JSX } from "solid-js";

// A module of its own, so a field knows the place of a suggestion without loading the group (suggestion.tsx).

/**
 * A value that software proposes for a field, such as one an assistant read from a receipt. It never becomes the
 * value by itself: "Übernehmen" writes it into the control the way a person's change does.
 */
export type FieldSuggestion =
  | { id: string; state: "loading"; source?: string }
  | { id: string; state: "error"; source?: string; onRetry?: () => void }
  | {
      /** Stable per suggestion and source revision, such as `"re-4471:v3:amount"`. */
      id: string;
      state: "ready";
      /** The control's value, as its `onInput` or `onChange` gives it: `"2026-11-26"` for a `DateInput`, an option's value for a `Select`. */
      value: string;
      /** How the value reads, when the control cannot name it itself, such as an option the `Select` does not list. */
      label?: string;
      /** Only `high` takes part in "Alle übernehmen"; `low` says "unsicher" and waits for its own "Übernehmen". */
      confidence: "high" | "low";
      /** One sentence why the value is uncertain. */
      reason?: string;
      /** Who proposes the value, such as an assistant's name; the group's `source` when not set. */
      source?: string;
      /** Set by the owner once the field's value came from this suggestion. */
      accepted?: boolean;
    };

/** What a control that holds one value tells its field, so a suggestion reads, compares and writes that value. */
export type FieldValue = {
  /** The control's value, `""` while it holds none. */
  value: () => string;
  /** Whether the control shows a value or words of the person's, also words it cannot read yet. */
  filled: () => boolean;
  /** How a value reads in the control, such as an option's words or a date in the person's form. */
  words: (value: string) => string | undefined;
  /** The control's own way to change its value, as a person's change goes; none while the owner keeps it fixed. */
  write: ((value: string) => void) | undefined;
  locked: () => boolean;
};

/** What a field hands its suggestion part. */
export type SuggestionField = {
  suggestion: () => FieldSuggestion | undefined;
  /** Tells the owner that the person took the suggestion over (`onSuggestionAccept`). */
  report: (id: string) => void;
  held: FieldValue;
  /** Puts the focus in the control, as a press on its label does. */
  focus: () => void;
  /** The id of the field's label line, which names "Übernehmen". */
  label: string;
  /** The field's name in words, for what assistive technology hears. */
  name: () => string | undefined;
  /** The id of the description the control points at. */
  note: string;
  invalid: () => boolean;
};

/** A field's suggestion: its view for the field's tint, and the status beside its name. */
export type SuggestionPart = {
  view: () => "none" | "loading" | "error" | "open" | "differs" | "matches" | "accepted";
  low: () => boolean;
  status: JSX.Element;
};

/** Given by a `SuggestionGroup`: outside one a field ignores its suggestion and loads none of its code. */
export const SuggestionSlot = createContext<(field: SuggestionField) => SuggestionPart>();

/** How a suggestion's value reads in its control. */
export const suggestedWords = (suggestion: Extract<FieldSuggestion, { state: "ready" }>, held: FieldValue) =>
  suggestion.label ?? held.words(suggestion.value) ?? suggestion.value;

/** The words an empty control shows in place of its value: its suggestion, until the control holds a value. */
export const openWords = (suggestion: FieldSuggestion | undefined, held: FieldValue | undefined) =>
  suggestion?.state === "ready" && held && !held.filled() ? suggestedWords(suggestion, held) : undefined;
