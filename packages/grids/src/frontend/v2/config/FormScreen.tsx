import { dnd } from "@k2b/stdlib/solid";
import { Button, Canvas, Check, Icon, Input, Menu, Pane, Select, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { FIELD_ICONS } from "../describe";
import { v2Messages } from "../messages";
import type { Base, TableConfig } from "../model";
import ConfigHead from "./ConfigHead";
import { displayMessages } from "./display-messages";
import { FORM_VISIBILITIES, type FormSettings, type FormVisibility } from "./display-model";
import SetRow from "./SetRow";

export type FormScreenProps = {
  base: Base;
  config: TableConfig;
  settings: FormSettings;
  /** Records the public form created in the last 30 days, a fact of the tab's head. */
  received: number;
  /** Every change applies at once (no schema change): the page saves it. */
  onChange?: (settings: FormSettings) => void;
};

const RATES = [5, 10, 30, 60];

const visibilityIcon: Record<FormVisibility, string> = { required: "eye", visible: "eye", internal: "eye-off" };

/**
 * The tab "Formular" of a table's configuration (mockup `cloud-dev/grids-v2-neu` v19, part 4 E, "Konfiguration
 * Aufträge"): whether the form is public, its link to copy, how often one address may send it and the words after
 * sending; then every field of the table in the form's order with whether it shows and must be filled ("sichtbar,
 * Pflicht", "sichtbar", "nur intern"), its order by its grip (drag, or the keyboard on the grip). Beside them a
 * preview of the form as a person without an account sees it. Every change applies at once. The head is lane A's
 * `ConfigHead`; the body is the mockup's markup and CSS (`styles/grids-settings-b.port.css`); `Check`, `Select`,
 * `Input`, `Menu` and `Button` of @k2b/ui give the controls.
 */
export default function FormScreen(props: FormScreenProps) {
  const locale = useLocale();
  const t = () => displayMessages.resolve([locale()]).t;
  const tv = () => v2Messages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const toast = useToast();
  const visibilityWords = (visibility: FormVisibility) =>
    ({ required: t().visibilityRequired, visible: t().visibilityVisible, internal: t().visibilityInternal })[visibility];
  const [settings, setSettings] = createSignal(props.settings);
  const change = (next: FormSettings) => {
    setSettings(next);
    props.onChange?.(next);
  };
  const field = (id: string) => props.config.fields.find((entry) => entry.id === id);
  const setVisibility = (id: string, visibility: FormVisibility) =>
    change({ ...settings(), fields: settings().fields.map((entry) => (entry.id === id ? { ...entry, visibility } : entry)) });
  const move = (id: string, over: string | undefined) => {
    if (!over || over === id) return;
    const list = [...settings().fields];
    const from = list.findIndex((entry) => entry.id === id);
    const to = list.findIndex((entry) => entry.id === over);
    if (from < 0 || to < 0) return;
    const [moved] = list.splice(from, 1);
    if (moved) list.splice(to, 0, moved);
    change({ ...settings(), fields: list });
  };
  const sortable = dnd.create<string, string, null>({ onDrop: ({ active, over }) => move(active.id, over?.id) });
  onCleanup(() => sortable.destroy());
  const copy = async () => {
    await navigator.clipboard.writeText(`https://${settings().link}`);
    toast(t().copied);
  };
  const shown = () => settings().fields.filter((entry) => entry.visibility !== "internal");
  const title = () => tv().configTitle({ table: props.config.name });

  return (
    <GridsV2Frame base={props.base} current={props.config.id}>
      <Pane label={title()} scrollKey="grids-config-formular">
        <Canvas label={title()}>
          <div class="gv-cfg">
            <ConfigHead
              locale={locale()}
              base={props.base}
              table={{ ...props.config, changed: undefined, fields: props.config.fields.length }}
              tab="formular"
              facts={[
                { label: tv().records, value: number(props.config.records) },
                { label: t().received, value: `${number(props.received)} ${t().inDays({ days: 30 })}` },
              ]}
            />
            <div class="gs-tset" data-form="">
              <div class="gs-content">
                <section class="gs-sec" aria-label={t().publicHeading}>
                  <div class="gs-shead">
                    <div>
                      <h2>{t().publicHeading}</h2>
                      <p class="gs-desc">{t().publicText({ table: props.config.name })}</p>
                    </div>
                    <div class="gs-act">
                      <Check
                        switch
                        label={<span class="gs-sr">{t().publicSwitch}</span>}
                        checked={settings().public}
                        onChange={(value) => change({ ...settings(), public: value })}
                      />
                    </div>
                  </div>
                  <Show when={settings().public}>
                    <div class="gs-link">
                      <Icon name="world" />
                      <span class="gs-link-text">{settings().link}</span>
                      <Button icon="copy" onClick={() => void copy()}>
                        {t().copy}
                      </Button>
                    </div>
                    <SetRow label={t().rate}>
                      <Select
                        label={t().rate}
                        options={RATES.map((count) => ({ value: String(count), label: t().perHour({ count }) }))}
                        value={String(settings().rate)}
                        onChange={(rate) => change({ ...settings(), rate: Number(rate) })}
                      />
                    </SetRow>
                    <SetRow label={t().thanks}>
                      <Input label={t().thanks} value={settings().thanks} onInput={(thanks) => change({ ...settings(), thanks })} />
                    </SetRow>
                  </Show>
                </section>
                <section class="gs-sec" aria-label={t().formFields}>
                  <div class="gs-shead">
                    <h2>{t().formFields}</h2>
                  </div>
                  <ul class="gs-flist" aria-label={t().formFields}>
                    <For each={settings().fields}>
                      {(entry) => (
                        <li
                          class="gs-r"
                          data-over={sortable.overId() === entry.id && sortable.activeId() !== entry.id ? "" : undefined}
                          ref={(element) => {
                            sortable.droppable(element, () => ({ id: entry.id, meta: entry.id }));
                            sortable.draggable(element, () => ({
                              id: entry.id,
                              meta: entry.id,
                              keyboard: true,
                              focusable: false,
                              handleSelector: ".gs-grip",
                              touchAction: "none",
                            }));
                          }}
                        >
                          <button type="button" class="gs-grip" aria-label={t().moveField({ field: field(entry.id)?.name ?? entry.id })}>
                            <Icon name="grip-vertical" />
                          </button>
                          <span class="gs-mark">
                            <Icon name={FIELD_ICONS[field(entry.id)?.type ?? "text"]} />
                          </span>
                          <span class="gs-main">
                            <span class="gs-nm">{field(entry.id)?.name}</span>
                            <Show when={entry.default}>
                              {(value) => <span class="gs-meta">{t().defaultValue({ value: value() })}</span>}
                            </Show>
                          </span>
                          <span class="gs-vis" data-off={entry.visibility === "internal" ? "" : undefined}>
                            <Menu
                              variant="ghost"
                              icon={visibilityIcon[entry.visibility]}
                              label={t().visibilityOf({ field: field(entry.id)?.name ?? entry.id })}
                              items={FORM_VISIBILITIES.map((visibility) => ({
                                label: visibilityWords(visibility),
                                icon: visibilityIcon[visibility],
                                checked: visibility === entry.visibility,
                                onClick: () => setVisibility(entry.id, visibility),
                              }))}
                            >
                              {visibilityWords(entry.visibility)}
                            </Menu>
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </div>
              <aside class="gs-preview" aria-label={t().preview}>
                <p class="gs-tiny">{t().preview}</p>
                {/* a picture of the form as it is sent: its parts are words, not controls */}
                <div class="gs-fprev" role="img" aria-label={settings().heading.title}>
                  <p class="gs-fprev-title">{settings().heading.title}</p>
                  <p>{settings().heading.text}</p>
                  <For each={shown()}>
                    {(entry) => (
                      <div class="gs-fld">
                        <span class="gs-fld-label">
                          {field(entry.id)?.name}
                          <Show when={entry.visibility === "required"}>
                            <em> *</em>
                          </Show>
                        </span>
                        <span class="gs-fld-box" data-long={field(entry.id)?.type === "longtext" ? "" : undefined}>
                          {entry.placeholder}
                        </span>
                      </div>
                    )}
                  </For>
                  <span class="gs-send">{t().send}</span>
                </div>
              </aside>
            </div>
          </div>
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
