import { clipboard as browserClipboard, files as fileTools, type ImgData, images as imageTools } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Choice,
  ColorInput,
  Dialog,
  Empty,
  Field,
  Illustration,
  Input,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  Progress,
  Row,
  Section,
  Slider,
  StatusRow,
  Text,
  useLocale,
  useToast,
  VirtualList,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { categories } from "../../frame/categories";
import ToolScreen from "../../frame/ToolScreen";
import { IMAGE_ACCEPT } from "../../image-intake/formats";
import {
  disposeHeifDecoder,
  ImageIntakeError,
  type ImageIntakeFailure,
  type ImageIntakeStage,
  prepareImage,
} from "../../image-intake/intake";
import { imageIntakeMessages } from "../../image-intake/messages";
import type { Site } from "../../site";
import {
  buildBase64ImageTag,
  fitWithin,
  type ImageConverterFormat,
  type ImageConverterRotation,
  nextClockwiseRotation,
  rotatedDimensions,
  uniqueOutputNames,
} from "./image-converter";
import { imageConverterMessages } from "./messages";

export type ImageConverterEntry = {
  id: string;
  file: File;
  source: Blob;
  previewUrl: string;
  width: number;
  height: number;
  rotation: ImageConverterRotation;
  selected: boolean;
  /** The last export could not convert it. */
  leftOut?: boolean;
};

export type ImageConverterItem =
  | ({ status: "ready" } & ImageConverterEntry)
  | { status: "loading"; id: string; file: File; stage: ImageIntakeStage }
  | { status: "failed"; id: string; file: File; reason: ImageIntakeFailure["reason"] };

type ImageConverterViewProps = {
  readonly site: Site;
  readonly initialImages?: readonly (Omit<ImageConverterEntry, "source"> & { source?: Blob })[];
  readonly initialItems?: readonly ImageConverterItem[];
};

type ExportScope = "all" | "selected";
type ExportDestination = "download" | "clipboard";
type ExportRequest = { scope: ExportScope; destination: ExportDestination };
/** `failed` names the pictures that could not be converted; the others were exported. */
type ExportResult = { destination: ExportDestination; failed: string[] };

const FORMATS: readonly ImageConverterFormat[] = ["jpeg", "png", "webp"];
/** How many left-out pictures the notice names. */
const NAMED_AT_MOST = 8;
/** The longest side a WebP picture can have. */
const WEBP_MAX_PIXELS = 16_383;
/** A limit in pixels from a field: empty is no limit, a whole positive number a limit, anything else not valid. */
const pixels = (value: string): number | null | undefined => {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
};
/** A quality in percent from a field, 10 to 100, or not valid. */
const percent = (value: string): number | undefined => {
  const number = Number(value);
  return value.trim() && Number.isFinite(number) && number >= 10 && number <= 100 ? number / 100 : undefined;
};
/** A hex colour from a field, the short form written out (#fff is #ffffff), or not valid. */
const hexColor = (value: string): string | undefined => {
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) return `#${[...text.slice(1)].map((digit) => digit + digit).join("")}`;
  return undefined;
};

let nextImageId = 0;
const imageId = () => `image-converter-${++nextImageId}`;

const formatBytes = (bytes: number, locale: string): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const digits = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  return `${new Intl.NumberFormat(locale, digits).format(bytes / (1024 * 1024))} MB`;
};

/** A canvas that cannot write WebP, as in Safari, hands out PNG under that name instead. */
const writesWebp = () => document.createElement("canvas").toDataURL("image/webp").startsWith("data:image/webp");

const sourceFormat = (file: File): string => {
  const mimeFormat = file.type.startsWith("image/") ? file.type.slice(6).replace("svg+xml", "svg") : "";
  if (mimeFormat) return mimeFormat.toUpperCase();
  return file.name.split(".").at(-1)?.toUpperCase() || "IMAGE";
};

