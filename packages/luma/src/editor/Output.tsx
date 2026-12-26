import { Field, Icon, Input, Popover, Select, Slider, Text } from "@k2b/ui/v2";
import { createResource, Show } from "solid-js";
import { type SaveFormat, saveFormats, supportedFormats } from "../save";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { formatName } from "./values";

const Settings = () => {
  const t = useMessages();
  const { photo, output, view } = useModel();
  const { settings, change, edge } = output;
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
      <Field
        label={t().longEdge}
        optional="px"
        hint={t().result(output.result())}
        error={edge.isWrong() ? t().longEdgeWrong({ longest: output.longest() }) : undefined}
        action={edge.isFull() ? undefined : { label: t().fullSize, onClick: edge.reset }}
      >
        <Input inputMode="numeric" value={edge.text()} onInput={edge.type} onCommit={edge.finish} />
      </Field>
      <Show when={view.narrow() || view.low()}>
        <Text>{t().metadata}</Text>
      </Show>
    </>
  );
};

/** Format, quality and size of the file, behind one button. The size stands at the top, beside the name. */
export const Output = () => {
  const t = useMessages();
  const { output, session } = useModel();
  const hidden = () => session.state().marks.some((mark) => mark.hidden);
  const summary = () =>
    [formatName(output.format()), ...(output.format() === "image/png" ? [] : [`${Math.round(output.settings().quality * 100)} %`])].join(
      " · ",
    );
  return (
    <div class="luma-output-row">
      <Show when={hidden()} fallback={<span class="luma-hint">{summary()}</span>}>
        <span class="luma-hidden">
          <Icon name="eye-off" />
          {t().notInFile}
        </span>
      </Show>
      <Popover
        variant="ghost"
        icon="adjustments-horizontal"
        title={t().output}
        open={output.shown()}
        onOpenChange={output.show}
        content={<Settings />}
      >
        {t().output}
      </Popover>
    </div>
  );
};
