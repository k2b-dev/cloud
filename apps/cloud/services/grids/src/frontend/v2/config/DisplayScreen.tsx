import { Canvas, Input, Pane, Select, TagsInput, useLocale } from "@k2b/ui/v2";
import { createComputed, createSignal, type JSX, on, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { BaseLink } from "../bases/api";
import { v2Messages } from "../messages";
import type { Base, Field, TableConfig } from "../model";
import TileGrid from "../tiles/TileGrid";
import type { TileRecord } from "../tiles/tiles-model";
import { fileSize } from "../transfer/ExportDialog";
import ConfigHead from "./ConfigHead";
import { displayMessages } from "./display-messages";
import { type DisplaySettings, fieldsOfType, HEAD_FACTS, readableFields, TILE_FIELDS } from "./display-model";
import SetRow from "./SetRow";
import { configOnPhone } from "./wide-note";

export type DisplayScreenProps = {
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  config: TableConfig;
  settings: DisplaySettings;
  /** How many views the table has, a fact of the tab's head. */
  views: number;
  /** One record of the table with its values as the server writes them, for the preview. */
  preview: { values: Record<string, string>; picture: { color: string; icon: string }; colour: string };
  /** Every change applies at once (no schema change): the page saves it. */
  onChange?: (settings: DisplaySettings) => void;
  /** The page's mark of settings it could not save (an `UnsavedBar`), last in the pane. */
  unsaved?: JSX.Element;
};

/**
 * The tab "Darstellung" of a table's configuration (mockup `cloud-dev/grids-v2-neu` v19, part 4 D, "Konfiguration
 * Ersatzteile"): what a record is called and which field is its title and which its head's facts; what a tile shows
 * (picture, up to three fields, a choice on the picture); what places a record in a calendar (begin, end, colour).
 * Beside them a preview of one record as a tile and as a calendar entry follows every change. Nothing here changes the
 * schema, so every change applies at once. The head is lane A's `ConfigHead`; the body is the mockup's markup and CSS
 * (`styles/grids-settings-b.port.css`); `Select`, `Input` and `TagsInput` of @k2b/ui give the controls.
 */
export default function DisplayScreen(props: DisplayScreenProps) {
  const locale = useLocale();
  const t = () => displayMessages.resolve([locale()]).t;
  const tv = () => v2Messages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const [settings, setSettings] = createSignal(props.settings);
  // the page may set the settings back, such as to what is stored after "Verwerfen"
  createComputed(
    on(
      () => props.settings,
      (next) => setSettings(() => next),
      { defer: true },
    ),
  );
  const change = (next: DisplaySettings) => {
    setSettings(next);
    props.onChange?.(next);
  };
  const fields = () => props.config.fields;
  const nameOf = (id: string | null) => fields().find((field) => field.id === id)?.name ?? "";
  const idOf = (name: string) => fields().find((field) => field.name === name)?.id;
  const options = (list: readonly Field[], none?: boolean) => [
    ...(none ? [{ value: "", label: t().none }] : []),
    ...list.map((field) => ({ value: field.id, label: field.name })),
  ];
  /** Names typed or picked become field ids; a name that is no field stays out, and so does one too many. */
  const ids = (names: string[], max: number) => [...new Set(names.map(idOf).filter((id): id is string => id !== undefined))].slice(0, max);
  const value = (id: string | null) => (id ? (props.preview.values[id] ?? "") : "");

  const tile = (): TileRecord => {
    const current = settings();
    const [meta, start, end] = current.tiles.fields;
    const choice = value(current.tiles.choice);
    const choiceField = props.config.fields.find((field) => field.id === current.tiles.choice);
    const color =
      choiceField?.type === "select" && Object.hasOwn(choiceField.colors ?? {}, choice) ? choiceField.colors?.[choice] : undefined;
    return {
      id: "preview",
      href: "#",
      title: value(current.title),
      meta: meta ? { text: value(meta) } : undefined,
      foot: [start ? { text: value(start) } : undefined, end ? { text: value(end) } : undefined],
      picture: current.tiles.picture ? props.preview.picture : null,
      choice: choice ? { label: choice, ...(color ? { color } : {}) } : undefined,
    };
  };
  const title = () => tv().configTitle({ table: props.config.name });
  const id = (part: string) => `gs-${props.config.id}-${part}`;

  return (
    <GridsV2Frame base={props.base} bases={props.bases} current={props.config.id}>
      {/* a table is set up on a computer: on the phone one sentence stands in place of the editor */}
      <Pane label={title()} scrollKey="grids-config-darstellung" wideOnly={configOnPhone(locale(), props.base.id, props.config.id)}>
        <Canvas label={title()}>
          <div class="gv-cfg">
            <ConfigHead
              locale={locale()}
              base={props.base}
              table={{ ...props.config, changed: undefined, fields: props.config.fields.length }}
              tab="darstellung"
              facts={[
                { label: tv().records, value: number(props.config.records) },
                { label: t().views, value: number(props.views) },
                { label: tv().size, value: fileSize(props.config.size, locale()) },
              ]}
            />
            <div class="gs-tset">
              <div class="gs-content">
                <section class="gs-sec" aria-labelledby={id("record")}>
                  <h2 id={id("record")}>{t().record}</h2>
                  <SetRow label={t().recordName}>
                    <Input
                      label={t().recordName}
                      value={settings().recordName}
                      onInput={(recordName) => change({ ...settings(), recordName })}
                    />
                  </SetRow>
                  <SetRow label={t().title}>
                    <Select
                      label={t().title}
                      options={options(fieldsOfType(fields(), "text", "sequence", "reference"))}
                      value={settings().title}
                      onChange={(title) => change({ ...settings(), title })}
                    />
                  </SetRow>
                  <SetRow label={t().facts}>
                    <TagsInput
                      label={t().facts}
                      value={settings().facts.map(nameOf)}
                      suggestions={readableFields(fields()).map((field) => field.name)}
                      max={HEAD_FACTS}
                      placeholder={t().pickField}
                      onChange={(names) => change({ ...settings(), facts: ids(names, HEAD_FACTS) })}
                    />
                  </SetRow>
                </section>
                <section class="gs-sec" aria-labelledby={id("tiles")}>
                  <h2 id={id("tiles")}>{t().tiles}</h2>
                  <SetRow label={t().picture}>
                    <Select
                      label={t().picture}
                      options={options(fieldsOfType(fields(), "file"), true)}
                      value={settings().tiles.picture ?? ""}
                      onChange={(picture) => change({ ...settings(), tiles: { ...settings().tiles, picture: picture || null } })}
                    />
                  </SetRow>
                  <SetRow label={t().tileFields} hint={t().tileFieldsHint({ count: TILE_FIELDS })}>
                    <TagsInput
                      label={t().tileFields}
                      value={settings().tiles.fields.map(nameOf)}
                      suggestions={readableFields(fields()).map((field) => field.name)}
                      max={TILE_FIELDS}
                      placeholder={t().pickField}
                      onChange={(names) => change({ ...settings(), tiles: { ...settings().tiles, fields: ids(names, TILE_FIELDS) } })}
                    />
                  </SetRow>
                  <SetRow label={t().choiceOnPicture}>
                    <Select
                      label={t().choiceOnPicture}
                      options={options(fieldsOfType(fields(), "select"), true)}
                      value={settings().tiles.choice ?? ""}
                      onChange={(choice) => change({ ...settings(), tiles: { ...settings().tiles, choice: choice || null } })}
                    />
                  </SetRow>
                  <SetRow label={t().columnSum} hint={t().columnSumHint}>
                    <Select
                      label={t().columnSum}
                      options={options(fieldsOfType(fields(), "integer", "decimal", "money", "sum"), true)}
                      value={settings().tiles.sum ?? ""}
                      onChange={(sum) => change({ ...settings(), tiles: { ...settings().tiles, sum: sum || null } })}
                    />
                  </SetRow>
                </section>
                <section class="gs-sec" aria-labelledby={id("calendar")}>
                  <h2 id={id("calendar")}>{t().calendar}</h2>
                  <SetRow label={t().start}>
                    <Select
                      label={t().start}
                      options={options(fieldsOfType(fields(), "date"), true)}
                      value={settings().calendar.start ?? ""}
                      onChange={(start) => change({ ...settings(), calendar: { ...settings().calendar, start: start || null } })}
                    />
                  </SetRow>
                  <SetRow label={t().end}>
                    <Select
                      label={t().end}
                      options={options(
                        fieldsOfType(fields(), "date").filter((field) => field.id !== settings().calendar.start),
                        true,
                      )}
                      value={settings().calendar.end ?? ""}
                      onChange={(end) => change({ ...settings(), calendar: { ...settings().calendar, end: end || null } })}
                    />
                  </SetRow>
                  <SetRow label={t().colourBy}>
                    <Select
                      label={t().colourBy}
                      options={options(fieldsOfType(fields(), "select"), true)}
                      value={settings().calendar.color ?? ""}
                      onChange={(color) => change({ ...settings(), calendar: { ...settings().calendar, color: color || null } })}
                    />
                  </SetRow>
                </section>
              </div>
              <aside class="gs-preview" aria-label={t().preview}>
                <p class="gs-tiny">{t().preview}</p>
                <div class="gs-tile">
                  <TileGrid tiles={[tile()]} label={t().previewTile} />
                </div>
                <Show when={settings().calendar.start}>
                  <div class="gs-ev" style={{ "--c": props.preview.colour }} role="img" aria-label={t().previewEntry}>
                    <b>{value(settings().title)}</b>
                    <span>{[value(settings().calendar.start), value(settings().calendar.color)].filter(Boolean).join(" · ")}</span>
                  </div>
                </Show>
              </aside>
            </div>
          </div>
        </Canvas>
        {props.unsaved}
      </Pane>
    </GridsV2Frame>
  );
}
