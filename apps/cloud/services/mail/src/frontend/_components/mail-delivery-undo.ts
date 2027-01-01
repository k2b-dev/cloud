import { onCleanup, onMount } from "solid-js";
import { apiClient } from "../../api/client";
import { endedBy, readApiError } from "./api-response";

/** How long a step that the person waits for may go without an answer of the server before Mail says so. */
export const ANSWER_MS = 10_000;

/** Where a person writes: a text field, the text of a draft, or anywhere in the reply box. */
const WRITING_PLACE =
  "input:not([type=radio],[type=checkbox],[type=button]), textarea, [contenteditable=true], [data-mail-reply-box], .mail-reply-modes";

let turns = 0;
/** The person turns to writing: they chose how to answer, or pressed a key or tapped where text goes. */
export const turnToWriting = () => {
  turns += 1;
};
/** Notices on this page when the person turns to writing. */
export const watchWriting = () =>
  onMount(() => {
    const noticed = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(WRITING_PLACE)) turnToWriting();
    };
    const kinds = ["click", "keydown", "input"] as const;
    for (const kind of kinds) document.addEventListener(kind, noticed, true);
    onCleanup(() => {
      for (const kind of kinds) document.removeEventListener(kind, noticed, true);
    });
  });

/**
 * Takes a send back, so its draft can be edited again. `writing` says whether the person turned to writing while the
 * answer was on its way: then the draft that comes back must not take the caret or the open editor from them.
 */
export const takeDeliveryBack = async (options: {
  mailboxId: string;
  submissionId: string;
  failed: string;
  unanswered: string;
}): Promise<{ draftId: string; writing: boolean }> => {
  const before = turns;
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
  return { draftId, writing: turns !== before };
};
