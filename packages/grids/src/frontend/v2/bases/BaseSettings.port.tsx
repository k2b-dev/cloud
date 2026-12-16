import { AccessList } from "@k2b/cloud/access/v2";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { icons as iconCatalogue } from "@k2b/cloud/shared";
import { text } from "@k2b/stdlib";
import { Button, Input, Menu, useLocale } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import type { RetentionSummary } from "../../../v2/retention-contracts";
import type { BaseSettingsTab } from "../paths";
import type { NamedHold } from "./HoldDialogs";
import { BASE_COLORS } from "./identity";
import { basesMessages } from "./messages";

export type BaseIdentity = { name: string; icon: string; color: string };

export type BaseSettingsDrawingProps = {
  tab: BaseSettingsTab;
  /** Who manages the base changes it; the others read the same page. */
  manages: boolean;
  /** The identity as it stands in the form now; `savedIcon` keeps the row of icons in its order while one is chosen. */
  identity: BaseIdentity;
  savedIcon: string;
  onChange: (key: keyof BaseIdentity, value: string) => void;
  /** What the base holds and its own budget; `null` while it cannot be read. */
  storage: { used: number; limit: number | null; files: number } | null;
  retention: RetentionSummary | null;
  /** The drafts past their table's period and how many a hold keeps; `null` while they cannot be counted. */
  expired: { records: number; held: number } | null;
  /** Where they are reviewed: the trash's tab "Frist erreicht". */
  reviewHref: string;
  /** The moment the server rendered and the viewer's time zone: a hold set this year says its day without the year. */
  now: string;
  timeZone: string;
  entries: AccessEntry[];
  onExport: () => void;
  onRemove: () => void;
  onEditAccess: () => void;
  /** Those who manage the base set a hold and release one; the dialogs belong to the screen. */
  onSetHold: () => void;
  onReleaseHold: (hold: NamedHold) => void;
};

/** The icons beside the current one, as the mockup shows them (its package is "archive" in Cloud's catalogue); the rest are behind "…". */
const COMMON_ICONS = ["archive", "receipt", "calendar", "users", "database", "tool"];
const ROW_ICONS = 5;
const YEAR = 365;

/**
 * A base's settings under their head (mockup cloud-dev/grids-v2-gesamt v3, einstellungen.html), ported 1:1: Allgemein
 * with the base's name, sign and colour, what it holds, what it keeps and its deletion; Zugriff with who has access and
 * what the levels allow. The screen (`BaseSettings.tsx`) places it in its Canvas under the head and saves the form.
 */
