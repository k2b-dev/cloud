import { createDelayedLoading, FileTypeIcon } from "@k2b/ui";
import { createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { FileEntry } from "../contracts";
import { isMarkdown } from "../document-assets";
import { loadPreview, previewRevision, previewSource, previewUrl } from "./preview-client";
import { entrySign } from "./v2/entry-sign";

/** Where a printed page starts to say something, in shares of the picture: its blank margin ends there. */
const contentCorner = (picture: HTMLImageElement) => {
  const width = 320;
  const height = Math.max(1, Math.round((width * picture.naturalHeight) / picture.naturalWidth));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return { x: 0, y: 0 };
  context.drawImage(picture, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  let x = width;
  let y = height;
  for (let at = 0; at < width * height; at++) {
    if (data[at * 4]! + data[at * 4 + 1]! + data[at * 4 + 2]! > 720) continue;
    x = Math.min(x, at % width);
    y = Math.min(y, Math.floor(at / width));
  }
  return y === height ? { x: 0, y: 0 } : { x: x / width, y: y / height };
};
/**
 * A printed table is small inside wide margins. Its first cells come to the sheet's corner, as large as those of a CSV: in
 * a tile the page is drawn far wider than the sheet, so two or three columns stay in view.
 */
const tableStart = (picture: HTMLImageElement, tile: boolean) => {
  const ratio = picture.naturalHeight / picture.naturalWidth;
  const zoom = (ratio < 1 ? 240 : 170) * (tile ? 2.5 : 1);
  const corner = contentCorner(picture);
  return {
    width: `${zoom}%`,
    "margin-left": `calc(${tile ? "0.375rem" : "0.75rem"} - ${corner.x * zoom}%)`,
    "margin-top": `calc(${tile ? "0.375rem" : "0.625rem"} - ${corner.y * ratio * zoom}%)`,
  };
};
const isSpreadsheet = (name: string) => /\.(xlsx?|ods)$/i.test(name);

type ThumbnailProps = { baseId: string; locationKey?: string; entry: FileEntry; large?: boolean; hero?: boolean };

/**
 * The file's content in its icon's place. A tile shows an image, the first page of a PDF or Office document, or the
 * first lines of a text; a row has room for a photo alone, where a page would be an empty white square, so every other
 * file shows the sign of its kind there. The box has its fixed size from the first render, so nothing moves while a
 * preview arrives. A placeholder shows only after 200 ms and then stays at least 300 ms; a file without a preview keeps
 * its sign, quietly.
 */
export default function FileThumbnail(props: ThumbnailProps) {
  return (
    <Show
      keyed
      when={JSON.stringify([props.baseId, props.locationKey, props.entry.path, previewRevision(props.entry), props.large, props.hero])}
    >
      {(_key) => <Thumbnail {...props} />}
    </Show>
  );
}

function Thumbnail(props: ThumbnailProps) {
  // Markdown source has no useful miniature. Keep the document steady and avoid fetching its text in the grid.
  const tile = props.large && !props.hero;
  const markdown = tile && !props.entry.directory && isMarkdown(props.entry.name);
  const source = markdown ? null : previewSource(props.entry);
  const kind = tile || props.hero || source === "image" ? source : null;
  const sign = entrySign(props.entry);
  // The cells of a table are cut out of its page, so the page has to be large enough for it.
  const table = isSpreadsheet(props.entry.name);
  const variant = kind === "text" ? "text" : props.hero || table ? "large" : "small";
  const url = kind ? previewUrl(props.baseId, props.entry, variant) : null;
  // The versioned address goes straight into the first HTML, so a cached preview stands in the first frame.
  const [src, setSrc] = createSignal<string | null>(kind && kind !== "text" ? url : null);
  const [text, setText] = createSignal<string | null>(null);
  const [state, setState] = createSignal<"loading" | "ready" | "icon">(kind ? "loading" : "icon");
  const [place, setPlace] = createSignal<ReturnType<typeof tableStart>>();
  const shown = (picture: HTMLImageElement) => {
    if (table) setPlace(tableStart(picture, !props.hero));
    setState("ready");
  };
  const placeholder = createDelayedLoading(() => state() === "loading");
  const controller = new AbortController();
  let objectUrl: string | undefined;
  onCleanup(() => {
    controller.abort();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  });

  /** The image request failed or the preview is not drawn yet: ask the service and wait for it, within bounds. */
  const fetchPreview = async () => {
    if (!url || controller.signal.aborted) return;
    try {
      const result = await loadPreview(url, controller.signal);
      if (controller.signal.aborted) return;
      if (result.state !== "ready") return void setState("icon");
      if (kind === "text") {
        setText(await result.blob.text());
      } else {
        objectUrl = URL.createObjectURL(result.blob);
        setSrc(objectUrl);
      }
      setState("ready");
    } catch {
      if (!controller.signal.aborted) setState("icon");
    }
  };
  let image: HTMLImageElement | undefined;
  onMount(() => {
    if (kind === "text") return void fetchPreview();
    // An image that failed before the page became interactive reported its error to nobody.
    if (image?.complete) {
      if (image.naturalWidth > 0) shown(image);
      else void fetchPreview();
    }
  });

  return (
    <span
      class="filesv2-thumbnail"
      classList={{
        "filesv2-thumbnail--large": props.large || props.hero,
        "filesv2-thumbnail--hero": props.hero,
        "filesv2-thumbnail--preview": state() !== "icon",
        "k2b-skeleton": placeholder(),
      }}
      data-kind={kind ?? undefined}
      data-state={state()}
      aria-hidden="true"
    >
      <Switch>
        <Match when={tile && props.entry.directory}>
          <svg class="filesv2-thumbnail__folder" viewBox="0 0 24 24">
            <path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2" />
          </svg>
        </Match>
        <Match when={tile && state() === "icon"}>
          <span class="filesv2-thumbnail__sign" style={{ "--c": sign.color }}>
            <i class={`ti ti-${sign.icon}`} />
          </span>
        </Match>
        <Match when={state() === "icon"}>
          <FileTypeIcon name={props.entry.name} folder={props.entry.directory} size={props.large || props.hero ? "lg" : "md"} />
        </Match>
        <Match when={kind === "text"}>
          <span class="filesv2-thumbnail__page">
            <span class="filesv2-thumbnail__text">{text()}</span>
          </span>
        </Match>
        <Match when={src()}>
          {(href) => {
            const picture = (
              <img
                ref={image}
                src={href()}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                data-ready={state() === "ready" ? "" : undefined}
                style={place()}
                onLoad={(event) => shown(event.currentTarget)}
                onError={() => {
                  if (src() === url) void fetchPreview();
                  else setState("icon");
                }}
              />
            );
            return tile && table ? <span class="filesv2-thumbnail__page filesv2-thumbnail__page--table">{picture}</span> : picture;
          }}
        </Match>
      </Switch>
    </span>
  );
}
