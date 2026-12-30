import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider, setPageTrail } from "@k2b/ui";
import { toJSON } from "seroval";
import { render } from "solid-js/web";
import { mount } from "../../../../../../packages/ssr/src/mount";
import { PROPS_COMMENT } from "../../../../../../packages/ssr/src/props-comment";
import type { ChatWorkspaceProps } from "./ChatWorkspace.island";

declare global {
  interface Window {
    mountChat: (props: ChatWorkspaceProps, locale: string, ui?: "v2") => Promise<void>;
    /** Takes over the page from the server as Cloud does: the island renders over its own markup, which stands until then. */
    takeOver: (props: ChatWorkspaceProps) => Promise<void>;
  }
}

// Cloud's Layout publishes the page trail; the chat header reads its way up from it.
const publishTrail = (props: ChatWorkspaceProps) => {
  const start = { title: "Start", href: "/" };
  setPageTrail(
    props.chatId
      ? { title: props.open?.conversation.title ?? "No access", ancestors: [start, { title: "Chat", href: "/app/chat" }] }
      : { title: "Chat", ancestors: [start] },
  );
};

window.mountChat = async (props, locale, ui) => {
  if (document.querySelector("[data-nav-shell]")) installPageSwap();
  const { default: ChatWorkspace } = ui === "v2" ? await import("./ChatWorkspaceV2.island") : await import("./ChatWorkspace.island");
  publishTrail(props);
  render(
    () => (
      <LocaleProvider locale={locale}>
        <ChatWorkspace {...props} />
      </LocaleProvider>
    ),
    document.getElementById("root")!,
  );
};

window.takeOver = async (props) => {
  installPageSwap();
  const { default: ChatWorkspace } = await import("./ChatWorkspaceV2.island");
  publishTrail(props);
  // The build writes this comment into the server's page; the fixture's page is made without that build.
  document.getElementById("root")!.prepend(document.createComment(PROPS_COMMENT + JSON.stringify(toJSON(props))));
  mount(ChatWorkspace, "#root");
};
