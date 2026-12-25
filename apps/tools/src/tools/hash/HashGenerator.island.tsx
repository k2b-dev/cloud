import { Facts, Failed, Field, Input, Notice, Section, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import type { Site } from "../../site";
import { checksums, hashText } from "./checksums";
import { hashMessages } from "./messages";

export default function HashGenerator(props: { site: Site }) {
  const locale = useLocale();
  const t = () => hashMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const [input, setInput] = createSignal("");
  const [values, setValues] = createSignal<string[]>([]);
  const [failed, setFailed] = createSignal(false);
  const [retry, setRetry] = createSignal(0);
  // without `crypto.subtle` only FNV-1a can be calculated
  const [subtle, setSubtle] = createSignal(true);
  onMount(() => setSubtle(!!globalThis.crypto?.subtle));
  const shown = () => checksums.filter(({ id }) => subtle() || id === "fnv1a");
  createEffect(() => {
    const text = input();
    const list = shown();
    retry();
    setValues([]);
    setFailed(false);
    if (!text) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    void Promise.all(list.map(({ id }) => hashText(id, text))).then(
      (next) => {
        if (active) setValues(next);
      },
      () => {
        if (active) setFailed(true);
      },
    );
  });
  return (
    <ToolScreen site={props.site}>
      <ToolPane
        lead="input"
        scrollKey="tools-hash"
        label={w().result}
        input={
          <>
            <Show when={!subtle()}>
              <Notice tone="bad">{t().unavailable}</Notice>
            </Show>
            <Section icon="cursor-text" title={w().input} measure>
              <Field hint={t().inputDescription}>
                <Input
                  multiline
                  autocomplete="off"
                  spellcheck={false}
                  label={w().input}
                  placeholder={t().inputPlaceholder}
                  value={input()}
                  onInput={setInput}
                />
              </Field>
            </Section>
          </>
        }
        result={
          <Section icon="hash" title={w().result} summary={input() ? undefined : w().nothingYet} measure>
            <Show when={!failed()} fallback={<Failed text={t().failed} onRetry={() => setRetry((n) => n + 1)} />}>
              <Show when={input()}>
                <Facts
                  items={shown().map(({ id, label }, index) => ({
                    label,
                    value: values()[index] ?? "…",
                    hint: id === "fnv1a" ? t().notCryptographic : undefined,
                    mono: true,
                    copy: values()[index],
                  }))}
                />
              </Show>
            </Show>
          </Section>
        }
      />
    </ToolScreen>
  );
}
