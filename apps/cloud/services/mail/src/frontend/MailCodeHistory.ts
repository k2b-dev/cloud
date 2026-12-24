import type { AutomationLogItem } from "../contracts";

/** A run of a retired rule in the runs list. */
export type MailRetiredRun = {
  id: string;
  createdAt: string;
  name: string;
  state: string;
  /** The run's first failed step: its key and error text, shown under the run; null when no step failed. */
  failure: { key: string; error: string | null } | null;
};
/** The run the address opens: its steps in words (key, state, error text), never its source or payloads. */
export type MailRetiredRunOpen = Omit<MailRetiredRun, "failure"> & {
  steps: { key: string; state: string; error: string | null }[];
  /** All steps of the run; past the shown ones the rest is named as a count. */
  stepCount: number;
};

/** Serializable data of the step, read once on the server so reload and back show the same day, entry and run. */
export type MailCodeHistoryData = {
  codeHref: string;
  day: string;
  /** The address named a day that is not a date: today is shown and the day field says so. */
  dayInvalid: boolean;
  /** Today in UTC, the last day the field offers; read on the server so both renders agree. */
  today: string;
  /** The cursor of the log page shown, kept when an entry or run opens. */
  before: string | null;
  items: AutomationLogItem[];
  nextCursor: string | null;
  /** The entry the address names, shown below its row. */
  entry: string | null;
  /** The cursor of the runs page shown, kept when an entry or run opens. */
  runAfter: string | null;
  /** Null when the runs could not be read. */
  runs: { items: MailRetiredRun[]; nextCursor: string | null } | null;
  /** The reader lacks the export permission the runs require: the step shows no runs section at all. */
  runsForbidden: boolean;
  /** The run the address names with its steps, or the run that could not be read. */
  run: MailRetiredRunOpen | { id: string; failed: true } | null;
};

/** The parts of the address that make up the step's state, in the order the address shows them. */
export type HistoryState = { day: string; before?: string | null; entry?: string | null; runAfter?: string | null; run?: string | null };

/** The address of the step on the Code page with these parts of its state. */
export const mailCodeHistoryHref = (codeHref: string, state: HistoryState) => {
  const query = new URLSearchParams({ history: "1" });
  for (const [name, value] of Object.entries(state)) if (value) query.set(name, value);
  return `${codeHref}?${query}`;
};
