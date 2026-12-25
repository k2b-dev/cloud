import { Field, Input, Popover, Select, Slider, Text } from "@k2b/ui/v2";
import { createResource, Show } from "solid-js";
import { outputSize } from "../geometry";
import { type SaveFormat, saveFormats, supportedFormats } from "../save";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { formatName } from "./values";

const Settings = () => {
  const t = useMessages();
  const { photo, session, settings, change, result, format, view } = useModel();
  // Every browser saves JPEG and PNG; the answer decides about WebP.
  const [formats] = createResource(supportedFormats, { initialValue: ["image/jpeg", "image/png"] satisfies SaveFormat[] });
  const full = () => outputSize(photo, session.state());
  const longest = () => Math.max(full().width, full().height);
  const choose = (value: string) => change({ format: saveFormats.find((format) => format === value) });
  const resize = (value: string) => {
    const edge = Math.round(Number(value));
    change({ maxEdge: edge >= 1 && edge < longest() ? edge : undefined });
  };
  return (
    <>
      <Field label={t().format}>
        <Select
          value={settings().format ?? "same"}
          onChange={choose}
          options={[
            { value: "same", label: `${t().sameFormat} (${formatName(photo.type)})` },
            ...formats.latest.map((format) => ({ value: format, label: formatName(format) })),
          ]}
        />
      </Field>
      <Show when={format() !== "image/png"} fallback={<Text>{t().lossless}</Text>}>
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
        hint={t().result(result())}
        action={settings().maxEdge ? { label: t().fullSize, onClick: () => change({ maxEdge: undefined }) } : undefined}
      >
        <Input inputMode="numeric" value={String(Math.max(result().width, result().height))} onCommit={resize} />
      </Field>
      <Show when={view.narrow()}>
        <Text>{t().metadata}</Text>
      </Show>
    </>
  );
};

/** Format, quality and size of the file, behind one button. The size stands at the top, beside the name. */
export const Output = () => {
  const t = useMessages();
  const { format, settings } = useModel();
  const summary = () =>
    [formatName(format()), ...(format() === "image/png" ? [] : [`${Math.round(settings().quality * 100)} %`])].join(" · ");
  return (
    <div class="luma-output-row">
      <span class="luma-hint">{summary()}</span>
      <Popover variant="ghost" icon="adjustments-horizontal" title={t().output} content={<Settings />}>
        {t().output}
      </Popover>
    </div>
  );
};
