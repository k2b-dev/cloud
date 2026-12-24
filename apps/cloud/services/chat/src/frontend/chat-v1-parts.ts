import { AppWorkspace } from "@k2b/ui";
import ChatDeviceNotice from "./ChatDeviceNotice";
import ChatList from "./ChatList";
import ChatSystemChats from "./ChatSystemChats";
import { ThreadMenu, ThreadPicker } from "./ChatThreads";
import * as dialogs from "./chat-dialog-openers";

/** Only the PWA renders the v1 shell. Keep it out of the web page and the embedded panel. */
export const chatV1Parts = { AppWorkspace, ChatDeviceNotice, ChatList, ChatSystemChats, ThreadMenu, ThreadPicker, dialogs };
