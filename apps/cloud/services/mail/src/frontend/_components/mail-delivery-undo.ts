import { onCleanup, onMount } from "solid-js";
import { apiClient } from "../../api/client";
import { endedBy, readApiError } from "./api-response";

/** How long a step that the person waits for may go without an answer of the server before Mail says so. */
export const ANSWER_MS = 10_000;

/** Where a person writes: a text field, the text of a draft, or anywhere in the reply box. */
const WRITING_PLACE =
  "input:not([type=radio],[type=checkbox],[type=button]), textarea, [contenteditable=true], [data-mail-reply-box], .mail-reply-modes";

let turns = 0;
/** The person turns to writing: they chose how to answer, or did anything where text goes. */
export const turnToWriting = () => {
  turns += 1;
};
/**
 * Starts to watch at the press that asks the server for a draft. The answer tells whether the person has turned to writing
 * since: then the draft that it brings must not take the caret or the open editor from them.
 */
export const turnedSince = (): (() => boolean) => {
  const before = turns;
  return () => turns !== before;
};
/** Everything a person does in a place to write. The editor takes pasted and dropped text itself, without an `input`. */
const WRITING = ["mousedown", "click", "contextmenu", "keydown", "input", "cut", "paste", "drop"] as const;
/** Notices on this page when the person turns to writing. */
export const watchWriting = () =>
  onMount(() => {
    const noticed = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(WRITING_PLACE)) turnToWriting();
    };
    for (const kind of WRITING) document.addEventListener(kind, noticed, true);
    onCleanup(() => {
      for (const kind of WRITING) document.removeEventListener(kind, noticed, true);
    });
  });

/** Takes a send back, so its draft can be edited again; `written` says whether the person turned to writing meanwhile. */
export const takeDeliveryBack = async (options: {
  mailboxId: string;
  submissionId: string;
  failed: string;
  unanswered: string;
}): Promise<{ draftId: string; written: boolean }> => {
  const written = turnedSince();
  const response = await endedBy(
    AbortSignal.timeout(ANSWER_MS),
    apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"].cancel.$post({
      param: { mailboxId: options.mailboxId, scheduledSendId: options.submissionId },
      json: { disposition: "draft" },
    }),
  ).catch(() => {
    throw new Error(options.unanswered);
  });
  if (!response.ok) throw new Error(await readApiError(response, options.failed));
  const { draftId } = await response.json();
  return { draftId, written: written() };
};
