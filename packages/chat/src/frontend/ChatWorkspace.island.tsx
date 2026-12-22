import type { JSX } from "solid-js";
import { chatV1Parts } from "./chat-v1-parts";
import { type ChatWorkspaceProps, ChatWorkspaceView } from "./chat-workspace";

export type { ChatWorkspaceProps } from "./chat-workspace";

/** Chat in v1's frame: the Cloud app below `/pwa/chat`. */
export default function ChatWorkspace(props: ChatWorkspaceProps): JSX.Element {
  return <ChatWorkspaceView {...props} v1={chatV1Parts} />;
}
