import type { JSX } from "solid-js";
import { type ChatWorkspaceProps, ChatWorkspaceView } from "./chat-workspace";
import ChatFrameV2 from "./v2/ChatFrameV2";
import { chatV2Shared } from "./v2/chat-v2-parts";

const parts = { ...chatV2Shared, ChatFrameV2 };

/** Chat's full page (`/app/chat`) on @k2b/ui v2: the same controller as the app, in v2's frame. */
export default function ChatWorkspaceV2(props: ChatWorkspaceProps): JSX.Element {
  return <ChatWorkspaceView {...props} v2={parts} />;
}
