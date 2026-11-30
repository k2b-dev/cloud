import { For, type JSX, Show } from "solid-js";
import { v2Messages } from "../messages";
import { CONFIG_TABS, type ConfigTab, v2Paths } from "../paths";

/** What the head of a table's configuration says about the table. */
export type ConfigSummary = {
  id: string;
  name: string;
  schemaVersion: number;
  /** Who changed the schema last; the tab Darstellung leaves it out (mockup v20, part 4 D). */
  changed?: { at: string; by: string };
  records: number;
  finalised?: number;
  /** Bytes of the table in its base. */
  size: number;
  fields: number;
  rules: number;
};

export type ConfigHeadProps = {
  locale: string;
  base: { id: string; name: string };
  table: ConfigSummary;
  tab: ConfigTab;
  /**
   * The tab's own facts in place of the table's (Datensätze, Finalisiert, Größe), such as "Ansichten 2" on the tab
   * Darstellung; `icon` stands before the value (Tabler name).
   */
  facts?: { label: string; value: string; icon?: string }[];
  /** The deeds at the end of the tabs' row, such as "Versionen" and "+ Feld"; on the phone they leave the row. */
  actions?: JSX.Element;
  /** The reader may not manage the base: "Nur lesen" at the end of the tabs' row, on the phone too. */
  readOnly?: boolean;
};

const sizeText = (bytes: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: "unit", unit: bytes >= 1_000_000 ? "megabyte" : "kilobyte", maximumFractionDigits: 1 }).format(
    bytes >= 1_000_000 ? bytes / 1_000_000 : bytes / 1_000,
  );

/**
 * The head of a table's configuration, ported from cloud-dev/grids-v2-neu v19 (part 4): the tinted head with the
 * table's mark, "Konfiguration <Tabelle>", its schema version and who changed it last, its facts, and the tabs
 * Felder, Regeln and Darstellung with the tab's deeds at their end. A drawing: every tab of the configuration
 * places it first in its own `Canvas` (styles/grids-config.port.css), inside `<div class="gv-cfg">`.
 */
export default function ConfigHead(props: ConfigHeadProps) {
  const t = () => v2Messages.resolve([props.locale]).t;
  const number = (value: number) => value.toLocaleString(props.locale);
  const tabLabel = (tab: ConfigTab) => ({ felder: t().tabFields, regeln: t().tabRules, darstellung: t().tabDisplay })[tab];
  const tabCount = (tab: ConfigTab) => (tab === "felder" ? props.table.fields : tab === "regeln" ? props.table.rules : undefined);
  return (
    <header class="gv-ohead">
      <div class="gv-orow">
        <span class="gv-mark gv-m40">
          <i class="ti ti-table" aria-hidden="true" />
        </span>
        <div class="gv-oname">
          <h1>{t().configTitle({ table: props.table.name })}</h1>
          <p class="gv-ometa">
            {t().configMeta({
              base: props.base.name,
              version: props.table.schemaVersion,
              at: props.table.changed?.at,
              by: props.table.changed?.by,
            })}
          </p>
        </div>
        <dl class="gv-facts">
          <Show
            when={props.facts}
            fallback={
              <>
                <div>
                  <dt>{t().records}</dt>
                  <dd>{number(props.table.records)}</dd>
                </div>
                <Show when={props.table.finalised !== undefined}>
                  <div>
                    <dt>{t().finalised}</dt>
                    <dd>
                      <i class="ti ti-lock" aria-hidden="true" />
                      {number(props.table.finalised ?? 0)}
                    </dd>
                  </div>
                </Show>
                <div>
                  <dt>{t().size}</dt>
                  <dd>{sizeText(props.table.size, props.locale)}</dd>
                </div>
              </>
            }
          >
            {(facts) => (
              <For each={facts()}>
                {(fact) => (
                  <div>
                    <dt>{fact.label}</dt>
                    <dd>
                      <Show when={fact.icon}>{(icon) => <i class={`ti ti-${icon()}`} aria-hidden="true" />}</Show>
                      {fact.value}
                    </dd>
                  </div>
                )}
              </For>
            )}
          </Show>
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
        <Show when={props.readOnly}>
          <span class="gv-ro-tag" title={t().readOnlyHint}>
            <i class="ti ti-eye" aria-hidden="true" />
            {t().readOnly}
            <span class="gv-sr"> · {t().readOnlyHint}</span>
          </span>
        </Show>
        <Show when={props.actions}>
          <span class="gv-tabs-end">{props.actions}</span>
        </Show>
      </div>
    </header>
  );
}
