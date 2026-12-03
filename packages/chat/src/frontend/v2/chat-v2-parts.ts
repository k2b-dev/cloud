import type ChatFrameV2 from "./ChatFrameV2";
import { ChatDeviceNoticeV2, default as ChatListV2, ChatSearchV2, NoAccessV2 } from "./ChatListV2";
import type ChatPanelFrameV2 from "./ChatPanelFrameV2";
import { ChatInfoPaneV2, DiscoverChannelsPaneV2, ForYouPaneV2, SystemThreadsPaneV2, ThreadsPaneV2 } from "./chat-v2-deferred";
import { chatV2Dialogs } from "./chat-v2-dialogs";
import { chatV2Messages } from "./chat-v2-messages";
import { threadMenu } from "./chat-v2-threads";

/**
 * The parts of Chat's v2 frames that the full page and the side panel share, which the shared workspace controller
 * draws with. Each v2 island adds its own frame (`ChatFrameV2` or `ChatPanelFrameV2`), so neither loads the other's;
 * the Cloud app, which keeps v1's frame, loads none of @k2b/ui v2.
 */
export const chatV2Shared = {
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

/** The shared parts and the one frame of the island that draws: the full page's or the side panel's. */
export type ChatV2Parts = typeof chatV2Shared &
  ({ ChatFrameV2: typeof ChatFrameV2; ChatPanelFrameV2?: never } | { ChatPanelFrameV2: typeof ChatPanelFrameV2; ChatFrameV2?: never });
