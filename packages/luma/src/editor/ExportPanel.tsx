import { Field, Icon, Input, Select, Slider, Text } from "@k2b/ui/v2";
import { createEffect, createResource, onCleanup, Show } from "solid-js";
import { type SaveFormat, saveFormats, supportedFormats } from "../save";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { SaveButton } from "./SaveButton";
import { formatName } from "./values";

/** Format, quality and size of the file. The size stands at the top as well, beside the name. */
const Settings = () => {
  const t = useMessages();
  const { photo, output } = useModel();
  const { settings, change, edge } = output;
  // Every browser saves JPEG and PNG; the answer decides about WebP.
  const [formats] = createResource(supportedFormats, { initialValue: ["image/jpeg", "image/png"] satisfies SaveFormat[] });
  const keepsFormat = output.own === photo.type;
  const descriptions = (): Record<SaveFormat, string> => ({
    "image/jpeg": t().formatJpeg,
    "image/png": t().formatPng,
    "image/webp": t().formatWebp,
  });
  let field: HTMLInputElement | undefined;
  /** The focus brings only the field into sight. What is wrong stands under it, where a small place ends. */
  const revealError = () => {
    const settings = field?.closest(".luma-export");
    const end = field?.closest(".k2-field")?.getBoundingClientRect().bottom;
    if (settings && end) settings.scrollTop += Math.max(0, end + 4 - settings.getBoundingClientRect().bottom);
  };
  createEffect(() => {
    if (edge.pointedAt()) {
      field?.focus();
      edge.reached();
    }
    if (!edge.isWrong()) return;
    revealError();
    // It stays in sight when the room changes, for example because the person turns the phone.
    const settings = field?.closest(".luma-export");
    if (!settings) return;
    const watch = new ResizeObserver(revealError);
    watch.observe(settings);
    onCleanup(() => watch.disconnect());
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
      <Field
        label={t().longEdge}
        optional="px"
        hint={t().result(output.result())}
        error={edge.isWrong() ? t().longEdgeWrong({ longest: output.longest() }) : undefined}
        action={edge.isFull() ? undefined : { label: t().fullSize, onClick: edge.reset }}
      >
        <Input ref={field} inputMode="numeric" value={edge.text()} onInput={edge.type} onCommit={edge.finish} />
      </Field>
    </>
  );
};

/** What the file will be, what it will not have, and the way to save. The button stays in sight while the settings scroll. */
export const ExportPanel = () => {
  const t = useMessages();
  const { lacksMarks, view } = useModel();
  const Metadata = () => <span class="luma-hint">{t().metadata}</span>;
  const Hidden = () => (
    <Show when={lacksMarks()}>
      <span class="luma-hidden">
        <Icon name="eye-off" />
        {t().notInFile}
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
        <SaveButton />
        <Show when={!isSmall()}>
          <Metadata />
        </Show>
      </div>
    </>
  );
};
