import { createContext, type JSX } from "solid-js";

// A module of its own, so a field knows the place of a suggestion without loading the group (suggestion.tsx).

/**
 * A value that software proposes for a field, such as one an assistant read from a receipt. It is plain data: the
 * field shows it and reports a press on "Übernehmen"; it never becomes the value by itself.
 */
export type FieldSuggestion =
  | { id: string; state: "loading"; source?: string }
  | { id: string; state: "error"; source?: string; onRetry?: () => void }
  | {
      /** Stable per suggestion and source revision, such as `"re-4471:v3:amount"`. */
      id: string;
      state: "ready";
      /** How the value reads, such as "128,40" or "Bürobedarf Nord": the empty control shows it in place of its value. */
      value: string;
      /** Only `high` takes part in "Alle übernehmen"; `low` says "unsicher" and waits for its own "Übernehmen". */
      confidence: "high" | "low";
      /** One sentence why the value is uncertain. */
      reason?: string;
      /** Who proposes the value, such as an assistant's name; the group's `source` when not set. */
      source?: string;
      /** Set by the owner once the field's value came from this suggestion. */
      accepted?: boolean;
    };

/** What a field hands its suggestion part. */
export type SuggestionField = {
  suggestion: () => FieldSuggestion | undefined;
  accept: ((id: string) => void) | undefined;
  /** Whether the control holds a value of its own. */
  filled: () => boolean;
  /** The control's id, which takes the focus after "Übernehmen". */
  control: string;
  /** The id of the field's label line, which names "Übernehmen". */
  label: string;
  /** The field's name in words, for what assistive technology hears. */
  name: () => string | undefined;
  /** The id of the description the control points at. */
  note: string;
  locked: () => boolean;
  invalid: () => boolean;
};

/** A field's suggestion: its view for the field's tint, and the status beside its name. */
export type SuggestionPart = {
  view: () => "none" | "loading" | "error" | "open" | "differs" | "accepted";
  low: () => boolean;
  status: JSX.Element;
};

/** Given by a `SuggestionGroup`: outside one a field ignores its suggestion and loads none of its code. */
export const SuggestionSlot = createContext<(field: SuggestionField) => SuggestionPart>();

/** The words an empty control shows in place of its value while its suggestion is open. */
export const openWords = (suggestion: FieldSuggestion | undefined) =>
  suggestion?.state === "ready" && !suggestion.accepted ? suggestion.value : undefined;
