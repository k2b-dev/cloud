import { type Action, Canvas, Icon, Pane, useLocale } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { v2Messages } from "../messages";
import type { Base } from "../model";
import { CONFIG_TABS, type ConfigTab, v2Paths } from "../paths";

/** What the head of a table's configuration says about the table. */
export type ConfigSummary = {
  id: string;
  name: string;
  schemaVersion: number;
  changed: { at: string; by: string };
  records: number;
  finalised?: number;
  /** Bytes of the table in its base. */
  size: number;
  fields: number;
  rules: number;
};

export type ConfigFrameProps = {
  base: Base;
  table: ConfigSummary;
  tab: ConfigTab;
  /** A part of the tab is open as a page of its own on the phone (a field): the tabs give it the room there. */
  open?: boolean;
  /** The deeds at the end of the tabs' row, such as "Versionen" and "+ Feld"; on the phone they leave the row. */
  actions?: JSX.Element;
  /** The page's main action, floating on the phone ("+ Feld"). */
  primary?: Action;
  /** The tab's body, inside the same drawing as the head (styles/grids-config.port.css). */
  children: JSX.Element;
  /** What stands after the drawing in the pane, such as the `UnsavedBar` of the tab's draft. */
  after?: JSX.Element;
};

const sizeText = (bytes: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: "unit", unit: bytes >= 1_000_000 ? "megabyte" : "kilobyte", maximumFractionDigits: 1 }).format(
    bytes >= 1_000_000 ? bytes / 1_000_000 : bytes / 1_000,
  );

/**
 * A table's configuration, ported from cloud-dev/grids-v2-neu v19 (part 4): the tinted head with the table's mark,
 * "Konfiguration <Tabelle>", its schema version and who changed it last, its facts, and the tabs Felder, Regeln,
 * Darstellung and Formular with the tab's deeds at their end; the tab's body below. Every tab of the configuration
 * renders in this frame, so the head stays the same while the tabs change.
 */
export default function ConfigFrame(props: ConfigFrameProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const number = (value: number) => value.toLocaleString(locale());
  const tabLabel = (tab: ConfigTab) =>
    ({ felder: t().tabFields, regeln: t().tabRules, darstellung: t().tabDisplay, formular: t().tabForm })[tab];
  const tabCount = (tab: ConfigTab) => (tab === "felder" ? props.table.fields : tab === "regeln" ? props.table.rules : undefined);
  return (
    <GridsV2Frame base={props.base} current={props.table.id} primary={props.primary}>
      <Pane label={t().configTitle({ table: props.table.name })} scrollKey={`grids-config-${props.tab}`}>
        <Canvas label={t().configTitle({ table: props.table.name })}>
          <div class="gv-cfg" data-open={props.open ? "" : undefined}>
            <header class="gv-ohead">
              <div class="gv-orow">
                <span class="gv-mark gv-m40">
                  <Icon name="table" />
                </span>
                <div class="gv-oname">
                  <h1>{t().configTitle({ table: props.table.name })}</h1>
                  <p class="gv-ometa">
                    {t().configMeta({
                      base: props.base.name,
                      version: props.table.schemaVersion,
                      at: props.table.changed.at,
                      by: props.table.changed.by,
                    })}
                  </p>
                </div>
                <dl class="gv-facts">
                  <div>
                    <dt>{t().records}</dt>
                    <dd>{number(props.table.records)}</dd>
                  </div>
                  <Show when={props.table.finalised !== undefined}>
                    <div>
                      <dt>{t().finalised}</dt>
                      <dd>
                        <Icon name="lock" />
                        {number(props.table.finalised ?? 0)}
                      </dd>
                    </div>
                  </Show>
                  <div>
                    <dt>{t().size}</dt>
                    <dd>{sizeText(props.table.size, locale())}</dd>
                  </div>
                </dl>
              </div>
              <div class="gv-tabs">
                <nav aria-label={t().tabs}>
                  <For each={CONFIG_TABS}>
                    {(tab) => (
                      <a href={v2Paths.config(props.base.id, props.table.id, tab)} aria-current={tab === props.tab ? "page" : undefined}>
                        {tabLabel(tab)}
                        <Show when={tabCount(tab) !== undefined}>
                          <em>{number(tabCount(tab) ?? 0)}</em>
                        </Show>
                      </a>
                    )}
                  </For>
                </nav>
                <Show when={props.actions}>
                  <span class="gv-tabs-end">{props.actions}</span>
                </Show>
              </div>
            </header>
            {props.children}
          </div>
        </Canvas>
        {props.after}
      </Pane>
    </GridsV2Frame>
  );
}
