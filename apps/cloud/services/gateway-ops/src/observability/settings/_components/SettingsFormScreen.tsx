import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { Bar, Canvas, Input, type NavProps, Pane, TagsInput } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { areaMessages } from "../../_components/area-messages";
import { SettingsOutcome, UnreadableValues } from "../../_components/SettingsOutcome";
import { SettingsSaveBar } from "../../_components/SettingsSaveBar";
import { type GeneralValues, KEYS, RETENTION_KEYS, useGeneralForm } from "../GeneralForm";
import { SettingsTabs } from "./SettingsTabs";

export type SettingsFormScreenProps = {
  nav: NavProps;
  values: GeneralValues;
  unreadable: Partial<Record<keyof GeneralValues, boolean>>;
};

/**
 * The health check and the retention of operational data, ported from the approved mockup (cloud-dev/v2-gwops-rest
 * v7, 05-general): one form in two sections, each section named with its purpose on the left and its settings as rows
 * on the right (label and hint, the control at a fixed width), saved once from the head.
 */
export default function SettingsFormScreen(props: SettingsFormScreenProps) {
  const locale = useLocale();
  const t = () => areaMessages.resolve([locale()]).t;
  const f = useGeneralForm({ values: props.values, unreadable: props.unreadable });
  const error = (key: keyof GeneralValues) => f.form.errors()[key] ?? f.refused()[key];
  return (
    <AdminWorkspace nav={props.nav} head={<Bar start={<SettingsTabs current="general" />} end={<SettingsSaveBar />} />}>
      <Pane label={t().generalShort}>
        <Canvas label={t().generalShort}>
          <div class="gw-gs">
            <SettingsOutcome outcome={f.form.outcome()} partial={f.partial()} onRetry={() => void f.form.save()} />
            <UnreadableValues
              keys={KEYS.filter((key) => f.unreadable()[key])}
              label={f.label}
              replace={f.replace()}
              onReplace={(key, checked) => f.setReplace({ ...f.replace(), [key]: checked })}
              disabled={f.form.saving()}
            />
            <section class="gw-gs-sec" aria-label={t().healthCheck}>
              <div class="gw-gs-shead">
                <h2>{t().healthCheck}</h2>
                <p>{t().healthCheckDescription}</p>
              </div>
              <div class="gw-gs-rows">
                <div class="gw-gs-set">
                  <div class="gw-gs-sl">
                    <b>{t().checkSchedule}</b>
                    <span>{t().checkScheduleHelp}</span>
                  </div>
                  <div class="gw-gs-ctl">
                    <Input
                      label={t().checkSchedule}
                      value={f.form.draft().schedule}
                      onInput={(schedule) => f.update({ schedule })}
                      disabled={f.disabled("schedule")}
                    />
                    <Show when={error("schedule")}>
                      {(message) => (
                        <p class="gw-gs-err" role="alert">
                          {message()}
                        </p>
                      )}
                    </Show>
                  </div>
                </div>
                <div class="gw-gs-set">
                  <div class="gw-gs-sl">
                    <b>{t().webhookTargets}</b>
                    <span>{t().webhookTargetsHelp}</span>
                  </div>
                  <div class="gw-gs-ctl">
                    <TagsInput
                      label={t().webhookTargets}
                      value={f.form.draft().targets}
                      placeholder={t().webhookTargetsPlaceholder.split(", ")[0]}
                      disabled={f.disabled("targets")}
                      onChange={(targets) => f.update({ targets: targets.map((target) => target.trim()).filter(Boolean) })}
                    />
                    <Show when={error("targets")}>
                      {(message) => (
                        <p class="gw-gs-err" role="alert">
                          {message()}
                        </p>
                      )}
                    </Show>
                  </div>
                </div>
              </div>
            </section>
            <section class="gw-gs-sec" aria-label={t().retention}>
              <div class="gw-gs-shead">
                <h2>{t().retention}</h2>
                <p>{t().retentionDescription}</p>
              </div>
              <div class="gw-gs-rows">
                <For each={RETENTION_KEYS}>
                  {(key) => (
                    <div class="gw-gs-set">
                      <div class="gw-gs-sl">
                        <b>{f.label(key)}</b>
                        <span>{f.help(key)}</span>
                      </div>
                      <div class="gw-gs-ctl">
                        <div class="gw-gs-unit">
                          <span class="gw-gs-num">
                            <Input
                              type="number"
                              min={1}
                              label={`${f.label(key)} (${t().days})`}
                              value={f.days()[key] ?? String(f.form.draft()[key])}
                              onInput={(text) => {
                                const value = text.trim() === "" ? Number.NaN : Number(text);
                                // the field keeps what was typed until it is a whole number again
                                f.setDays((current) => ({ ...current, [key]: Number.isInteger(value) ? undefined : text }));
                                f.update({ [key]: value });
                              }}
                              disabled={f.disabled(key)}
                            />
                          </span>
                          <span aria-hidden="true">{t().days}</span>
                        </div>
                        <Show when={error(key)}>
                          {(message) => (
                            <p class="gw-gs-err" role="alert">
                              {message()}
                            </p>
                          )}
                        </Show>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </section>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