export default function BaseSettingsDrawing(props: BaseSettingsDrawingProps) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  /** Cloud's icon catalogue, the set the server accepts; it keeps the Tabler name without "ti ti-". */
  const catalogue = iconCatalogue.ICON_OPTIONS.map((option) => ({ value: option.id.replace(/^ti ti-/, ""), label: option.label }));
  // the stored icon first and the common ones after it; an icon chosen behind "…" takes the last place
  const rowIcons = () => {
    const row = [...new Set([props.savedIcon, ...COMMON_ICONS])].slice(0, ROW_ICONS);
    return row.includes(props.identity.icon) ? row : [...row.slice(0, ROW_ICONS - 1), props.identity.icon];
  };
  const iconLabel = (icon: string) => catalogue.find((entry) => entry.value === icon)?.label ?? icon;
  const tone = (color: string) => (BASE_COLORS.find((entry) => entry === color) ? `bs-c-${color}` : "");
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });
  const period = (days: number) => (days % YEAR === 0 ? t().periodYears({ years: days / YEAR }) : t().periodDays({ days }));
  const yearOf = (at: string) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone: props.timeZone }).format(new Date(at));
  // a day of this year as the mockup writes it ("02.12."), any other with its year
  const day = (at: string) =>
    new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      year: yearOf(at) === yearOf(props.now) ? undefined : "numeric",
      timeZone: props.timeZone,
    }).format(new Date(at));

  const section = (title: JSX.Element, lead: string | undefined, rows: JSX.Element, extra?: { danger?: boolean; end?: JSX.Element }) => (
    <section class="bs-sec" data-danger={extra?.danger ? "" : undefined}>
      <div>
        <h2>{title}</h2>
        <Show when={lead}>
          <p class="bs-desc">{lead}</p>
        </Show>
        {extra?.end}
      </div>
      <div>{rows}</div>
    </section>
  );
  const row = (label: string, value: JSX.Element, hint?: string) => (
    <div class="bs-row">
      <span class="bs-l">
        {label}
        <Show when={hint}>
          <small>{hint}</small>
        </Show>
      </span>
      <div class="bs-v">{value}</div>
    </div>
  );

  const periodsLine = (facts: RetentionSummary) => {
    const kept = facts.periods.map((entry) => `${t().andList({ items: entry.tables })} ${period(entry.days)}`);
    if (kept.length === 0) return t().noPeriods;
    return facts.without > 0 ? [...kept, t().withoutPeriod({ tables: facts.without })].join(" · ") : kept.join(" · ");
  };

  const general = () => (
    <>
      {section(
        t().base,
        t().baseLead,
        <>
          {row(
            t().name,
            <span class="bs-inp">
              <Input
                label={t().name}
                value={props.identity.name}
                maxLength={200}
                disabled={!props.manages}
                onInput={(value) => props.onChange("name", value)}
              />
            </span>,
            props.manages ? undefined : t().nameHint,
          )}
          {row(
            t().icon,
            <span class="bs-icons" role="group" aria-label={t().icon}>
              <For each={rowIcons()}>
                {(icon) => (
                  <button
                    type="button"
                    class={`bs-mark ${icon === props.identity.icon ? tone(props.identity.color) : ""}`}
                    aria-pressed={icon === props.identity.icon}
                    aria-label={t().iconChoice({ icon: iconLabel(icon) })}
                    title={iconLabel(icon)}
                    disabled={!props.manages}
                    onClick={() => props.onChange("icon", icon)}
                  >
                    <i class={`ti ti-${icon}`} aria-hidden="true" />
                  </button>
                )}
              </For>
              <Show when={props.manages}>
                <Menu
                  label={t().moreIcons}
                  items={catalogue.map((entry) => ({
                    label: entry.label,
                    icon: entry.value,
                    onClick: () => props.onChange("icon", entry.value),
                  }))}
                />
              </Show>
            </span>,
          )}
          {row(
            t().color,
            <span class="bs-swatches" role="group" aria-label={t().color}>
              <For each={BASE_COLORS}>
                {(color) => (
                  <button
                    type="button"
                    class={`bs-swatch bs-c-${color}`}
                    aria-pressed={color === props.identity.color}
                    aria-label={t().colorName({ color })}
                    title={t().colorName({ color })}
                    disabled={!props.manages}
                    onClick={() => props.onChange("color", color)}
                  />
                )}
              </For>
            </span>,
          )}
        </>,
      )}
      {section(
        t().storage,
        t().storageLead,
        <>
          {row(
            t().used,
            <Show when={props.storage} fallback={t().usedUnknown}>
              {(storage) => {
                const used = bytes(storage().used);
                const limit = storage().limit;
                return `${limit === null ? used : t().usedOf({ used, limit: bytes(limit) })} · ${t().filesSize({ size: bytes(storage().files) })}`;
              }}
            </Show>,
          )}
          {row(
            t().export,
            <Button icon="download" onClick={props.onExport}>
              {t().export}
            </Button>,
            t().exportLead,
          )}
        </>,
      )}
      {section(
        t().retention,
        t().retentionLead,
        <Show when={props.retention} fallback={row(t().periods, t().retentionUnknown)}>
          {(facts) => (
            <>
              {row(t().periods, periodsLine(facts()))}
              {row(
                t().holds,
                <span class="bs-with">
                  <Show when={facts().holds.length} fallback={<span>{t().noHolds}</span>}>
                    <span class="bs-holds">
                      <For each={facts().holds}>
                        {(hold) => (
                          <span class="bs-hold">
                            <span>
                              <b id={`bs-hold-${hold.id}`}>{hold.reason}</b>
                              {` · ${hold.table ?? t().holdAllTables} · ${t().holdSince({ date: day(hold.since), by: hold.by })}`}
                            </span>
                            <Show when={props.manages}>
                              <Button variant="text" about={`bs-hold-${hold.id}`} onClick={() => props.onReleaseHold(hold)}>
                                {t().releaseHold}
                              </Button>
                            </Show>
                          </span>
                        )}
                      </For>
                      <Show when={facts().more}>
                        <span>{t().moreHolds}</span>
                      </Show>
                    </span>
                  </Show>
                  <Show when={props.manages}>
                    <Button icon="lock" onClick={props.onSetHold}>
                      {t().setHold}
                    </Button>
                  </Show>
                </span>,
                t().holdsLead,
              )}
              {row(
                t().expiredRow,
                <Show when={props.expired} fallback={t().retentionUnknown}>
                  {(expired) => (
                    <span class="bs-with">
                      <span>{expired().records ? t().expiredValue(expired()) : t().noExpired}</span>
                      <Show when={props.manages && expired().records}>
                        <Button href={props.reviewHref}>{t().review}</Button>
                      </Show>
                    </span>
                  )}
                </Show>,
              )}
            </>
          )}
        </Show>,
      )}
      <Show when={props.manages}>
        {section(
          t().dangerZone,
          undefined,
          row(
            t().deleteBase,
            <span class="bs-with">
              <Button icon="trash" danger onClick={props.onRemove}>
                {t().toTrash}
              </Button>
            </span>,
            t().toTrashLead,
          ),
          { danger: true },
        )}
      </Show>
    </>
  );

  const access = () => (
    <>
      <Show when={props.entries.length > 0}>
        {section(
          <>
            {t().whoHasAccess}
            <em>{props.entries.length.toLocaleString(locale())}</em>
          </>,
          props.manages ? t().accessLead : t().onlyManagers,
          <AccessList entries={props.entries} label={t().whoHasAccess} />,
          {
            end: (
              <Show when={props.manages}>
                <Button icon="users" onClick={props.onEditAccess}>
                  {t().editAccess}
                </Button>
              </Show>
            ),
          },
        )}
      </Show>
      {section(
        t().levels,
        undefined,
        <>
          {row(t().levelRead, t().levelReadText)}
          {row(t().levelWrite, t().levelWriteText)}
          {row(t().levelAdmin, t().levelAdminText)}
        </>,
      )}
    </>
  );

  return (
    <div class="bs" data-port="">
      <Show when={props.tab === "zugriff"} fallback={general()}>
        {access()}
      </Show>
    </div>
  );
}
