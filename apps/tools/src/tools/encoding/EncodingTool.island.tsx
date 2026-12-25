import { Choice, Facts, Field, Input, Section, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { toolMessages } from "../../frame/messages";
import ToolScreen, { ToolPane } from "../../frame/ToolScreen";
import type { Site } from "../../site";
import { decode, encode, type Format } from "./codec";
import { encodingMessages } from "./messages";

type Direction = "encode" | "decode";

const FORMAT_NAMES: Record<Format, string> = { base64: "Base64", hex: "Hex", base32: "Base32" };

export default function EncodingTool(props: { site: Site }) {
  const locale = useLocale();
  const t = () => encodingMessages.resolve([locale()]).t;
  const w = () => toolMessages.resolve([locale()]).t;
  const [direction, setDirection] = createSignal<Direction>("encode");
  const [format, setFormat] = createSignal<Format>("base64");
  const [input, setInput] = createSignal("");
  const name = () => FORMAT_NAMES[format()];
  const result = createMemo((): { output: string; error?: string } => {
    const text = input();
    if (!text) return { output: "" };
    if (direction() === "encode") return { output: encode(format(), text) };
    const decoded = decode(format(), text);
    if (decoded.ok) return { output: decoded.text };
    return { output: "", error: decoded.reason === "format" ? t().invalidInput({ format: name() }) : t().notText };
  });
  const outputLabel = () => (direction() === "encode" ? t().formatOutputLabel({ format: name() }) : t().decodedText);
  return (
    <ToolScreen site={props.site}>
      <ToolPane
        lead="input"
        scrollKey="tools-encoding"
        label={w().result}
        input={
          <Section icon="cursor-text" title={w().input} measure>
            <Field.Row>
              <Field label={w().direction}>
                <Choice
                  name="encoding-direction"
                  value={direction()}
                  onChange={(value) => setDirection(value as Direction)}
                  options={[
                    { value: "encode", label: t().encode },
                    { value: "decode", label: t().decode },
                  ]}
                />
              </Field>
              <Field label={w().format}>
                <Choice
                  name="encoding-format"
                  value={format()}
                  onChange={(value) => setFormat(value as Format)}
                  options={[
                    { value: "base64", label: "Base64" },
                    { value: "hex", label: "Hex" },
                    { value: "base32", label: "Base32" },
                  ]}
                />
              </Field>
            </Field.Row>
            <Field
              label={direction() === "encode" ? t().inputTextLabel : t().formatInputLabel({ format: name() })}
              hint={direction() === "encode" ? t().encodeDescription : t().decodeDescription({ format: name() })}
              error={result().error}
            >
              <Input
                multiline
                autocomplete="off"
                spellcheck={false}
                placeholder={direction() === "encode" ? t().encodePlaceholder : t().decodePlaceholder}
                value={input()}
                onInput={setInput}
              />
            </Field>
          </Section>
        }
        result={
          <Section icon="transform" title={w().result} summary={result().output ? undefined : w().nothingYet} measure>
            <Show when={result().output}>
              <Facts items={[{ label: outputLabel(), value: result().output, mono: true, copy: result().output }]} />
            </Show>
          </Section>
        }
      />
    </ToolScreen>
  );
}
