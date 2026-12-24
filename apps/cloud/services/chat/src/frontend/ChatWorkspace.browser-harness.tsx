import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider, setPageTrail } from "@k2b/ui";
import { render } from "solid-js/web";
import type { ChatWorkspaceProps } from "./ChatWorkspace.island";

declare global {
  interface Window {
    mountChat: (props: ChatWorkspaceProps, locale: string, ui?: "v2") => Promise<void>;
  }
}

window.mountChat = async (props, locale, ui) => {
  if (document.querySelector("[data-nav-shell]")) installPageSwap();
  const { default: ChatWorkspace } = ui === "v2" ? await import("./ChatWorkspaceV2.island") : await import("./ChatWorkspace.island");
  // Cloud's Layout publishes the page trail; the chat header reads its way up from it.
  const start = { title: "Start", href: "/" };
  setPageTrail(
    props.chatId
      ? { title: props.open?.conversation.title ?? "No access", ancestors: [start, { title: "Chat", href: "/app/chat" }] }
      : { title: "Chat", ancestors: [start] },
  );
  render(
    () => (
      <LocaleProvider locale={locale}>
        <ChatWorkspace {...props} />
      </LocaleProvider>
    ),
    document.getElementById("root")!,
  );
};
