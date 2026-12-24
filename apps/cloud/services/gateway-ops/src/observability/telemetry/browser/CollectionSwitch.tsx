import { coreClient } from "@k2b/cloud/clients/core";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Band, Check, Notice, Text } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { browserMessages } from "./messages";

/**
 * "Collect Web Vitals": the switch writes the core setting, then reads it back; the state shows only what the server
 * confirmed. A failed or unclear save says so with a retry. Leaving the page aborts a save that still runs.
 */
export default function CollectionSwitch(props: { enabled: boolean | null }) {
  const locale = useLocale();
  const t = () => browserMessages.resolve([locale()]).t;
  const [enabled, setEnabled] = createSignal(props.enabled);
  const save = mutation.create({
    mutation: async (value: boolean, { abortSignal }) => {
      const response = await coreClient.admin.core.settings.$put(
        { json: { updates: { "observability.web_vitals.enabled": value } } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error("save");
      if (abortSignal.aborted) return;
      const confirmed = await coreClient.admin.core.settings["web-vitals"].$get({}, { init: { signal: abortSignal } });
      if (!confirmed.ok) throw new Error("read");
      const state = await confirmed.json();
      setEnabled(state.enabled);
      if (state.enabled !== value) throw new Error("mismatch");
    },
    onError: () => setEnabled(null),
  });
  onCleanup(() => save.abort());
  return (
    <>
      <Band>
        <Check
          switch
          label={t().collect}
          checked={enabled() === true}
          disabled={save.loading()}
          onChange={(value) => void save.mutate(value)}
        />
        <Text type="meta" muted>
          {enabled() === null ? t().unknown : enabled() ? t().active : t().inactive} · {t().costs}
        </Text>
        <Show when={enabled() === false}>
          <Text type="meta" muted>
            {t().history}
          </Text>
        </Show>
      </Band>
      <Show when={save.status() === "error"}>
        <Notice
          tone="bad"
          title={t().saveError}
          actions={[{ label: t().retry, icon: "refresh", disabled: save.loading(), onClick: () => void save.retry() }]}
        >
          {t().unknown}
        </Notice>
      </Show>
    </>
  );
}
