import { importOnDemand } from "../../browser/reload";
import type { AiChatMessageDialogs } from "./message-actions";

const load = () => importOnDemand(() => import("./message-dialogs-v2"));

/** A second press while the code loads opens no second dialog above the first. */
let openingEdit = false;

/** Cloud's v2 dialogs of a message's actions; their code loads with the first press, so no chat's first frame carries it. */
export const messageDialogsV2: AiChatMessageDialogs = {
  feedback: (input) => void load().then((module) => module?.messageDialogsV2.feedback(input)),
  messageInfo: (input) => void load().then((module) => module?.messageDialogsV2.messageInfo(input)),
  editAndRetry: (input) => {
    if (openingEdit) return;
    openingEdit = true;
    void load().then((module) => {
      openingEdit = false;
      module?.messageDialogsV2.editAndRetry(input);
    });
  },
  fork: (input) => void load().then((module) => module?.messageDialogsV2.fork(input)),
};
