import type { PublicField as Field } from "../../../api/public-dto";
import type { ChoiceTone } from "../records-view/record-cell-format";

/**
 * A value of the record as its page reads it at a glance: a state as dot and word, a person with a face, a linked
 * record with its face and way there, a code in mono to copy, a person's own words as a quote, plain text, or
 * `full` where Grids shows the value as it shows it everywhere (`FieldValue`).
 */
export type Glance =
  | { kind: "none" }
  | { kind: "state"; label: string; tone: ChoiceTone }
  | { kind: "person"; name: string; image?: string }
  | { kind: "link"; name: string; href?: string }
  | { kind: "code"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "text"; text: string }
  | { kind: "full" };

/** One of the four facts under a record's name in its head: the field, its value, and how near a due day is. */
export type ObjectHeadFact = { field: Field; label: string; glance: Glance; hint?: string };

/** The record's one problem in its head, with its way out. */
export type ObjectHeadProblem = {
  tone: "warn" | "bad";
  title: string;
  text?: string;
  action?: { label: string; icon?: string; busy?: boolean; disabled?: boolean; onClick: () => void };
};
