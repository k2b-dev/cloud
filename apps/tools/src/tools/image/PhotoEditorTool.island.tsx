import type { PhotoEditorHandle, PhotoEditorProps, SaveHandler } from "@k2b/luma/editor";
import { files as fileTools } from "@k2b/stdlib/browser";
import { announce, Button, Canvas, Empty, Notice, Pane, useLocale, useToast } from "@k2b/ui/v2";
import { type Component, createSignal, onCleanup, onMount, Show } from "solid-js";
import { askBeforeLeaving } from "../../frame/leave-page";
import ToolScreen from "../../frame/ToolScreen";
import { IMAGE_ACCEPT } from "../../image-intake/formats";
import { disposeHeifDecoder, type ImageIntakeStage } from "../../image-intake/intake";
import { imageIntakeMessages } from "../../image-intake/messages";
import type { Site } from "../../site";
import { type LoadedPhoto, loadPhoto, PhotoLoadError } from "./load-photo";
import { photoMessages } from "./messages";
import { savedName, saveFile } from "./save-file";

type OpenPhoto = LoadedPhoto & { name: string; Editor: Component<PhotoEditorProps> };

export default function PhotoEditorTool(props: { site: Site }) {
  const locale = useLocale();
  const t = () => photoMessages.resolve([locale()]).t;
  const toast = useToast();
  const [photo, setPhoto] = createSignal<OpenPhoto>();
  const [opening, setOpening] = createSignal<{ name: string; stage: ImageIntakeStage }>();
  /** Why the last file did not open. It stands in the empty place, or above the editor, where it covers nothing. */
  const [failure, setFailure] = createSignal<string>();
  let editor: PhotoEditorHandle | undefined;
  let attempt = new AbortController();
  onCleanup(() => {
    attempt.abort();
    disposeHeifDecoder();
  });

  const close = () => {
    editor = undefined;
    setFailure(undefined);
    setPhoto(undefined);
  };

  const failureText = (error: unknown, name: string): string => {
    if (!(error instanceof PhotoLoadError)) {
      reportError(error);
      return t().editorUnavailable;
    }
    const words = {
      unsupported: t().unsupported,
      damaged: t().damaged,
      "too-large": t().tooLarge,
      "decoder-unavailable": t().decoderUnavailable,
    };
    return words[error.reason]({ name });
  };

  const openFiles = async (chosen: readonly File[]) => {
    const file = chosen[0];
    if (!file) return;
    attempt.abort();
    attempt = new AbortController();
    const { signal } = attempt;
    setFailure(undefined);
    setOpening({ name: file.name, stage: "waiting" });
    announce(t().opening({ name: file.name }));
    if (chosen.length > 1) toast(t().oneAtATime);
    try {
      const loaded = await loadPhoto(file, {
        signal,
        onStage: (stage) => {
          if (!signal.aborted) setOpening({ name: file.name, stage });
        },
      });
      const { PhotoEditor } = await import("@k2b/luma/editor");
      signal.throwIfAborted();
      // Asked here and not by another `source`, so that the name and the file of a save always belong to the shown photo.
      if (editor && !(await editor.mayLeave())) return;
      signal.throwIfAborted();
      editor = undefined;
      setPhoto({ ...loaded, name: file.name, Editor: PhotoEditor });
    } catch (error) {
      if (signal.aborted) return;
      setFailure(failureText(error, file.name));
    } finally {
      if (!signal.aborted) setOpening(undefined);
    }
  };

  const pick = async () => {
    try {
      await openFiles([await fileTools.showFileDialog({ accept: IMAGE_ACCEPT })]);
    } catch (error) {
      if (!(error instanceof Error && error.message === "File dialog cancelled")) throw error;
    }
  };

  const save =
    (name: string): SaveHandler =>
    async ({ blob }, { signal }) => {
      const outcome = await saveFile(blob, savedName(name, blob.type), signal).catch((error: unknown) => {
        if (!signal.aborted) reportError(error);
        throw new Error(t().saveFailed);
      });
      if (outcome === "cancelled") throw new Error(t().saveCancelled);
      return outcome === "started" ? "started" : undefined;
    };

  askBeforeLeaving(
    () => photo() !== undefined,
    async () => {
      if (editor && !(await editor.mayLeave())) return false;
      close();
      return true;
    },
  );

  // k2b-ui gap: v2 has no file drop target for a whole page.
  onMount(() => {
    const over = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    const dropped = (event: DragEvent) => {
      const chosen = [...(event.dataTransfer?.files ?? [])];
      if (chosen.length === 0) return;
      event.preventDefault();
      void openFiles(chosen);
    };
    const pasted = (event: ClipboardEvent) => {
      const chosen = [...(event.clipboardData?.files ?? [])];
      if (chosen.length === 0) return;
      event.preventDefault();
      void openFiles(chosen);
    };
    document.addEventListener("dragover", over);
    document.addEventListener("drop", dropped);
    document.addEventListener("paste", pasted);
    onCleanup(() => {
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", dropped);
      document.removeEventListener("paste", pasted);
    });
  });

  const openingText = () => {
    const current = opening();
    if (!current) return undefined;
    if (current.stage === "loading-decoder") return imageIntakeMessages.resolve([locale()]).t[current.stage];
    return t().opening({ name: current.name });
  };

  return (
    <ToolScreen
      site={props.site}
      end={
        <Show when={photo()}>
          <Button variant="ghost" icon="photo-plus" busy={opening() !== undefined} onClick={() => void pick()}>
            {t().openPhoto}
          </Button>
        </Show>
      }
    >
      <Pane label={t().title} scrollKey="tools-image">
        <Show
          when={photo()}
          keyed
          fallback={
            <Empty
              fill
              text={openingText() ?? failure() ?? t().start}
              action={{ label: t().openPhoto, icon: "photo-plus", busy: opening() !== undefined, onClick: () => void pick() }}
            />
          }
        >
          {(open) => (
            <>
              <Show when={failure()}>
                {(text) => (
                  <Notice tone="bad" actions={[{ label: t().dismiss, onClick: () => setFailure(undefined) }]}>
                    {text()}
                  </Notice>
                )}
              </Show>
              <Canvas label={t().title} height="fill">
                <open.Editor
                  source={open.source}
                  name={open.name}
                  originalType={open.originalType}
                  onSave={save(open.name)}
                  onClose={close}
                  ref={(handle) => {
                    editor = handle;
                  }}
                />
              </Canvas>
            </>
          )}
        </Show>
      </Pane>
    </ToolScreen>
  );
}
