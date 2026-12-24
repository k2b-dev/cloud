import {
  BottomSheet,
  Button,
  bottomSheetOptions,
  dialogCore,
  Illustration,
  InlineGuidance,
  PanelDialog,
  Placeholder,
  panelDialogOptions,
  useLocale,
} from "@k2b/ui";
import { createEffect, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { apiClient } from "../api/client";
import { type BaseSummary, ErrorSchema, type FileEntry } from "../contracts";
import { baseLabel } from "./base-label";
import { useBrowserMessages } from "./browser-messages";
import { apiFailure } from "./file-preview";
import { useFilesMessages } from "./messages";
import { useStateMessages } from "./state-messages";

export type Destination = { baseId: string; folder: string };
type Location = { baseId: string | null; folder: string };

/** Phones, where the picker is a bottom sheet with detents, as `@k2b/ui` sheets switch. */
const PHONE_QUERY = "(max-width: 63.999rem)";

/**
 * Folder picker for move and copy. Storage locations are the first level of folders; another location always means a
 * copy. On a phone it is a bottom sheet that opens at half height as a preview of the folders; elsewhere a dialog.
 */
export function openDestinationDialog(options: {
  bases: readonly BaseSummary[];
  sourceBaseId: string;
  sourcePaths: readonly string[];
  initialFolder: string;
  copyOnly?: boolean;
}): Promise<(Destination & { copy: boolean }) | null> {
  const phone = typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches;
  return dialogCore
    .open<(Destination & { copy: boolean }) | null>(
      (close, context) => <DestinationPicker {...options} close={close} sheet={phone ? () => void context.requestDismiss() : undefined} />,
      phone ? { ...bottomSheetOptions, history: true } : panelDialogOptions,
    )
    .then((value) => value ?? null);
}

function DestinationPicker(props: {
  bases: readonly BaseSummary[];
  sourceBaseId: string;
  sourcePaths: readonly string[];
  initialFolder: string;
  copyOnly?: boolean;
  close: (value: (Destination & { copy: boolean }) | null) => void;
  /** On a phone: the sheet's dismiss, which keeps dialogCore's dismiss path. */
  sheet?: () => void;
}) {
  const b = useBrowserMessages();
  const locale = useLocale();
  const t = useFilesMessages();
  const s = useStateMessages();
  const [location, setLocation] = createSignal<Location>({ baseId: props.sourceBaseId, folder: props.initialFolder });
  const bases = () => props.bases.filter((base) => base.status === "existing");
  const base = () => bases().find((item) => item.id === location().baseId) ?? null;
  const [folders, setFolders] = createSignal<FileEntry[]>([]);
  const [next, setNext] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal(false);
  const [reset, setReset] = createSignal(false);
  let request: AbortController | undefined;
  const load = async (after?: string) => {
    const { baseId, folder } = location();
    request?.abort();
    const pending = new AbortController();
    request = pending;
    if (!baseId) {
      setFolders([]);
      setNext(null);
      return;
    }
    setLoading(true);
    setError(false);
    try {
      const response = await apiClient.bases[":baseId"].entries.$get(
        { param: { baseId }, query: { path: folder, after, type: "directories" } },
        { init: { signal: pending.signal } },
      );
      if (!response.ok) {
        const failure = ErrorSchema.safeParse(await response.clone().json());
        if (pending.signal.aborted) return;
        if (after && failure.success && failure.data.code === "cursor_invalid") {
          setFolders([]);
          setNext(null);
          setReset(true);
          await load();
          return;
        }
        await apiFailure(response, t().unavailable);
      }
      const result = await response.json();
      if (pending.signal.aborted) return;
      const items = result.items.filter(
        (entry: FileEntry) => entry.directory && !(baseId === props.sourceBaseId && props.sourcePaths.includes(entry.path)),
      );
      setFolders((previous) => (after ? [...previous, ...items] : items));
      setNext(result.next);
    } catch {
      if (!pending.signal.aborted) setError(true);
    } finally {
      if (!pending.signal.aborted) setLoading(false);
    }
  };
  createEffect(() => {
    location();
    setFolders([]);
    setNext(null);
    void load();
  });
  onCleanup(() => request?.abort());
  const copy = () => props.copyOnly || location().baseId !== props.sourceBaseId;
  const crumbs = () => location().folder.split("/").filter(Boolean);
  // Inside the source base nothing may land in its own subtree; a move additionally needs a different parent.
  const invalid = () =>
    !location().baseId ||
    (location().baseId === props.sourceBaseId &&
      props.sourcePaths.some(
        (path) =>
          location().folder === path ||
          location().folder.startsWith(`${path}/`) ||
          (!copy() && location().folder === path.split("/").slice(0, -1).join("/")),
      ));
  const tile = (icon: string, label: string, onClick: () => void) => (
    <button type="button" class="filesv2-picker__tile" onClick={onClick}>
      <i class={icon} aria-hidden="true" />
      <span class="filesv2-picker__label" title={label}>
        {label}
      </span>
    </button>
  );
  const frame = (children: JSX.Element) =>
    props.sheet ? (
      <BottomSheet detents onDismiss={props.sheet}>
        {children}
      </BottomSheet>
    ) : (
      <PanelDialog>{children}</PanelDialog>
    );
  return frame(
    <>
      <PanelDialog.Header title={b().chooseDestination} icon="ti ti-folder-symlink" close={() => props.close(null)} />
      <PanelDialog.Body>
        <Show when={reset()}>
          <InlineGuidance tone="info">{b().cursorReset}</InlineGuidance>
        </Show>
        <InlineGuidance icon="ti ti-info-circle">{copy() ? b().otherStorageCopies : b().sameStorageMoves}</InlineGuidance>
        <nav aria-label={t().breadcrumbs} class="flex min-h-7 flex-wrap items-center gap-1 text-sm">
          <Button size="xs" variant={location().baseId ? "text" : "subtle"} onClick={() => setLocation({ baseId: null, folder: "" })}>
            <i class="ti ti-database" aria-hidden="true" />
            {t().storage}
          </Button>
          <Show when={base()}>
            {(current) => (
              <>
                <span aria-hidden="true" class="text-dimmed">
                  /
                </span>
                <Button
                  size="xs"
                  variant={crumbs().length ? "text" : "subtle"}
                  onClick={() => setLocation({ baseId: current().id, folder: "" })}
                >
                  {baseLabel(current(), b(), locale())}
                </Button>
              </>
            )}
          </Show>
          <For each={crumbs()}>
            {(name, index) => (
              <>
                <span aria-hidden="true" class="text-dimmed">
                  /
                </span>
                <Button
                  size="xs"
                  variant={index() === crumbs().length - 1 ? "subtle" : "text"}
                  onClick={() =>
                    setLocation({
                      baseId: location().baseId,
                      folder: crumbs()
                        .slice(0, index() + 1)
                        .join("/"),
                    })
                  }
                >
                  {name}
                </Button>
              </>
            )}
          </For>
        </nav>
        <div class="filesv2-picker" role="list" aria-label={b().chooseDestination}>
          <Show
            when={location().baseId}
            fallback={
              <For each={bases()}>
                {(item) =>
                  tile(item.kind === "users" ? "ti ti-home" : "ti ti-users", baseLabel(item, b(), locale()), () =>
                    setLocation({ baseId: item.id, folder: "" }),
                  )
                }
              </For>
            }
          >
            {/* a further page adds to the folders already listed, also while it loads and when it fails */}
            <For each={folders()}>
              {(entry) => tile("ti ti-folder", entry.name, () => setLocation({ baseId: location().baseId, folder: entry.path }))}
            </For>
            <Show when={loading() && !next()}>
              <Placeholder state="loading" class="filesv2-picker__state" description={t().loadingFiles} />
            </Show>
            <Show when={error()}>
              {/* the folders already listed stay, so a further page that failed is one line under them */}
              <Show
                when={folders().length}
                fallback={
                  <Placeholder
                    state="error"
                    class="filesv2-picker__state"
                    title={b().folderNotLoaded}
                    description={s().againText}
                    illustration={<Illustration name="error" />}
                    inlineAction={{ label: s().again, onClick: () => void load(next() ?? undefined) }}
                  />
                }
              >
                <Placeholder
                  state="error"
                  variant="inline"
                  class="filesv2-picker__state"
                  description={b().loadFailed}
                  inlineAction={{ label: b().retry, onClick: () => void load(next() ?? undefined) }}
                />
              </Show>
            </Show>
            <Show when={!loading() && !error() && !folders().length && !next()}>
              <Placeholder class="filesv2-picker__state" description={b().noSubfolders} illustration={<Illustration name="folder" />} />
            </Show>
          </Show>
        </div>
        <Show when={!error() && next()}>
          {(cursor) => (
            <Button variant="ghost" loading={loading()} onClick={() => void load(cursor())}>
              {b().more}
            </Button>
          )}
        </Show>
      </PanelDialog.Body>
      <PanelDialog.Footer>
        <Button variant="ghost" onClick={() => props.close(null)}>
          {b().cancel}
        </Button>
        <Button
          variant="primary"
          disabled={invalid()}
          onClick={() => props.close({ baseId: location().baseId!, folder: location().folder, copy: copy() })}
        >
          <i class={copy() ? "ti ti-copy" : "ti ti-arrow-move-right"} aria-hidden="true" />
          {copy() ? b().copyHere : b().moveHere}
        </Button>
      </PanelDialog.Footer>
    </>,
  );
}
