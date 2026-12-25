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
  const send = (words: SubtaskWords) =>
    drafts.send(`subtask:${words.entryId}`, words, async () => {
      const json = { label: words.text };
      const param = { id: words.spaceId, itemId: words.itemId, entryId: words.entryId };
      const response = await sendPastPage(json, (init) =>
        apiClient[":id"].items[":itemId"].checklist[":entryId"].$patch({ param, json }, { init }),
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.checklistUpdateFailed));
      return response.json();
    });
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
  return { send, tell, sendOrTell };
};
