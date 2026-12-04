import type { JSX } from "solid-js";
import { type ChatWorkspaceProps, ChatWorkspaceView } from "./chat-workspace";
import ChatPanelFrameV2 from "./v2/ChatPanelFrameV2";
import { chatV2Shared } from "./v2/chat-v2-parts";

const parts = { ...chatV2Shared, ChatPanelFrameV2 };

/**
 * Chat in Cloud's side panel (`/app/chat/panel`) on @k2b/ui v2: the same controller as the full page, in the panel's
 * narrow frame. An island of its own, so the panel loads none of the full page's frame and the page none of the panel's.
 */
export default function ChatPanelV2(props: ChatWorkspaceProps): JSX.Element {
  return <ChatWorkspaceView {...props} v2={parts} />;
}
