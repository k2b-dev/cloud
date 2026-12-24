import type { CloudAiPresentedResource } from "@k2b/cloud/ai/browser";
import { onPanelBeforeLeave } from "@k2b/cloud/browser/panel";
import { createPanelFrameHost } from "@k2b/cloud/browser/panel-frame";
import { openGlobalSearch } from "@k2b/cloud/browser/search";
import type { CloudResourceRef } from "@k2b/cloud/contracts/resource-reference";
import { onBeforeLeave, swapPage } from "@k2b/ssr/nav";
import { ButtonLink, Placeholder, useLocale } from "@k2b/ui";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { readPresentedResource } from "./read-presented-resource";
import { workspaceMessages } from "./workspace-messages";

/** Only identity is stored in a tab. Each mount resolves the provider again under the current person's rights. */
export function ResourceTab(props: {
  reference: CloudResourceRef;
  onTitle: (title: string) => void;
  onClose: () => void;
  registerGuard: (guard: (notify?: boolean) => boolean) => () => void;
}) {
  const locale = useLocale();
  const t = () => workspaceMessages.resolve([locale()]).t;
  const [resource, setResource] = createSignal<CloudAiPresentedResource | null>(null);
  const [state, setState] = createSignal<"loading" | "ready" | "failed">("loading");
  let container!: HTMLDivElement;
  let host: ReturnType<typeof createPanelFrameHost> | undefined;
  let disposed = false;
  let reading: AbortController | undefined;
  const load = async () => {
    reading?.abort();
    const request = new AbortController();
    reading = request;
    setState("loading");
    setResource(null);
    try {
      const current = await readPresentedResource(props.reference, request.signal);
      if (disposed || request.signal.aborted) return;
      props.onTitle(current.title);
      setResource(current);
      if (current.frameHref) host?.mount({ href: current.frameHref, title: current.title, provider: current.type.split(".")[0]! });
      else setState("ready");
    } catch {
      if (!disposed && !request.signal.aborted) setState("failed");
    }
  };
  const canLeave = (notify = true) => (notify ? host?.transitionTo(() => {}) : host?.canLeave()) ?? true;
  onBeforeLeave((event) => {
    if (!canLeave()) event.preventDefault();
  });
  onMount(() => {
    host = createPanelFrameHost({
      container,
      locale: locale(),
      onStateChange: (next) => setState(next === "closed" ? "loading" : next),
      onReady: () => {},
      onClose: props.onClose,
      // Resource pages have no registered panel subtree; navigation opens the provider's full application.
      canNavigate: () => true,
      onNavigate: (url) => {
        if (window.parent !== window) window.parent.postMessage({ type: "cloud.panel.navigate", v: 1, href: url.href }, location.origin);
        else void swapPage(url.href);
      },
      onSearch: () => {
        if (window.parent !== window) window.parent.postMessage({ type: "cloud.panel.search", v: 1 }, location.origin);
        else openGlobalSearch();
      },
    });
    const unregister = props.registerGuard(canLeave);
    const leave = onPanelBeforeLeave(() => canLeave());
    const nativeLeave = (event: BeforeUnloadEvent) => {
      if (!canLeave()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", nativeLeave);
    void load();
    onCleanup(() => {
      unregister();
      leave();
      window.removeEventListener("beforeunload", nativeLeave);
    });
  });
  onCleanup(() => {
    disposed = true;
    reading?.abort();
    host?.dispose();
  });
  const retry = () =>
    host?.transitionTo(() => {
      host?.unload();
      void load();
    });
  return (
    <div class="assistant-resource-tab" data-state={state()}>
      <Show when={state() !== "ready"}>
        <Placeholder
          state={state() === "failed" ? "error" : "loading"}
          variant="panel"
          title={state() === "failed" ? t().resourceFailedTitle : t().resource}
          titleLevel={state() === "failed" ? 3 : undefined}
          description={state() === "failed" ? t().resourceUnavailable : ""}
          inlineAction={state() === "failed" ? { label: t().resourceRetry, onClick: retry } : undefined}
        />
      </Show>
      <div ref={container} class="assistant-resource-tab__frame" hidden={state() !== "ready" || !resource()?.frameHref} />
      <Show when={state() === "ready" && resource() && !resource()?.frameHref}>
        <div class="assistant-resource-tab__summary">
          <p>{resource()?.preview ?? resource()?.context}</p>
          <ButtonLink href={resource()?.href} target="_top" variant="secondary">
            {t().resourceOpen}
          </ButtonLink>
        </div>
      </Show>
    </div>
  );
}
