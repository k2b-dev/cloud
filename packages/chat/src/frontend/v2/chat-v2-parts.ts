import ChatFrameV2 from "./ChatFrameV2";
import { ChatDeviceNoticeV2, default as ChatListV2, ChatSearchV2, NoAccessV2 } from "./ChatListV2";
import ChatPanelFrameV2 from "./ChatPanelFrameV2";
import { ChatInfoPaneV2, DiscoverChannelsPaneV2, ForYouPaneV2, SystemThreadsPaneV2, ThreadsPaneV2 } from "./chat-v2-deferred";
import { chatV2Dialogs } from "./chat-v2-dialogs";
import { chatV2Messages } from "./chat-v2-messages";
import { threadMenu } from "./chat-v2-threads";

/**
 * Chat's v2 frames (the full page and the side panel) as parts the shared workspace controller draws with. Only the v2
 * island imports them, so the Cloud app, which keeps v1's frame, loads none of @k2b/ui v2.
 */
export const chatV2Parts = {
  ChatFrameV2,
  ChatPanelFrameV2,
  ChatListV2,
  ChatSearchV2,
  ChatDeviceNoticeV2,
  NoAccessV2,
  ForYouPaneV2,
  DiscoverChannelsPaneV2,
  ThreadsPaneV2,
  ChatInfoPaneV2,
  SystemThreadsPaneV2,
  threadMenu,
  chatV2Messages,
  dialogs: chatV2Dialogs,
};
export type ChatV2Parts = typeof chatV2Parts;