const rotateImage = (data: ImgData, rotation: ImageConverterRotation): Promise<ImgData> => {
  if (rotation === 0) return Promise.resolve(data);
  return imageTools.rotate(rotation)(data);
};

const FORMAT_LABELS: Record<ImageConverterFormat, string> = { jpeg: "JPEG", png: "PNG", webp: "WebP" };

/** @internal Render seam for focused SSR tests, with pictures that are already there. */
export function ImageConverterView(props: ImageConverterViewProps) {
  const locale = useLocale();
  const t = () => imageConverterMessages.resolve([locale()]).t;
  const toast = useToast();
  const intakeT = () => imageIntakeMessages.resolve([locale()]).t;
  const [items, setItems] = createSignal<ImageConverterItem[]>(
    props.initialItems
      ? [...props.initialItems]
      : (props.initialImages ?? []).map((image) => ({ ...image, status: "ready", source: image.source ?? image.file })),
  );
  const images = createMemo(() => items().filter((item): item is ImageConverterEntry & { status: "ready" } => item.status === "ready"));
  const loading = createMemo(() => items().some((item) => item.status === "loading"));
  const failedCount = createMemo(() => items().filter((item) => item.status === "failed").length);
  const loadingCount = createMemo(() => items().filter((item) => item.status === "loading").length);
  const intakeController = new AbortController();
  let processing = false;
  const [format, setFormat] = createSignal<ImageConverterFormat>("webp");
  // The server offers WebP; a browser that cannot write it takes the choice away before there is a picture to export.
  const [webp, setWebp] = createSignal(true);
  onMount(() => {
    if (writesWebp()) return;
    setWebp(false);
    setFormat("jpeg");
  });
  // The fields keep what was typed; a value that is not valid says so at its field and holds the export.
  const [qualityText, setQualityText] = createSignal("85");
  const [backgroundText, setBackgroundText] = createSignal("#ffffff");
  const [widthText, setWidthText] = createSignal("");
  const [heightText, setHeightText] = createSignal("");
  const quality = () => percent(qualityText()) ?? 0.85;
  const jpegBackground = () => hexColor(backgroundText()) ?? "#ffffff";
  const maxWidth = () => pixels(widthText()) ?? null;
  const maxHeight = () => pixels(heightText()) ?? null;
  const widthError = () => (pixels(widthText()) === undefined ? t().pixelsInvalid : undefined);
  const heightError = () => (pixels(heightText()) === undefined ? t().pixelsInvalid : undefined);
  const settingsInvalid = () => Boolean(widthError() || heightError());
  const [progress, setProgress] = createSignal<number | null>(null);
  const [error, setError] = createSignal("");
  const [exportLocked, setExportLocked] = createSignal(false);
  const managedPreviewUrls = new Set<string>();

  const selectedCount = createMemo(() => images().filter((image) => image.selected).length);
  const hasSelection = createMemo(() => selectedCount() > 0);
  const allSelected = createMemo(() => images().length > 0 && selectedCount() === images().length);

  /** Names a few; each one also says it at its row, and more names would push the notice off a phone. */
  const notConverted = (names: readonly string[]) => {
    const more = names.length - NAMED_AT_MOST;
    const named = names.slice(0, NAMED_AT_MOST).join(", ");
    return t().notConverted({ names: more > 0 ? `${named} ${t().andMore({ count: more })}` : named });
  };
  // The notice stands with the settings, below the list on a phone: whoever pressed the button is taken to it.
  createEffect(
    on(error, (message) => {
      if (!message) return;
      requestAnimationFrame(() => {
        const notice = document.querySelector<HTMLElement>('[data-k2-part="Notice"][data-tone="bad"]');
        if (!notice) return;
        notice.tabIndex = -1;
        notice.focus({ preventScroll: true });
        notice.scrollIntoView({ block: "center" });
      });
    }),
  );
  const markLeftOut = (ids: ReadonlySet<string>) =>
    setItems((current) => current.map((item) => (item.status === "ready" ? { ...item, leftOut: ids.has(item.id) } : item)));

  const processQueue = async () => {
    if (processing) return;
    processing = true;
    const signal = intakeController.signal;
    try {
      while (!signal.aborted) {
        const item = items().find((item) => item.status === "loading");
        if (!item) break;
        try {
          const prepared = await prepareImage(item.file, {
            signal,
            onStage: (stage) => {
              if (!signal.aborted)
                setItems((current) =>
                  current.map((entry) => (entry.id === item.id && entry.status === "loading" ? { ...entry, stage } : entry)),
                );
            },
          });
          signal.throwIfAborted();
          const previewUrl = URL.createObjectURL(prepared.source);
          managedPreviewUrls.add(previewUrl);
          setItems((current) =>
            current.map((entry) =>
              entry.id === item.id
                ? {
                    status: "ready",
                    id: item.id,
                    file: item.file,
                    ...prepared,
                    previewUrl,
                    rotation: 0,
                    selected: false,
                  }
                : entry,
            ),
          );
        } catch (cause) {
          if (signal.aborted) break;
          const reason = cause instanceof ImageIntakeError ? cause.reason : "decode-failed";
          setItems((current) =>
            current.map((entry) => (entry.id === item.id ? { status: "failed", id: item.id, file: item.file, reason } : entry)),
          );
        }
      }
    } finally {
      processing = false;
    }
  };

  const addFiles = (files: File[]) => {
    if (files.length === 0) return;
    if (exportLocked()) {
      setError(t().waitForExport);
      return;
    }
    setError("");
    setItems((current) => [
      ...current,
      ...files.map((file) => ({ status: "loading" as const, id: imageId(), file, stage: "waiting" as const })),
    ]);
    void processQueue();
  };

  const selectFiles = async () => {
    try {
      const selected = await fileTools.showFileDialog({ accept: IMAGE_ACCEPT, multiple: true });
      addFiles(selected);
    } catch (cause) {
      if (cause instanceof Error && cause.message === "File dialog cancelled") return;
      setError(cause instanceof Error ? cause.message : t().pickerFailed);
    }
  };

  const releasePreview = (previewUrl: string) => {
    if (!managedPreviewUrls.delete(previewUrl)) return;
    URL.revokeObjectURL(previewUrl);
  };

  const removeImage = (id: string) => {
    const image = items().find((entry) => entry.id === id);
    if (image?.status === "loading") return;
    if (image?.status === "ready") releasePreview(image.previewUrl);
    setItems((current) => current.filter((entry) => entry.id !== id));
  };

  const clearImages = async () => {
    const confirmed = await Dialog.confirm({
      title: t().clearConfirmTitle,
      description: t().clearConfirm({ count: items().length }),
      confirm: t().clearConfirmAction,
      danger: true,
      cancel: t().cancel,
    });
    if (!confirmed || loading() || exportLocked()) return;
    for (const image of images()) releasePreview(image.previewUrl);
    setItems([]);
    setError("");
  };

  const toggleImage = (id: string, selected: boolean) =>
    setItems((current) => current.map((image) => (image.status === "ready" && image.id === id ? { ...image, selected } : image)));

  const toggleAll = (selected: boolean) =>
    setItems((current) => current.map((image) => (image.status === "ready" ? { ...image, selected } : image)));

  const rotateClockwise = (id: string) =>
    setItems((current) =>
      current.map((image) =>
        image.status === "ready" && image.id === id ? { ...image, rotation: nextClockwiseRotation(image.rotation) } : image,
      ),
    );

  const processImage = async (
    entry: ImageConverterEntry,
    outputFormat: ImageConverterFormat,
    outputQuality: number,
    outputBackground: string,
    widthLimit: number | null,
    heightLimit: number | null,
    destination: ExportDestination,
  ): Promise<{ data: ImgData; blob?: Blob; dataUrl?: string }> => {
    let data = await imageTools.create(entry.source);
    data = await rotateImage(data, entry.rotation);
    const fitted = fitWithin(data.width, data.height, widthLimit, heightLimit);
    if (fitted.width !== data.width || fitted.height !== data.height) {
      data = await imageTools.resize(fitted.width, fitted.height, "fill")(data);
    }
    // Chromium does not refuse a larger WebP: it saves it squeezed into this size
    if (outputFormat === "webp" && Math.max(data.width, data.height) > WEBP_MAX_PIXELS) throw new Error("too large for WebP");
    if (outputFormat === "jpeg") {
      data = await imageTools.resize(data.width, data.height, "contain", outputBackground)(data);
    }

    if (destination === "clipboard") {
      return { data, dataUrl: await imageTools.toBase64(outputFormat, outputQuality)(data) };
    }
    return { data, blob: await imageTools.toBlob(outputFormat, outputQuality)(data) };
  };

  const exportMutation = mutation.create<ExportResult, ExportRequest>({
    mutation: async ({ scope, destination }, { abortSignal }) => {
      const targets = scope === "selected" ? images().filter((image) => image.selected) : images();
      if (targets.length === 0) throw new Error(t().selectAtLeastOne);

      const outputFormat = format();
      const outputQuality = quality();
      const outputBackground = jpegBackground();
      const widthLimit = maxWidth();
      const heightLimit = maxHeight();
      const outputNames = uniqueOutputNames(
        targets.map((image) => image.file.name),
        outputFormat,
      );
      const blobs: { filename: string; source: Blob }[] = [];
      const tags: string[] = [];
      const failed: ImageConverterEntry[] = [];

      setProgress(0);
      for (let index = 0; index < targets.length; index += 1) {
        abortSignal.throwIfAborted();
        const target = targets[index]!;
        try {
          // a picture the browser cannot draw or write, such as one wider than the format allows, keeps no other back
          const result = await processImage(target, outputFormat, outputQuality, outputBackground, widthLimit, heightLimit, destination);
          if (destination === "clipboard") {
            if (!result.dataUrl?.startsWith(`data:image/${outputFormat}`)) throw new Error("not encoded");
            tags.push(buildBase64ImageTag(result.dataUrl, target.file.name, result.data));
          } else {
            if (result.blob?.type !== `image/${outputFormat}`) throw new Error("not encoded");
            blobs.push({ filename: outputNames[index]!, source: result.blob });
          }
        } catch {
          failed.push(target);
        }
        setProgress(((index + 1) / targets.length) * (targets.length > 1 && destination === "download" ? 80 : 100));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }

      abortSignal.throwIfAborted();
      markLeftOut(new Set(failed.map((image) => image.id)));
      const names = failed.map((image) => image.file.name);
      if (failed.length === targets.length) throw new Error(notConverted(names));
      if (destination === "clipboard") {
        try {
          await browserClipboard.copy(tags.join("\n"));
        } catch {
          throw new Error(t().copyFailed);
        }
      } else if (blobs.length === 1) {
        const output = blobs[0]!;
        fileTools.downloadFileFromContent(output.source, output.filename, output.source.type);
      } else {
        try {
          await fileTools.downloadAsZip(blobs, "converted-images.zip", {
            onProgress: ({ percent }) => setProgress(80 + percent * 20),
          });
        } catch {
          // the archive holds every picture in memory at once
          throw new Error(t().zipFailed);
        }
      }
      setProgress(100);
      return { destination, failed: names };
    },
    onBefore: () => {
      setExportLocked(true);
      setProgress(null);
      setError("");
      markLeftOut(new Set());
    },
    onSuccess: ({ destination, failed }) => {
      if (failed.length > 0) setError(notConverted(failed));
      else toast(destination === "clipboard" ? t().copiedShort : t().downloadedShort, { status: "ok" });
    },
    onError: (cause) => setError(cause.message),
    onFinally: () => {
      // the bar belongs to the running export; its outcome stands in the toast or the notice
      setProgress(null);
      setExportLocked(false);
    },
  });

  const startExport = (scope: ExportScope, destination: ExportDestination) => {
    if (!loading() && !exportMutation.loading() && !settingsInvalid()) void exportMutation.mutate({ scope, destination });
  };

  onCleanup(() => {
    intakeController.abort();
    disposeHeifDecoder();
    exportMutation.abort();
    for (const previewUrl of managedPreviewUrls) URL.revokeObjectURL(previewUrl);
    managedPreviewUrls.clear();
  });

  // k2b-ui gap: v2 has no file drop target; the page takes dropped images itself and the status row says so.
  const [dragging, setDragging] = createSignal(false);
  onMount(() => {
    let depth = 0;
    const carriesFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const dropped = (event: DragEvent) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      addFiles(files);
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", over);
    document.addEventListener("drop", dropped);
    onCleanup(() => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", dropped);
    });
  });
  const busy = () => loading() || exportMutation.loading();
  const scope = (): ExportScope => (hasSelection() ? "selected" : "all");
  const exportWord = () => (hasSelection() ? t().exportSelected({ count: selectedCount() }) : t().exportAll({ count: images().length }));
  const copyWord = () =>
    hasSelection() ? t().copySelectedBase64({ count: selectedCount() }) : t().copyAllBase64({ count: images().length });
  const totalBytes = createMemo(() => images().reduce((sum, image) => sum + image.file.size, 0));
  const lead = () =>
    dragging() ? t().dropToAdd : `${t().imageCount({ count: images().length })} · ${formatBytes(totalBytes(), locale())}`;
  /** What else the status line says: pictures still being prepared, files not added, and where the pictures stay. */
  const facts = () => [
    ...(loadingCount() > 0 ? [{ after: t().preparing({ count: loadingCount() }) }] : []),
    ...(failedCount() > 0 ? [{ after: t().notAdded({ count: failedCount() }) }] : []),
    { after: t().staysLocal },
  ];
  const lineOf = (item: ImageConverterItem) => {
    if (item.status === "loading") return intakeT()[item.stage];
    if (item.status === "failed") return intakeT()[`${item.reason}Hint`];
    const size = rotatedDimensions(item.width, item.height, item.rotation);
    return `${sourceFormat(item.file)} · ${size.width} × ${size.height} · ${formatBytes(item.file.size, locale())}${
      item.rotation ? ` · ${item.rotation}°` : ""
    }`;
  };
  const targetOf = (item: ImageConverterEntry) => {
    const size = rotatedDimensions(item.width, item.height, item.rotation);
    const target = fitWithin(size.width, size.height, maxWidth(), maxHeight());
    return `→ ${FORMAT_LABELS[format()]} · ${target.width} × ${target.height}`;
  };
  const readyOf = (item: ImageConverterItem) => (item.status === "ready" ? item : undefined);
  const previewOf = (item: ImageConverterItem) => (item.status === "ready" ? item.previewUrl : undefined);
  const selectedOf = (item: ImageConverterItem) => item.status === "ready" && item.selected;
  const deedsOf = (item: ImageConverterItem): MenuEntry[] => [
    ...(item.status === "ready"
      ? [
          // a selection starts here or with the box of the status row; while it runs every row has its box
          { label: t().selectImage({ name: item.file.name }), icon: "square-check", onClick: () => toggleImage(item.id, true) },
          { label: t().rotateImageClockwise({ name: item.file.name }), icon: "rotate-clockwise", onClick: () => rotateClockwise(item.id) },
        ]
      : []),
    {
      label: t().removeNamed({ name: item.file.name }),
      icon: "trash",
      danger: true,
      disabled: item.status === "loading" || exportMutation.loading(),
      onClick: () => removeImage(item.id),
    },
  ];

  return (
    <ToolScreen
      site={props.site}
      primary={
        images().length > 0
          ? {
              label: exportWord(),
              icon: "download",
              onClick: () => startExport(scope(), "download"),
              disabled: loading() || settingsInvalid() || exportMutation.loading(),
            }
          : { label: t().addImages, icon: "photo-plus", onClick: () => void selectFiles(), disabled: exportMutation.loading() }
      }
      end={
        <Show
          when={images().length > 0}
          fallback={
            <Button variant="primary" floats icon="photo-plus" onClick={() => void selectFiles()} disabled={exportMutation.loading()}>
              {t().addImages}
            </Button>
          }
        >
          <Button variant="ghost" danger icon="trash" disabled={busy()} onClick={() => void clearImages()}>
            {t().clearAll}
          </Button>
          <Button icon="photo-plus" onClick={() => void selectFiles()} disabled={exportMutation.loading()}>
            {t().addImages}
          </Button>
          <Button
            variant="primary"
            floats
            icon="download"
            busy={exportMutation.loading()}
            disabled={loading() || settingsInvalid()}
            onClick={() => startExport(scope(), "download")}
          >
            {exportWord()}
          </Button>
        </Show>
      }
    >
      <Pane.Split>
        <Pane
          label={t().listLabel}
          scrollKey="tools-image-converter"
          status={
            items().length > 0 && (
              <StatusRow
                lead={lead()}
                facts={facts()}
                loading={loading()}
                select={
                  images().length > 0
                    ? {
                        label: t().selectAll,
                        checked: allSelected() ? true : hasSelection() ? "mixed" : false,
                        onChange: (checked) => {
                          if (!busy()) toggleAll(checked);
                        },
                      }
                    : undefined
                }
                selection={
                  hasSelection()
                    ? {
                        count: t().selectedCount({ count: selectedCount() }),
                        actions: [
                          {
                            label: exportWord(),
                            icon: "download",
                            onClick: () => startExport("selected", "download"),
                            disabled: busy() || settingsInvalid(),
                          },
                          {
                            label: copyWord(),
                            icon: "copy",
                            onClick: () => startExport("selected", "clipboard"),
                            disabled: busy() || settingsInvalid(),
                          },
                        ],
                        clear: { label: t().clearSelection, onClick: () => toggleAll(false) },
                      }
                    : undefined
                }
              />
            )
          }
        >
          <Show
            when={items().length > 0}
            fallback={<Empty fill illustration={<Illustration name="upload" />} text={dragging() ? t().dropToAdd : t().dropzoneHint} />}
          >
            <VirtualList
              label={t().listLabel}
              lines={2}
              // the row of a failed file is as high as its words
              rowHeight="auto"
              items={items()}
              rowKey={(item) => item.id}
              row={(current) => {
                const failure = () => {
                  const value = current();
                  return value.status === "failed" ? value : undefined;
                };
                return (
                  <Show
                    when={!failure()}
                    fallback={
                      <Row
                        mark={{ icon: "photo-off", color: "var(--k2-bad)" }}
                        // two lines as in every row, so the symbol, the name and the button stand as far from the line above
                        lines={[current().file.name, formatBytes(current().file.size, locale())]}
                        // `states` are words that are read whole: they wrap, and the row grows with them
                        states={
                          <Text type="meta" tone="bad">
                            {failure() ? `${intakeT()[`${failure()!.reason}Title`]} ${lineOf(current())}` : ""}
                          </Text>
                        }
                        end={
                          <Button
                            variant="ghost"
                            danger
                            icon="trash"
                            label={t().removeNamed({ name: current().file.name })}
                            disabled={exportMutation.loading()}
                            onClick={() => removeImage(current().id)}
                          />
                        }
                      />
                    }
                  >
                    <Menu.Context items={deedsOf(current())}>
                      <Row
                        mark={{
                          icon: "photo",
                          color: categories.find((category) => category.id === "images")?.color,
                          image: previewOf(current()),
                        }}
                        lines={[current().file.name, lineOf(current())]}
                        states={
                          readyOf(current())?.leftOut ? (
                            <Text type="meta" tone="bad">
                              {t().leftOut}
                            </Text>
                          ) : undefined
                        }
                        select={
                          current().status === "ready"
                            ? {
                                selected: selectedOf(current()),
                                onChange: (selected) => toggleImage(current().id, selected),
                                active: hasSelection(),
                              }
                            : undefined
                        }
                        end={
                          <>
                            {/* what it becomes with the settings, beside its deeds */}
                            <Show when={readyOf(current())}>
                              {(ready) => (
                                <Text type="meta" muted>
                                  {targetOf(ready())}
                                </Text>
                              )}
                            </Show>
                            <Menu label={t().imageActions({ name: current().file.name })} items={deedsOf(current())} />
                          </>
                        }
                      />
                    </Menu.Context>
                  </Show>
                );
              }}
            />
          </Show>
        </Pane>
        <Show when={items().some((item) => item.status !== "failed")}>
          <Pane label={t().panelTitle} width={{ min: 288, default: 340 }} scrollKey="tools-image-converter-settings">
            <Show when={progress() !== null}>
              <Bar start={<Progress value={Math.round(progress() ?? 0)} of={100} label={t().exportProgress} />} />
            </Show>
            <Show when={error()}>
              {(message) => (
                <Notice tone="bad" title={t().conversionFailed}>
                  {message()}
                </Notice>
              )}
            </Show>
            <Section title={t().sectionFormat}>
              <Field label={t().targetFormat} hint={webp() ? undefined : t().noWebp}>
                <Choice
                  name="image-converter-format"
                  value={format()}
                  disabled={exportMutation.loading()}
                  onChange={(value) => setFormat(FORMATS.find((each) => each === value) ?? "webp")}
                  options={FORMATS.filter((each) => each !== "webp" || webp()).map((value) => ({ value, label: FORMAT_LABELS[value] }))}
                />
              </Field>
              <Show when={format() !== "png"}>
                <Field label={t().quality}>
                  <Slider
                    min={10}
                    max={100}
                    unit="%"
                    value={percent(qualityText()) === undefined ? 85 : Number(qualityText())}
                    disabled={exportMutation.loading()}
                    onChange={(value) => setQualityText(String(value))}
                  />
                </Field>
              </Show>
              <Show when={format() === "jpeg"}>
                <Field label={t().transparencyBackground} hint={t().transparencyDescription}>
                  <ColorInput value={jpegBackground()} disabled={exportMutation.loading()} onChange={setBackgroundText} />
                </Field>
              </Show>
            </Section>
            <Section title={t().groupSize} summary={t().maxDimensionsDescription}>
              <Field.Row>
                <Field label={t().maxWidth} optional="px" error={widthError()}>
                  <Input
                    type="number"
                    min={1}
                    placeholder={t().original}
                    value={widthText()}
                    disabled={exportMutation.loading()}
                    onInput={setWidthText}
                  />
                </Field>
                <Field label={t().maxHeight} optional="px" error={heightError()}>
                  <Input
                    type="number"
                    min={1}
                    placeholder={t().original}
                    value={heightText()}
                    disabled={exportMutation.loading()}
                    onInput={setHeightText}
                  />
                </Field>
              </Field.Row>
            </Section>
            <Show when={images().length > 0}>
              <Bar
                end={
                  <Button icon="copy" disabled={loading() || settingsInvalid()} onClick={() => startExport(scope(), "clipboard")}>
                    {hasSelection() ? copyWord() : t().copyShort}
                  </Button>
                }
              />
            </Show>
          </Pane>
        </Show>
      </Pane.Split>
    </ToolScreen>
  );
}

export default function ImageConverter(props: { site: Site }) {
  return <ImageConverterView site={props.site} />;
}
