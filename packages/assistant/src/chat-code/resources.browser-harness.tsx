import { onPanelBeforeLeave } from "@k2b/cloud/browser/panel";
import { CloudResourceRefSchema } from "@k2b/cloud/contracts/resource-reference";
import PanelRuntime from "@k2b/cloud/ssr/PanelRuntime.island";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { PresentedResourceCard } from "./PresentedResourceCard";
import { ChatWorkspace, createChatWorkspace } from "./Workspace";
import { resourceTab } from "./workspace-state";

declare global {
  interface Window {
    saveResourceWorkspace: () => Promise<void>;
  }
}

if (location.pathname.startsWith("/app/sketches/items/")) {
  let saved = true;
  onPanelBeforeLeave(() => saved);
  render(
    () => (
      <LocaleProvider locale="en">
        <PanelRuntime provider="sketches" />
        <label>
          Provider text
          <input
            onInput={() => {
              saved = false;
            }}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            saved = true;
          }}
        >
          Save provider
        </button>
      </LocaleProvider>
    ),
    document.getElementById("root")!,
  );
} else {
  const query = new URLSearchParams(location.search);
  const supplied = CloudResourceRefSchema.safeParse({ type: query.get("resource"), id: query.get("resourceId") });
  const references = supplied.success
    ? [supplied.data]
    : [
        { type: "sketches.item", id: "one" },
        { type: "proposals.item", id: "two" },
      ];
  const initial = await fetch("/workspace").then((response) => response.json());
  const controller = createChatWorkspace(location.href, {
    initial: { chatId: "chat", snapshot: initial },
    store: {
      load: () => fetch("/workspace").then((response) => response.json()),
      save: (_chat, input) => fetch("/workspace", { method: "PUT", body: JSON.stringify(input) }).then((response) => response.json()),
    },
  });
  window.saveResourceWorkspace = controller.saved;
  render(
    () => (
      <LocaleProvider locale="en">
        <section aria-label="Results">
          {references.map((reference) => (
            <PresentedResourceCard
              reference={reference}
              open={(resource) => controller.open(resourceTab("chat", resource, resource.title))}
            />
          ))}
        </section>
        <ChatWorkspace controller={controller} userId="person" refreshKey="1" conversationId="chat" />
      </LocaleProvider>
    ),
    document.getElementById("root")!,
  );
}
