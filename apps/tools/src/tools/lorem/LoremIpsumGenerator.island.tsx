import { Button, Choice, Field, Prose, Section, Slider, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onMount } from "solid-js";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import { useToolCopy } from "../../frame/tool-copy";
import type { Site } from "../../site";
import { loremMessages } from "./messages";
import { type Mode, maxCount, placeholderText } from "./words";

export default function LoremIpsumGenerator(props: { site: Site }) {
  const locale = useLocale();
  const t = () => loremMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const copy = useToolCopy();
  const [mode, setMode] = createSignal<Mode>("paragraphs");
  const [count, setCount] = createSignal(3);
  const [nonce, setNonce] = createSignal(0);
  // The words are random, so they come with the browser; the server's picture shows the empty result.
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  // a number of words is more than there can be paragraphs; the slider and the text stop at the same place
  const amount = () => Math.min(count(), maxCount[mode()]);
  const paragraphs = createMemo(() => {
    nonce();
    return mounted() ? placeholderText(mode(), amount()) : [];
  });
  const countDescription = () =>
    mode() === "paragraphs"
      ? t().countDescriptionParagraphs
      : mode() === "sentences"
        ? t().countDescriptionSentences
        : t().countDescriptionWords;
  const copyAction = () => ({ label: t().copyText, icon: "copy", onClick: () => void copy(paragraphs().join("\n\n")) });
  return (
    <ToolScreen
      site={props.site}
      primary={copyAction()}
      end={
        <>
          <Button icon="refresh" onClick={() => setNonce((value) => value + 1)}>
            {t().regenerate}
          </Button>
          <Button variant="primary" icon="copy" floats onClick={copyAction().onClick}>
            {t().copyText}
          </Button>
        </>
      }
    >
      <ToolPane
        lead="input"
        scrollKey="tools-lorem"
        label={w().result}
        input={
          <Section icon="adjustments-horizontal" title={w().settings} measure>
            <Field label={w().kind}>
              <Choice
                name="lorem-mode"
                value={mode()}
                onChange={(value) => setMode(value as Mode)}
                options={[
                  { value: "paragraphs", label: t().paragraphs },
                  { value: "sentences", label: t().sentences },
                  { value: "words", label: t().words },
                ]}
              />
            </Field>
            <Field label={t().count} hint={countDescription()} optional={`1–${maxCount[mode()]}`}>
              <Slider min={1} max={maxCount[mode()]} value={amount()} onChange={setCount} />
            </Field>
          </Section>
        }
        result={
          // a text to read, in paragraphs: it keeps the reading measure, as the options above it
          <Section icon="align-left" title={w().result} measure>
            <Prose>
              <For each={paragraphs()}>{(paragraph) => <p>{paragraph}</p>}</For>
            </Prose>
          </Section>
        }
      />
    </ToolScreen>
  );
}
