import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Facts, Failed, Field, Input, Section } from "@k2b/ui/v2";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { checksums, hashText } from "../../checksums";
import ToolsScreen, { ToolPane } from "../ToolsScreen";
import { toolsWorkspaceMessages } from "../tools-messages";

export const hashMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      failed: "Could not calculate the checksums.",
      inputDescription: "The text will be hashed in real-time as you type",
      inputPlaceholder: "Text to hash...",
      notCryptographic: "Not cryptographic",
    },
    de: {
      failed: "Die Prüfsummen konnten nicht berechnet werden.",
      inputDescription: "Der Hash wird während der Eingabe aktualisiert",
      inputPlaceholder: "Text zum Hashen...",
      notCryptographic: "Nicht kryptografisch",
    },
  },
});

export default function HashGenerator() {
  const locale = useLocale();
  const t = () => hashMessages.resolve([locale()]).t;
  const w = () => toolsWorkspaceMessages.resolve([locale()]).t;
  const [input, setInput] = createSignal("");
  const [values, setValues] = createSignal<string[]>([]);
  const [failed, setFailed] = createSignal(false);
  const [retry, setRetry] = createSignal(0);
  createEffect(() => {
    const text = input();
    retry();
    setValues([]);
    setFailed(false);
    if (!text) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    void Promise.all(checksums.map(({ id }) => hashText(id, text))).then(
      (next) => {
        if (active) setValues(next);
      },
      () => {
        if (active) setFailed(true);
      },
    );
  });
  return (
    <ToolsScreen tool="hash">
      <ToolPane
        lead="input"
        scrollKey="tools-hash"
        label={w().result}
        input={
          <Section title={w().input} measure>
            <Field hint={t().inputDescription}>
              <Input multiline label={w().input} placeholder={t().inputPlaceholder} value={input()} onInput={setInput} />
            </Field>
          </Section>
        }
        result={
          <Section title={w().result} summary={input() ? undefined : w().nothingYet} measure>
            <Show when={!failed()} fallback={<Failed text={t().failed} onRetry={() => setRetry((n) => n + 1)} />}>
              <Facts
                items={checksums.map(({ id, label }, index) => ({
                  label,
                  value: values()[index] ?? (input() ? "…" : "–"),
                  hint: id === "fnv1a" ? t().notCryptographic : undefined,
                  mono: true,
                  copy: values()[index],
                }))}
              />
            </Show>
          </Section>
        }
      />
    </ToolsScreen>
  );
}
