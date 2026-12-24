import { For, Show } from "solid-js";
import { BASE_SETTINGS_TABS, type BaseSettingsTab, v2Paths } from "../paths";
import { basesMessages } from "./messages";

export type BaseHeadProps = {
  locale: string;
  /** `color`: the tone of the base's sign (`baseColor`); without one the sign takes Grids' colour. */
  base: { id: string; name: string; tables: number; icon: string; color?: string };
  tab: BaseSettingsTab;
  /** How many grants the base has: the count of the tab Zugriff. */
  grants: number;
};

/**
 * The head of a base's settings, ported from cloud-dev/grids-v2-neu v20 (part 8 B): the tinted head with the base's
 * sign, its name, "Base · 6 Tabellen", and the tabs Allgemein and Zugriff with its count. The tab Code joins with a
 * base's Code (slice 10). A drawing on the classes of a table's configuration head (styles/grids-config.port.css):
 * the settings place it first in their `Canvas`, inside `<div class="gv-cfg" data-kind="base">`.
 */
export default function BaseHead(props: BaseHeadProps) {
  const t = () => basesMessages.resolve([props.locale]).t;
  const label = (tab: BaseSettingsTab) => ({ allgemein: t().tabGeneral, zugriff: t().tabAccess })[tab];
  return (
    <header class="gv-ohead">
      <div class="gv-orow">
        <span class="gv-mark gv-m40" style={{ "--c": props.base.color }}>
          <i class={`ti ti-${props.base.icon}`} aria-hidden="true" />
        </span>
        <div class="gv-oname">
          <h1>{props.base.name}</h1>
          <p class="gv-ometa">{t().baseMeta({ tables: props.base.tables })}</p>
        </div>
      </div>
      <div class="gv-tabs">
        <nav aria-label={t().tabs}>
          <For each={BASE_SETTINGS_TABS}>
            {(tab) => (
              <a href={v2Paths.settings(props.base.id, tab)} aria-current={tab === props.tab ? "page" : undefined}>
                {label(tab)}
                <Show when={tab === "zugriff" && props.grants > 0}>
                  <em>{props.grants.toLocaleString(props.locale)}</em>
                </Show>
              </a>
            )}
          </For>
        </nav>
      </div>
    </header>
  );
}
