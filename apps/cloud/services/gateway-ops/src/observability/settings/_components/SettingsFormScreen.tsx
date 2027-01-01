import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { Bar, Input, type NavProps, Pane, Setting, SettingsCategory, TagsInput } from "@k2b/ui/v2";
import { For } from "solid-js";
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

/** The health check and the retention of operational data: one form in two categories, saved once from the head. */
export default function SettingsFormScreen(props: SettingsFormScreenProps) {
  const locale = useLocale();
  const t = () => areaMessages.resolve([locale()]).t;
  const f = useGeneralForm({ values: props.values, unreadable: props.unreadable });
  const error = (key: keyof GeneralValues) => f.form.errors()[key] ?? f.refused()[key];
  // an unreadable stored value has no readable value before it, the notice above names it
  const was = <K extends keyof GeneralValues>(key: K, show: (value: GeneralValues[K]) => string) => {
    const stored = f.form.stored()[key];
    return f.unreadable()[key] || JSON.stringify(f.form.draft()[key]) === JSON.stringify(stored) ? undefined : show(stored);
  };
  return (
    <AdminWorkspace nav={props.nav} head={<Bar start={<SettingsTabs current="general" />} end={<SettingsSaveBar />} />}>
      <Pane label={t().generalShort}>
        <SettingsOutcome outcome={f.form.outcome()} partial={f.partial()} onRetry={() => void f.form.save()} />
        <UnreadableValues
          keys={KEYS.filter((key) => f.unreadable()[key])}
          label={f.label}
          replace={f.replace()}
          onReplace={(key, checked) => f.setReplace({ ...f.replace(), [key]: checked })}
          disabled={f.form.saving()}
        />
        <SettingsCategory title={t().healthCheck} summary={t().healthCheckDescription}>
          <Setting
            name="schedule"
            label={t().checkSchedule}
            hint={t().checkScheduleHelp}
            error={error("schedule")}
            was={was("schedule", (value) => value)}
          >
            <Input value={f.form.draft().schedule} onInput={(schedule) => f.update({ schedule })} disabled={f.disabled("schedule")} />
          </Setting>
          <Setting
            name="targets"
            label={t().webhookTargets}
            hint={t().webhookTargetsHelp}
            error={error("targets")}
            was={was("targets", (value) => value.join(", ") || "–")}
          >
            <TagsInput
              value={f.form.draft().targets}
              placeholder={t().webhookTargetsPlaceholder.split(", ")[0]}
              disabled={f.disabled("targets")}
              onChange={(targets) => f.update({ targets: targets.map((target) => target.trim()).filter(Boolean) })}
            />
          </Setting>
        </SettingsCategory>
        <SettingsCategory title={t().retention} summary={t().retentionDescription}>
          <For each={RETENTION_KEYS}>
            {(key) => (
              <Setting
                name={key}
                label={f.label(key)}
                hint={f.help(key)}
                error={error(key)}
                was={was(key, (value) => `${value} ${t().days}`)}
              >
                <Input
                  type="number"
                  min={1}
                  end={t().days}
                  value={f.days()[key] ?? String(f.form.draft()[key])}
                  onInput={(text) => {
                    const value = text.trim() === "" ? Number.NaN : Number(text);
                    // the field keeps what was typed until it is a whole number again
                    f.setDays((current) => ({ ...current, [key]: Number.isInteger(value) ? undefined : text }));
                    f.update({ [key]: value });
                  }}
                  disabled={f.disabled(key)}
                />
              </Setting>
            )}
          </For>
        </SettingsCategory>
      </Pane>
    </AdminWorkspace>
  );
}
