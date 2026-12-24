import { Button, Select, useLocale } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type { TableRetention } from "../../../v2/retention-contracts";
import { type RetentionRefusal, retentionApi } from "./retention-api";
import { rulesMessages } from "./rules-messages";
import SetRow from "./SetRow";

/** v3's retention section, drawn inside RulesScreen's Canvas with its existing settings styles. */
export default function RetentionSection(props: {
  base: string;
  table: string;
  initial: TableRetention | null;
  editable: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const locale = useLocale();
  const t = () => rulesMessages.resolve([locale()]).t;
  const [current, setCurrent] = createSignal(props.initial);
  const editable = () => current()?.editable ?? props.editable;
  const [value, setValue] = createSignal(String(props.initial?.policy?.minimumDays ?? "none"));
  const [pending, setPending] = createSignal(false);
  const [problem, setProblem] = createSignal<RetentionRefusal | "unavailable" | undefined>(props.initial ? undefined : "unavailable");
  const [saved, setSaved] = createSignal(false);
  const options = () => {
    // Keep an existing non-preset period visible and unchanged when this screen opens.
    const days = [...new Set([1, 7, 30, 90, 365, 1095, 3650, current()?.policy?.minimumDays].filter((day) => day != null))].sort(
      (a, b) => a - b,
    );
    return [
      { value: "none", label: t().noPeriod },
      ...days.map((days) => ({
        value: String(days),
        label:
          days === 1
            ? t().periodDay
            : days % 365 === 0
              ? t().periodYears({ years: days / 365 })
              : t().periodDays({ days: days.toLocaleString(locale()) }),
      })),
    ];
  };
  const busy = (yes: boolean) => {
    setPending(yes);
    props.onBusy(yes);
  };
  const reload = async () => {
    busy(true);
    const state = await retentionApi.read(props.base, props.table);
    setCurrent(state);
    setSaved(false);
    if (state) {
      setValue(String(state.policy?.minimumDays ?? "none"));
      setProblem(undefined);
    } else setProblem("unavailable");
    busy(false);
  };
  const save = async (value: string) => {
    const state = current();
    if (!state || pending() || !editable() || problem()) return;
    setValue(value);
    setSaved(false);
    busy(true);
    const result = await retentionApi.save(props.base, props.table, {
      tableId: state.tableId,
      revision: state.policy?.revision ?? 0,
      minimumDays: value === "none" ? null : Number(value),
    });
    if (result.ok) {
      setCurrent({ ...state, policy: result.policy });
      setSaved(true);
    } else {
      if (result.reason !== "failed") setValue(String(state.policy?.minimumDays ?? "none"));
      setProblem(result.reason);
    }
    busy(false);
  };
  return (
    <section class="gr-sec" data-port aria-labelledby={`gr-${props.table}-retention`}>
      <div class="gr-shead">
        <h2 id={`gr-${props.table}-retention`}>{t().retain}</h2>
        <p class="gr-desc">{t().retainedContents}</p>
      </div>
      <div class="gr-body">
        <SetRow label={t().trashPeriod} hint={t().periodHint}>
          <Select
            label={t().trashPeriod}
            value={value()}
            options={options()}
            disabled={!editable() || pending() || !!problem()}
            onChange={(value) => void save(value)}
          />
          <span role="status" aria-live="polite">
            {pending() ? t().periodSaving : saved() ? t().periodSaved : ""}
          </span>
        </SetRow>
        <Show when={!editable()}>
          <p class="gr-desc">{t().periodNeedsManage}</p>
        </Show>
        <Show when={problem()}>
          {(reason) => (
            <div class="gr-problem" role="alert">
              <span>
                {reason() === "unavailable"
                  ? t().periodUnavailable
                  : reason() === "failed"
                    ? t().periodFailed
                    : reason() === "needsManage"
                      ? t().periodNeedsManage
                      : reason() === "refused"
                        ? t().periodRefused
                        : t().periodChanged}
              </span>
              <Button disabled={pending()} onClick={() => void reload()}>
                {t().reloadPeriod}
              </Button>
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}
