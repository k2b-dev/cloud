import { createSignal, getOwner, onCleanup } from "solid-js";

/**
 * What the open note would lose if another one took its place now: words in one of its fields that nobody has sent, and
 * an answer that still goes into its text. Every field and dialog of a note says so here, and the editor asks only here
 * (`NoteEditor`), so it needs no list of them.
 */
const [reports, setReports] = createSignal<ReadonlySet<() => boolean>>(new Set());

/** `holds` may read signals. The report ends with the calling owner, or with the returned function. */
export const reportUnsent = (holds: () => boolean): (() => void) => {
  setReports((before) => new Set(before).add(holds));
  const end = () => {
    setReports((before) => new Set([...before].filter((other) => other !== holds)));
  };
  if (getOwner()) onCleanup(end);
  return end;
};

/** Reports `answer` until it is there: a dialog whose choice goes into the text, or a file on its way there. */
export const whileUnsent = async <T>(answer: Promise<T>): Promise<T> => {
  const end = reportUnsent(() => true);
  try {
    return await answer;
  } finally {
    end();
  }
};

/** Whether the open note holds anything unsent. Asks every report, so an effect follows each word in each field. */
export const holdsUnsent = (): boolean => [...reports()].filter((holds) => holds()).length > 0;
