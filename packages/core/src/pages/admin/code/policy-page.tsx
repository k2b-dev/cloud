import { For, type JSX, Show } from "solid-js";
import type { CodePolicyRow, CodePolicyRule } from "../../../code/policy-contracts";
import { codeAreaHref } from "./area";
import {
  type CodePolicyEditor,
  type CodePolicyEditorProps,
  cellOf,
  createPolicyEditor,
  NET_ROWS,
  PAGE_ROWS,
  PolicyNotices,
  READ_ROWS,
  withCell,
} from "./policy-editor";

/** The editor of the default or of one group's rules, drawn as the mockup does, for the screen's Canvas. */
export default function CodePolicyEditorView(props: CodePolicyEditorProps & { pausedHref: string; lead?: JSX.Element }) {
  return <PolicyForm editor={createPolicyEditor(props)} pausedHref={props.pausedHref} lead={props.lead} />;
}

/**
 * The policy as the mockup draws it (cloud-dev/code-admin v13 `#policy`, `#policy-save`, `#group`): the preset, the rows
 * of pages and of network and AI with what follows from each and its values side by side, reading and changing folded
 * under one line, what always needs a person, and at the foot of the column what the draft pauses with Discard and
 * Save. It stands inside the screen's Canvas (`.cpo-main`); the decisions and their recovery live in the editor.
 */
