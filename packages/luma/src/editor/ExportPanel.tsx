import { isComposingKey } from "@k2b/stdlib/browser";
import { Field, Icon, Input, Select, Slider, Text } from "@k2b/ui/v2";
import { createEffect, createResource, For, onCleanup, Show } from "solid-js";
import { type SaveFormat, saveFormats, supportedFormats } from "../save";
import { useMessages, wordsOf } from "./messages";
import { useModel } from "./model";
import type { SizeChoice, SizeField } from "./outputSettings";
import { ExportButton } from "./SaveButton";
import { formatName } from "./values";

/** The focus brings only a field into sight. What belongs to it stands below, where a small place ends. */
const reveal = (last: Element | null | undefined) => {
  const settings = last?.closest(".luma-export");
  if (last && settings)
    settings.scrollTop += Math.max(0, last.getBoundingClientRect().bottom + 4 - settings.getBoundingClientRect().bottom);
};

/** One number for the size, and what is wrong with it. */
const SizeInput = (props: { field: SizeField }) => {
  const t = useMessages();
  const { size } = useModel().output;
  const names = () => ({ edge: t().longEdge, width: t().width, height: t().height });
  let input: HTMLInputElement | undefined;
  createEffect(() => {
    if (size.pointedAt() === props.field) {
      input?.focus();
      size.reached();
    }
    if (!size.isFieldWrong(props.field)) return;
    const revealError = () => reveal(input?.closest(".k2-field"));
    revealError();
    // It stays in sight when the room changes, for example because the person turns the phone, and when its words wrap anew.
    const watch = new ResizeObserver(revealError);
    for (const part of [input?.closest(".luma-export"), input?.closest(".k2-field")]) if (part) watch.observe(part);
    onCleanup(() => watch.disconnect());
  });
  return (
    <Field
      label={names()[props.field]}
      optional="px"
      error={size.isFieldWrong(props.field) ? t().sizeWrong({ longest: size.longest(props.field) }) : undefined}
    >
      <Input
        ref={input}
        inputMode="numeric"
        value={size.text(props.field)}
        onInput={(text) => size.type(props.field, text)}
        onCommit={() => size.finish(props.field)}
      />
    </Field>
  );
};

/** Which lengths limit the size, their numbers, and the size that comes out. */
const Sizes = () => {
  const t = useMessages();
  const { size, result } = useModel().output;
  let sizes: HTMLDivElement | undefined;
  const options = (): { value: SizeChoice; label: string; description?: string }[] => [
    { value: "original", label: t().originalSize },
    { value: "edge", label: t().longEdge },
    { value: "width", label: t().width },
    { value: "height", label: t().height },
    { value: "both", label: t().widthAndHeight, description: t().insideBoth },
  ];
  const choose = (value: string) => {
    const choice = options().find((option) => option.value === value);
    if (!choice) return;
    size.choose(choice.value);
    // The new fields come below the choice, where a small place ends.
    reveal(sizes);
  };
  return (
    <div class="luma-sizes" ref={sizes} data-fields={size.fields().length}>
      <Field label={t().size}>
        <Select value={size.choice()} onChange={choose} options={options()} />
      </Field>
      <For each={size.fields()}>{(field) => <SizeInput field={field} />}</For>
      <span class="luma-hint">{t().result(result())}</span>
    </div>
  );
};

/** The name of the file. Its ending follows the format, so it stands beside the field and nobody can write another one. */
const FileName = () => {
  const t = useMessages();
  const { name } = useModel().output;
  return (
    <div class="luma-file-name">
      <Field label={t().fileName}>
        <Input
          value={name.text()}
          end={name.ending()}
          spellcheck={false}
          autocomplete="off"
          onInput={name.type}
          onCommit={name.finish}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || isComposingKey(event) || !name.takeBack()) return;
            // The key took back the name, so it closes nothing around the field.
            event.preventDefault();
            event.stopPropagation();
          }}
        />
      </Field>
    </div>
  );
};

/** Format, quality, size and name of the file. */
const Settings = () => {
  const t = useMessages();
  const { photo, output } = useModel();
  const { settings, change } = output;
  // Every browser saves JPEG and PNG; the answer decides about WebP.
  const [formats] = createResource(supportedFormats, { initialValue: ["image/jpeg", "image/png"] satisfies SaveFormat[] });
  const keepsFormat = output.own === photo.type;
  const descriptions = (): Record<SaveFormat, string> => ({
    "image/jpeg": t().formatJpeg,
    "image/png": t().formatPng,
    "image/webp": t().formatWebp,
  });
  const choose = (value: string) => change({ format: saveFormats.find((format) => format === value) });
  return (
    <>
      <Field label={t().format} hint={keepsFormat ? undefined : t().otherFormat({ format: formatName(photo.type) })}>
        <Select
          value={settings().format ?? (keepsFormat ? "same" : output.own)}
          onChange={choose}
          options={[
            ...(keepsFormat ? [{ value: "same", label: `${t().sameFormat} (${formatName(photo.type)})` }] : []),
            ...formats.latest.map((format) => ({ value: format, label: formatName(format), description: descriptions()[format] })),
          ]}
        />
      </Field>
      <Show when={output.format() !== "image/png"} fallback={<Text>{t().lossless}</Text>}>
        <Field label={t().quality}>
          <Slider
            min={40}
            max={100}
            value={Math.round(settings().quality * 100)}
            resetValue={90}
            unit="%"
            onChange={(value) => change({ quality: value / 100 })}
          />
        </Field>
      </Show>
      <Sizes />
      <FileName />
    </>
  );
};

/** What the file will be, what it will not have, and the way to it. The button stays in sight while the settings scroll. */
export const ExportPanel = () => {
  const t = useMessages();
  const { lacksMarks, view, exporting } = useModel();
  const Metadata = () => <span class="luma-hint">{t().metadata}</span>;
  const Hidden = () => (
    <Show when={lacksMarks()}>
      <span class="luma-hidden">
        <Icon name="eye-off" />
        {wordsOf(t(), exporting.isSave()).notInFile}
      </span>
    </Show>
  );
  const isSmall = () => view.narrow() || view.low();
  return (
    <>
      <div class="luma-export">
        {/* In a low place, only the button keeps its height, so the notice comes first instead of beside it. */}
        <Show when={view.low()}>
          <Hidden />
        </Show>
        <Settings />
        <Show when={isSmall()}>
          <Metadata />
        </Show>
      </div>
      <div class="luma-foot">
        <Show when={!view.low()}>
          <Hidden />
        </Show>
        <ExportButton />
        <Show when={!isSmall()}>
          <Metadata />
        </Show>
      </div>
    </>
  );
};
