import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { Button, Dialog } from "@k2b/ui/v2";
import { createSignal, lazy, Match, Show, Suspense, Switch } from "solid-js";
import { render } from "solid-js/web";
import type { SavedPhoto } from "../src";
import type { PhotoEditorHandle } from "../src/editor";

// The page of a caller. It loads the editor only when a person opens it, and keeps what the editor hands over.
const PhotoEditor = lazy(async () => ({ default: (await import("../src/editor")).PhotoEditor }));

const host = {
  saved: [] as SavedPhoto[],
  kept: 0,
  closed: 0,
  /** What the caller does with the next file: it takes it, refuses it, or takes it once `release` is called. */
  answer: "take" as "take" | "refuse" | "wait",
  release: () => {},
  signal: undefined as AbortSignal | undefined,
  handle: undefined as PhotoEditorHandle | undefined,
  /** Opens a file by its name, or a file that the test made. */
  choose: async (_name: string, _blob?: Blob) => {},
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
  const [file, setFile] = createSignal<{ name: string; blob: Blob }>();
  host.choose = async (name, blob) => void setFile({ name, blob: blob ?? (await load(name)) });
  const first = query.get("file");
  if (first) void host.choose(first);
  // Another editor below the first one.
  const [second, setSecond] = createSignal<Blob>();
  const other = query.get("second");
  if (other) void load(other).then(setSecond);

  const save = async (saved: SavedPhoto, { signal }: { signal: AbortSignal }) => {
    host.saved.push(saved);
    host.signal = signal;
    if (host.answer === "refuse") throw new Error("There is no space left in this folder.");
    if (host.answer === "wait") await new Promise<void>((resolve) => (host.release = resolve));
  };
  const editor = () => (
    <Suspense>
      <Show when={file()}>
        {(file) => (
          <PhotoEditor
            source={file().blob}
            name={file().name}
            onSave={save}
            onClose={() => {
              host.closed++;
              setFile(undefined);
            }}
            onSourceKept={(source) => {
              host.kept++;
              setFile({ name: "kept", blob: source });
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
          open={file() !== undefined}
          onOpenChange={async (open) => {
            if (!open && (await host.handle?.mayLeave())) setFile(undefined);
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
                <PhotoEditor source={blob()} onSave={save} />
              </Suspense>
            </div>
          )}
        </Show>
      </Match>
      <Match when={!first && !file()}>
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
