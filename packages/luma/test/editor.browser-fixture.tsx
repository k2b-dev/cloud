import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { Button, Dialog } from "@k2b/ui/v2";
import { createSignal, lazy, Match, Show, Suspense, Switch } from "solid-js";
import { render } from "solid-js/web";
import type { SavedPhoto } from "../src";
import type { EditorPhoto, PhotoEditorHandle, PhotoKey, RemotePhoto, SavePhoto } from "../src/editor";

// The page of a caller. It loads the editor only when a person opens it, and keeps what the editor hands over.
const PhotoEditor = lazy(async () => ({ default: (await import("../src/editor")).PhotoEditor }));

/** Photos of a folder, from number `from` to `to`, which the editor loads itself. Their small pictures are files as well. */
export type Folder = { to: number; from?: number; size?: RemotePhoto["size"]; thumbnails?: boolean; originalType?: string };
const folder = ({ to, from = 1, size, thumbnails = true, originalType }: Folder): RemotePhoto[] =>
  Array.from({ length: to - from + 1 }, (_, at) => {
    const name = `photo-${from + at}`;
    return {
      id: `folder/${name}`,
      name,
      size,
      thumbnail: thumbnails ? `/files/small/${name}` : undefined,
      load: async ({ signal }) => {
        const response = await fetch(`/files/${name}`, { signal, cache: "no-store" });
        if (!response.ok) throw new Error(`Status ${response.status}`);
        return originalType ? { source: await response.blob(), originalType } : response.blob();
      },
    };
  });

const host = {
  folder,
  saved: [] as SavedPhoto[],
  /** The name of the photo that each saved file belongs to. */
  savedAs: [] as (string | undefined)[],
  /** The photo as the caller handed it over, for the last file. */
  savedFor: undefined as EditorPhoto | undefined,
  kept: 0,
  closed: 0,
  /** What the caller does with the next file: it takes it, refuses it, or takes it once `release` is called. */
  answer: "take" as "take" | "refuse" | "wait",
  /** Another answer for some photos, by their name. */
  answers: {} as Record<string, "take" | "refuse" | "wait">,
  release: () => {},
  signal: undefined as AbortSignal | undefined,
  handle: undefined as PhotoEditorHandle | undefined,
  /** Opens a file by its name, or a file that the test made. */
  choose: async (_name: string, _blob?: Blob) => {},
  /** The photos that the page hands over, and how often the person asked for more. */
  photos: () => [] as readonly EditorPhoto[],
  setPhotos: (_photos: readonly EditorPhoto[], _first?: PhotoKey) => {},
  added: 0,
};
export type Host = typeof host;
declare global {
  interface Window {
    host: Host;
  }
}
window.host = host;

const query = new URLSearchParams(location.search);
const load = async (name: string) => (await fetch(`/files/${name}`)).blob();

const App = () => {
  const [photos, setPhotos] = createSignal<readonly EditorPhoto[]>();
  host.choose = async (name, blob) => void setPhotos([{ name, source: blob ?? (await load(name)) }]);
  host.photos = () => photos() ?? [];
  const [opensWith, setOpensWith] = createSignal<PhotoKey>();
  host.setPhotos = (photos, first) => {
    setOpensWith(() => first);
    setPhotos(photos);
  };
  // Several names, with a comma between them, are several photos.
  const first = query.get("file");
  if (first) void Promise.all(first.split(",").map(async (name) => ({ name, source: await load(name) }))).then(setPhotos);
  // Another editor below the first one.
  const [second, setSecond] = createSignal<Blob>();
  const other = query.get("second");
  if (other) void load(other).then(setSecond);

  const save: SavePhoto = async (saved, { photo, signal }) => {
    host.saved.push(saved);
    host.savedAs.push(photo.name);
    host.savedFor = photo;
    host.signal = signal;
    const answer = host.answers[photo.name ?? ""] ?? host.answer;
    if (answer === "refuse") throw new Error("There is no space left in this folder.");
    if (answer === "wait") await new Promise<void>((resolve) => (host.release = resolve));
  };
  const editor = () => (
    <Suspense>
      <Show when={photos()}>
        {(photos) => (
          <PhotoEditor
            photos={photos()}
            first={opensWith()}
            onSave={save}
            onAdd={query.has("add") ? () => void host.added++ : undefined}
            onClose={() => {
              host.closed++;
              setPhotos(undefined);
            }}
            onPhotosKept={(photos) => {
              host.kept++;
              setPhotos(photos);
            }}
            ref={(handle) => (host.handle = handle)}
          />
        )}
      </Show>
    </Suspense>
  );
  const [width, height] = (query.get("place") ?? "").split("x");
  return (
    <Switch fallback={<div class="host-page">{editor()}</div>}>
      <Match when={query.get("place") === "dialog"}>
        <Dialog
          title="Edit the photo"
          stage
          open={photos() !== undefined}
          onOpenChange={async (open) => {
            if (!open && (await host.handle?.mayLeave())) setPhotos(undefined);
          }}
          foot={undefined}
        >
          <div class="host-dialog">{editor()}</div>
        </Dialog>
      </Match>
      <Match when={height}>
        <div style={{ width: `${width}px`, height: `${height}px`, margin: "40px" }}>{editor()}</div>
        <Show when={second()}>
          {(blob) => (
            <div style={{ width: `${width}px`, height: `${height}px`, margin: "40px" }}>
              <Suspense>
                <PhotoEditor photos={[{ source: blob() }]} onSave={save} />
              </Suspense>
            </div>
          )}
        </Show>
      </Match>
      <Match when={!first && !photos()}>
        <Button onClick={() => void host.choose("photo")}>Edit the photo</Button>
      </Match>
    </Switch>
  );
};
// An application changes its pages in place.
if (query.has("nav")) installPageSwap();
const provided = query.get("provider");
render(
  () => (
    <Show when={provided} fallback={<App />}>
      {(locale) => (
        <LocaleProvider locale={locale()}>
          <App />
        </LocaleProvider>
      )}
    </Show>
  ),
  document.getElementById("root")!,
);
