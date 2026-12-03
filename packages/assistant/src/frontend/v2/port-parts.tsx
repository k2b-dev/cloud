import type { AiConversation } from "@k2b/cloud/ai";
import { useLocale } from "@k2b/ui";
import { Show } from "solid-js";
import { assistantV2Messages } from "./assistant-v2-messages";

/**
 * Small drawn parts of the ported screens (mockup cloud-dev/v2-assistant-mockup v2). The screens place them inside
 * their `Canvas`; styles in `styles/project.port.css`.
 */

/** A Project chat's state at its row's end: Gustav's ring while it runs, a badge when it waits for the person or failed. */
export function ProjectChatState(props: { chat: AiConversation }) {
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  return (
    <Show
      when={["running", "queued", "waiting_for_browser"].includes(props.chat.runStatus)}
      fallback={
        <Show when={props.chat.runStatus === "needs_attention" ? "warn" : props.chat.runStatus === "failed" ? "bad" : null}>
          {(tone) => (
            <span class="gp-badge" data-tone={tone()}>
              {tone() === "warn" ? t().waitsForYou : t().runFailed}
            </span>
          )}
        </Show>
      }
    >
      <span class="gp-spin" role="img" aria-label={t().running} />
    </Show>
  );
}
