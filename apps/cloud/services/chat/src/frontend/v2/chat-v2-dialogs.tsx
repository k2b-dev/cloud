import { toast } from "@k2b/ui";
import { chatMessages } from "../../messages";
import type { AddPeopleProps } from "../AddPeopleDialog";
import type { EditProps as ChannelProps } from "../ChannelDialogs";
import type { DetailsProps } from "../ChatDetailsDialog";
import type { LeaveProps } from "../LeaveChatDialog";
import type { Props as MessageProps } from "../MessageMutationDialog";
import type { NewChatProps } from "../NewChatDialog";
import type { ThreadDialogProps } from "../ThreadDialog";

/**
 * Chat's v2 dialogs live in their own chunk; when it does not load, a toast says so and nothing opens. A dialog opens
 * only while this document still holds the focus once the chunk is there: a person who moved on meanwhile, such as
 * into the host page around the panel, keeps their focus, and the dialog does not take it (#5339).
 */
const dialogs = async (locale: string) => {
  const module = await import("./ChatDialogsV2").catch(() => {
    const t = chatMessages.resolve([locale]).t;
    toast.error(t.dialogLoadFailed, { title: t.dialogLoadFailedTitle });
    return undefined;
  });
  return module && document.hasFocus() ? module : undefined;
};

/** Chat's dialogs on v2, with the signatures of v1's openers. The page loads none of them until one opens. */
export const chatV2Dialogs = {
  openNewChatDialog: async (props: NewChatProps) => (await dialogs(props.locale))?.openNewChatDialog(props),
  openAddPeopleDialog: async (props: AddPeopleProps) => (await dialogs(props.locale))?.openAddPeopleDialog(props),
  openChannelDialog: async (props: ChannelProps) => (await dialogs(props.locale))?.openChannelDialog(props),
  openThreadDialog: async (props: ThreadDialogProps) => (await dialogs(props.locale))?.openThreadDialog(props),
  openChatDetailsDialog: async (props: DetailsProps) => (await dialogs(props.locale))?.openChatDetailsDialog(props),
  openLeaveChatDialog: async (props: LeaveProps) => (await dialogs(props.locale))?.openLeaveChatDialog(props),
  openMessageMutationDialog: async (props: MessageProps) => (await dialogs(props.locale))?.openMessageMutationDialog(props),
};
