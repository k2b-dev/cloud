import type { AiProvider } from "@k2b/cloud/shared";
import { announce, Choice, Notice, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, For, type JSX, on } from "solid-js";
import { revealError } from "../_area/reveal-error";
import type { AiAdminConflict } from "./client";
import { conflictingFields, DEFAULT_CONFLICT_CHOICE, mergeDrafts } from "./merge-drafts";
import { aiAreaMessages } from "./messages";
import { formatAiTime } from "./presentation";
import { storedProvider } from "./provider-dialogs";

/**
 * The conflict state: who saved first and when, the two ways out, and under it a choice for every field both
 * changed (mine by default). The form below stays as the person left it until they decide. The notice comes into view
 * and is announced by itself, because the button that led to it may stand far from it. `moved` is the provider stored
 * now if it is another one than the person saw: the notice names it, and merging sends nothing to it yet.
 */
export function ConflictNotice<T extends Record<string, unknown>>(props: {
  conflict: AiAdminConflict;
  moved?: AiProvider | false;
  fields: { key: keyof T; label: string; format?: (value: unknown) => string }[];
  base: T;
  mine: T;
  theirs: T;
  busy?: boolean;
  onMerge: (merged: T) => void;
  onDiscard: () => void;
}): JSX.Element {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  const [choices, setChoices] = createSignal<Partial<Record<keyof T, "mine" | "theirs">>>({});
  const keys = () => props.fields.map((field) => field.key);
  const overlapping = () =>
    props.fields.filter((field) => conflictingFields(props.base, props.mine, props.theirs, keys()).includes(field.key));
  const show = (field: (typeof props.fields)[number], value: unknown) => {
    const text = field.format ? field.format(value) : value === null || value === undefined || value === "" ? "" : String(value);
    return text || t().emptyValue;
  };
  const name = () => props.conflict.changedBy?.name;
  const title = () =>
    name() ? t().conflictTitle({ name: name()!, time: formatAiTime(locale(), props.conflict.changedAt) }) : t().conflictTitleUnknown;
  let notice: HTMLDivElement | undefined;
  createEffect(
    on(
      () => props.conflict,
      () => {
        announce(title(), { assertive: true });
        revealError(() => notice);
      },
    ),
  );
  return (
    <>
      <div ref={notice}>
        <Notice
          tone="warn"
          icon="git-merge"
          title={title()}
          // on a line of their own: beside the title, two long names leave no room for it in a dialog or on a phone
          deeds={[
            {
              label: t().conflictMerge,
              disabled: props.busy,
              onClick: () => props.onMerge(mergeDrafts(props.base, props.mine, props.theirs, keys(), choices())),
            },
            { label: t().conflictDiscard, danger: true, disabled: props.busy, onClick: props.onDiscard },
          ]}
        >
          {props.moved ? `${t().conflictSub} ${storedProvider(t(), props.moved)}` : t().conflictSub}
        </Notice>
      </div>
      <For each={overlapping()}>
        {(field) => (
          <Choice
            name={`conflict-${String(field.key)}`}
            label={field.label}
            value={choices()[field.key] ?? DEFAULT_CONFLICT_CHOICE}
            onChange={(value) => setChoices((current) => ({ ...current, [field.key]: value === "theirs" ? "theirs" : "mine" }))}
            options={[
              { value: "mine", label: t().conflictMine({ value: show(field, props.mine[field.key]) }) },
              {
                value: "theirs",
                label: name()
                  ? t().conflictTheirs({ name: name()!, value: show(field, props.theirs[field.key]) })
                  : t().conflictTheirsUnknown({ value: show(field, props.theirs[field.key]) }),
              },
            ]}
          />
        )}
      </For>
    </>
  );
}