export function PolicyForm(props: { editor: CodePolicyEditor; pausedHref: string; lead?: JSX.Element }) {
  const e = props.editor;
  const t = e.t;

  /** One row: its name and use, what follows from it (or the default for a group), its values, and the groups that differ. */
  const PolicyRow = (row: CodePolicyRow) => {
    const name = `code-policy-${e.groupId ?? "default"}-${row}`;
    const current = () => cellOf(e.draft(), e.groupId, row);
    const changed = () => e.changedRows().includes(row);
    const deviations = () =>
      e.groupId
        ? []
        : e
            .draft()
            .rules.filter(
              (rule): rule is CodePolicyRule & { groupId: string } =>
                rule.groupId !== null && rule.row === row && e.groupName(rule.groupId) !== null,
            );
    return (
      <div class="cpo-prow">
        <div>
          <div class="cpo-lbl" id={`${name}-label`}>
            {t().rowLabel({ row })}
            <Show when={!e.groupId}>
              <span class="cpo-use">{t().usage({ n: e.usage[row] ?? 0 })}</span>
            </Show>
          </div>
          <p class="cpo-cons">
            {e.groupId ? t().defaultIs({ value: e.cellLabel(cellOf(e.draft(), null, row)) }) : t().policyConsequence({ row })}
          </p>
        </div>
        <div>
          <fieldset class="cpo-choice" role="radiogroup" aria-labelledby={`${name}-label`} disabled={e.saving()}>
            <For each={e.columns()}>
              {(cell) => (
                <label data-never={cell === "never" ? "" : undefined} data-changed={changed() ? "" : undefined}>
                  <input
                    type="radio"
                    name={name}
                    value={cell}
                    checked={current() === cell}
                    onChange={() => e.edit(withCell(e.draft(), e.groupId, row, cell))}
                  />
                  {e.cellLabel(cell)}
                </label>
              )}
            </For>
          </fieldset>
          <Show when={changed()}>
            <p class="cpo-was">{t().before({ value: e.cellLabel(cellOf(e.baseline(), e.groupId, row)) })}</p>
          </Show>
        </div>
        <Show when={deviations().length}>
          <p class="cpo-grp">
            <i class="ti ti-users-group" aria-hidden="true" />
            <For each={deviations()}>
              {(rule, index) => (
                <>
                  <Show when={index() > 0}>
                    <span aria-hidden="true">·</span>
                  </Show>
                  <span>
                    {t().groupWord}{" "}
                    <a class="cpo-link" href={codeAreaHref({ sec: "groups", id: rule.groupId })}>
                      {e.groupName(rule.groupId)}
                    </a>
                    : {t().value({ value: rule.value })}
                  </span>
                </>
              )}
            </For>
          </p>
        </Show>
      </div>
    );
  };

  return (
    <>
      <div class="cpo-notices">
        <PolicyNotices editor={e} pausedHref={props.pausedHref} />
      </div>
      {props.lead}
      <Show when={!e.groupId}>
        <section class="cpo-sec">
          <h2 id="code-policy-preset-label">{t().presets}</h2>
          <fieldset class="cpo-presets" role="radiogroup" aria-labelledby="code-policy-preset-label" disabled={e.saving()}>
            <For each={["off", "admin", "open", "custom"] as const}>
              {(preset) => (
                <label>
                  <input
                    type="radio"
                    name="code-policy-preset"
                    value={preset}
                    checked={e.draft().preset === preset}
                    // "Custom" follows from changing a row; it is no preset to choose
                    disabled={preset === "custom"}
                    onChange={() => e.choosePreset(preset)}
                  />
                  <span>
                    <span class="cpo-t1">{e.presetLabel(preset)}</span>
                    <span class="cpo-t2">{e.presetSub(preset)}</span>
                  </span>
                </label>
              )}
            </For>
          </fieldset>
          <p class="cpo-note">
            {t().presetsNote}{" "}
            <a class="cpo-link" href={codeAreaHref({ sec: "groups" })}>
              {t().groups}
            </a>
            .<Show when={e.draft().preset !== e.baseline().preset}> {t().before({ value: e.presetLabel(e.baseline().preset) })}</Show>
          </p>
        </section>
      </Show>
      <section class="cpo-sec">
        <h2>{t().grpPages}</h2>
        <For each={PAGE_ROWS}>{(row) => PolicyRow(row)}</For>
      </section>
      <section class="cpo-sec">
        <h2>{t().grpNetAi}</h2>
        <For each={NET_ROWS}>{(row) => PolicyRow(row)}</For>
      </section>
      <section class="cpo-sec">
        <details class="cpo-fold" open={READ_ROWS.some((row) => e.changedRows().includes(row)) || undefined}>
          <summary>
            <h2>{t().grpReadChange}</h2>
            <span class="cpo-muted">{t().rowsCount({ n: READ_ROWS.length })}</span>
            <span class="cpo-end">
              <span class="cpo-show">{t().show}</span>
              <span class="cpo-hide">{t().hide}</span>
              <i class="ti ti-chevron-down cpo-chev" aria-hidden="true" />
            </span>
          </summary>
          <p class="cpo-muted">{e.foldedSummary()}</p>
          <For each={READ_ROWS}>{(row) => PolicyRow(row)}</For>
        </details>
      </section>
      <Show
        when={e.groupId}
        fallback={
          <section class="cpo-sec">
            <h2>{t().alwaysHuman}</h2>
            <p class="cpo-lead">{t().alwaysHumanSub}</p>
            <p class="cpo-fixed">
              {e
                .askRows()
                .map((row) => t().rowLabel({ row }))
                .join(" · ")}
            </p>
          </section>
        }
      >
        <section class="cpo-sec">
          <p class="cpo-muted">{t().groupAppNote}</p>
        </section>
      </Show>
      <div class="cpo-spacer" />
      <Show when={e.dirty()}>
        <div class="cpo-unsaved">
          <div class="cpo-w">
            <b>{t().changes({ n: e.changedRows().length || 1 })}</b>
            <p class="cpo-m" aria-live="polite">
              {e.affected()}
            </p>
          </div>
          <button type="button" class="cpo-btn" disabled={e.saving()} onClick={() => e.edit(e.baseline())}>
            {t().discard}
          </button>
          <button
            type="button"
            class="cpo-btn"
            data-primary=""
            aria-busy={e.saving() || undefined}
            disabled={!e.ready() || e.saving()}
            onClick={() => void e.save()}
          >
            {e.pauses() > 0 ? t().saveAndPause({ n: e.pauses() }) : t().saveNow}
          </button>
        </div>
      </Show>
    </>
  );
}
