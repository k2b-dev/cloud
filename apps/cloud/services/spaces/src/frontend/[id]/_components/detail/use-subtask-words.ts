import { useToast } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import { sendPastPage } from "../../../lib/send-past-page";
import { useSpaceMessages } from "../../messages";
import { invalidateSpacesData } from "../workspace/workspace-events";
import type { ItemDrafts, LeftText } from "./item-drafts";

/** New words for a subtask, with all that a save needs once its item is closed. */
export type SubtaskWords = LeftText & { entryId: string; text: string };

/** Saves the words of a subtask, and reports a failure when the subtask itself is no longer there to show it. */
export const useSubtaskWords = (drafts: ItemDrafts) => {
  const t = useSpaceMessages();
  const toast = useToast();
  const send = async (words: SubtaskWords) => {
    const json = { label: words.text };
    const param = { id: words.spaceId, itemId: words.itemId, entryId: words.entryId };
    const response = await drafts.send(`subtask:${words.entryId}`, words, () =>
      sendPastPage(json, (init) => apiClient[":id"].items[":itemId"].checklist[":entryId"].$patch({ param, json }, { init })),
    );
    if (!response.ok) throw new Error(await readResponseError(response, t.checklistUpdateFailed));
    return response.json();
  };
  /** The toast holds the words from here on, and "Try again" sends them. */
  const tell = (words: SubtaskWords, message: string): void => {
    drafts.settled(`subtask:${words.entryId}`, words.text);
    toast(t.subtaskNotSaved({ label: words.text, title: words.itemTitle, message }), {
      status: "bad",
      keep: true,
      retry: () => sendOrTell(words),
    });
  };
  const sendOrTell = (words: SubtaskWords) =>
    send(words).then(
      () => invalidateSpacesData().catch(() => undefined),
      (error: Error) => tell(words, error.message),
    );
  /** The last words of each subtask that wait for a change before them. */
  const waiting = new Map<string, SubtaskWords>();
  let pagesLeft = 0;
  const leavePage = () => {
    pagesLeft++;
    for (const words of waiting.values()) void sendOrTell(words);
    waiting.clear();
  };
  /**
   * Words whose turn comes after an earlier change of their subtask. When the page goes first, they are sent at once,
   * also when their item is closed by then. Call the answer at their turn: it says whether they are still to be sent.
   */
  const wait = (words: SubtaskWords) => {
    const page = pagesLeft;
    waiting.set(words.entryId, words);
    drafts.keep(`subtask:${words.entryId}`, words, Date.now());
    window.addEventListener("pagehide", leavePage);
    return () => {
      if (waiting.get(words.entryId) === words) waiting.delete(words.entryId);
      if (!waiting.size) window.removeEventListener("pagehide", leavePage);
      return page === pagesLeft;
    };
  };
  return { send, tell, sendOrTell, wait };
};
