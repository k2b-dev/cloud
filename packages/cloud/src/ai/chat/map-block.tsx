import { Link, swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { AssistantMap, preloadAssistantMap } from "#chat-map";
import { requestSearchNavigation } from "../../browser/search-navigation";
import { type AiMap, AiMapSchema, AiMapToolResultSchema } from "../map-contracts";
import type { AiTurnBlock } from "../protocol";
import { mapMessages } from "./map-messages";
import { MapPlaceholder, mapAnchor, mapEvent, mapResponseSchema } from "./map-shared";

type ToolBlock = Extract<AiTurnBlock, { kind: "tool" }>;

/** Native result at the shared chat result seam, including follow-up links. Never an HTML artifact. */
export function AiMapToolBlock(props: { block: ToolBlock }) {
  const parsed = createMemo(() => {
    const result = AiMapToolResultSchema.safeParse(props.block.result);
    return result.success ? result.data : null;
  });
  const locale = useLocale();
  const t = () => mapMessages(locale());
  const initialFull = AiMapSchema.safeParse(parsed()?.map);
  const [loaded, setLoaded] = createSignal<AiMap | undefined>(initialFull.success ? initialFull.data : undefined);
  createEffect(() => {
    const result = parsed();
    if (!result) return;
    const full = AiMapSchema.safeParse(result.map);
    if (full.success) setLoaded(full.data);
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(mapEvent, { detail: result.map }));
    if (full.success || !result.anchor) return;
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    void fetch(`/api/ai/conversations/${encodeURIComponent(result.map.conversationId)}/maps/${result.map.id}`, { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("MAP_LOAD_FAILED");
        const value = mapResponseSchema.parse(await response.json());
        if (!abort.signal.aborted) setLoaded(value.map);
      })
      .catch(() => {
        if (!abort.signal.aborted) setLoadFailed(true);
      });
  });
  const [loadFailed, setLoadFailed] = createSignal(false);
  // The map's code comes while its tool still runs or its places load. A link to an earlier map needs none.
  createEffect(() => {
    if (parsed()?.anchor !== false) void preloadAssistantMap();
  });
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  return (
    <Show
      when={parsed()}
      fallback={
        <p role="status" class="text-dimmed">
          {props.block.status === "running" ? t().loading : t().failed}
        </p>
      }
    >
      {(result) => (
        <Show
          when={result().anchor}
          fallback={
            <Link
              class="ai-map__jump"
              href={`?conversation=${encodeURIComponent(result().map.conversationId)}${result().map.anchorSeq ? `&message=${result().map.anchorSeq}` : ""}#${mapAnchor(result().map.id)}`}
              onNavigate={async ({ url, signal: navigation }) => {
                const signal = AbortSignal.any([navigation, lifetime.signal]);
                if (signal.aborted) return;
                setLoadFailed(false);
                const target = document.getElementById(mapAnchor(result().map.id));
                if (target) {
                  target.scrollIntoView({ block: "start", behavior: "instant" });
                  (target.querySelector<HTMLElement>(".k2b-map-tile__open") ?? target).focus({ preventScroll: true });
                } else {
                  try {
                    const response = await fetch(
                      `/api/ai/conversations/${encodeURIComponent(result().map.conversationId)}/maps/${result().map.id}`,
                      { signal },
                    );
                    if (!response.ok) throw new Error("MAP_LOAD_FAILED");
                    const current = mapResponseSchema.parse(await response.json()).map;
                    if (signal.aborted) return;
                    // The host can be full Assistant or its panel. Keep the link's SSR/browser path
                    // when loading an older map instead of navigating the panel to the full app.
                    const targetUrl = new URL(url);
                    targetUrl.searchParams.set("conversation", current.conversationId);
                    if (current.anchorSeq) targetUrl.searchParams.set("message", String(current.anchorSeq));
                    targetUrl.hash = mapAnchor(current.id);
                    const destination = targetUrl.href;
                    const handled = await requestSearchNavigation({
                      href: destination,
                      ref: { type: "assistant.chat", id: current.conversationId },
                    });
                    if (signal.aborted) return;
                    if (!handled) await swapPage(destination);
                    else document.getElementById(mapAnchor(current.id))?.scrollIntoView({ block: "start" });
                  } catch {
                    if (!signal.aborted) setLoadFailed(true);
                  }
                }
              }}
            >
              {t().jump}: {result().map.title}
              <Show when={loadFailed()}>
                <span role="alert"> · {t().failed}</span>
              </Show>
            </Link>
          }
        >
          <Show when={loaded()} fallback={<MapPlaceholder map={result().map} failed={loadFailed()} />}>
            {(value) => <AssistantMap initial={value()} loading={props.block.status === "running"} />}
          </Show>
        </Show>
      )}
    </Show>
  );
}
