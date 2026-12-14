import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Check, Dialog, Field, Icon, Inline, Input, List, Row, SegmentedControl, Text, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { type BaseSummary, ErrorSchema, type FileEntry, type ShareView } from "../../contracts";
import { baseLabel } from "../base-label";
import { useBrowserMessages } from "../browser-messages";
import { apiFailure } from "../file-preview";
import { useFilesMessages } from "../messages";
import { useSharePasswordMessages } from "../share-password-messages";
import { entrySign } from "../v2/entry-sign";
import { storageIcon } from "../v2/files-places";
import { type Crumb, DestinationCrumbs } from "./destination-crumbs.port";
import { useFolderActionMessages } from "./folder-action-messages";

/** Where things go: a storage and a folder in it ("" at its top). */
export type Destination = { baseId: string; folder: string; copy: boolean };

type Validity = "1d" | "7d" | "30d" | "90d" | "unlimited";
const MIB = 1024 * 1024;

/**
 * "Öffentlich teilen" (cloud-dev/files-v2-mockup v4, image 07): a public link to things, or a folder as an upload
 * inbox, with its name, how long it holds, a password and a note. Once made, the same dialog shows the link once with
 * "Link kopieren"; the server never shows it again.
 */
export function ShareDialog(props: {
  baseId: string;
  kind: "download" | "inbox";
  /** What the link shares (download); the folder an inbox fills. */
  paths: readonly string[];
  /** The name the link starts with, and the dialog's quiet line. */
  name: string;
  mark: { icon: string; color?: string };
  onClose: (created: ShareView | null) => void;
}) {
  const b = useBrowserMessages();
  const p = useSharePasswordMessages();
  const a = useFolderActionMessages();
  const [title, setTitle] = createSignal(props.name);
  const [validity, setValidity] = createSignal<Validity>("7d");
  const [password, setPassword] = createSignal("");
  const [note, setNote] = createSignal("");
  const [fileLimit, setFileLimit] = createSignal("100");
  const [totalLimit, setTotalLimit] = createSignal("1024");
  const [uploadNames, setUploadNames] = createSignal(false);
  const [created, setCreated] = createSignal<ShareView | null>(null);
  const inbox = () => props.kind === "inbox";
  const limits = () => {
    const file = Number(fileLimit()) * MIB;
    const total = Number(totalLimit()) * MIB;
    return [file, total].every((value) => Number.isSafeInteger(value) && value > 0) && file <= total ? { file, total } : null;
  };
  const shortPassword = () => password().length > 0 && password().length < 8;
  const making = mutation.create({
    mutation: async (_: null) => {
      const quota = limits() ?? { file: 100 * MIB, total: 1024 * MIB };
      const response = await apiClient.bases[":baseId"].shares.$post({
        param: { baseId: props.baseId },
        json: {
          kind: props.kind,
          paths: inbox() ? [] : [...props.paths],
          folder: inbox() ? (props.paths[0] ?? "") : "",
          title: title().trim(),
          publicNote: note().trim() || undefined,
          expiresIn: validity(),
          maxFileSize: quota.file,
          maxTotalSize: quota.total,
          showUploadNames: uploadNames(),
          password: password() || undefined,
        },
      });
      if (!response.ok) await apiFailure(response, b().shareCreateFailed);
      return response.json();
    },
    onSuccess: (share) => {
      setPassword("");
      setCreated(share);
    },
  });
  onCleanup(making.abort);
  const busy = making.loading;
  const ready = () => Boolean(title().trim()) && !shortPassword() && (!inbox() || limits() !== null);
  const submit = () => {
    if (ready() && !busy()) void making.mutate(null);
  };
  const reach = () => {
    const days = { "1d": 1, "7d": 7, "30d": 30, "90d": 90, unlimited: null }[validity()];
    if (inbox()) return days === null ? a().inboxReachEndless : a().inboxReach(days);
    return days === null ? a().shareReachEndless(props.paths.length) : a().shareReach({ days, count: props.paths.length });
  };
  const close = () => !busy() && props.onClose(created());
  const toast = useToast();
  const copyLink = (url: string) =>
    navigator.clipboard.writeText(url).then(
      () => toast(b().copiedLink, { status: "ok" }),
      () => toast(a().copyFailed, { status: "bad" }),
    );
  return (
    <Dialog
      title={inbox() ? b().shareInboxTitle : b().shareTitle}
      mark={props.mark}
      meta={props.name}
      open
      onOpenChange={(open) => !open && close()}
      dismissible={!busy()}
      foot={
        <Show
          when={created()}
          fallback={
            <>
              <Button disabled={busy()} onClick={() => props.onClose(null)}>
                {b().cancel}
              </Button>
              <Button variant="primary" mutation={making} failed={false} disabled={!ready()} action={submit}>
                {b().createShare}
              </Button>
            </>
          }
        >
          <Button variant="primary" onClick={close}>
            {a().done}
          </Button>
        </Show>
      }
    >
      <Show
        when={created()}
        fallback={
          <>
            <Field name="title" label={b().shareName} hint={a().shareNameHint} error={making.error()?.message || undefined}>
              <Input value={title()} onInput={setTitle} maxLength={200} autofocus autocomplete="off" />
            </Field>
            <Field name="validity" label={a().validity}>
              <SegmentedControl
                label={a().validity}
                value={validity()}
                onChange={(value) => setValidity(value as Validity)}
                options={[
                  { value: "1d", label: b().oneDay },
                  { value: "7d", label: b().sevenDays },
                  { value: "30d", label: b().thirtyDays },
                  { value: "90d", label: b().ninetyDays },
                  { value: "unlimited", label: a().noEnd },
                ]}
              />
            </Field>
            <Show when={inbox()}>
              <Field name="file-limit" label={b().maxFileSize} error={limits() ? undefined : b().quotaInvalid}>
                <Input type="number" min={1} value={fileLimit()} onInput={setFileLimit} align="end" />
              </Field>
              <Field name="total-limit" label={b().maxTotalSize}>
                <Input type="number" min={1} value={totalLimit()} onInput={setTotalLimit} align="end" />
              </Field>
              <Check label={b().showUploadNames} checked={uploadNames()} onChange={setUploadNames} />
            </Show>
            <Field name="password" label={p().password} error={shortPassword() ? a().passwordShort : undefined}>
              <Input
                type="password"
                reveal
                value={password()}
                onInput={setPassword}
                placeholder={a().passwordPlaceholder}
                maxLength={256}
                autocomplete="new-password"
              />
            </Field>
            <Field name="note" label={b().shareNote}>
              <Input multiline rows={2} value={note()} onInput={setNote} placeholder={a().notePlaceholder} maxLength={500} />
            </Field>
            {/* what the link allows, under the fields: a sentence wraps here and stays on the phone, where a foot keeps only its buttons */}
            <Text muted type="meta">
              {reach()}
            </Text>
          </>
        }
      >
        {(share) => (
          <>
            <Text>{inbox() ? b().shareInboxScope : b().shareDownloadScope}</Text>
            <Field name="link" label={b().shareLink} hint={b().linkOnce}>
              <Input value={share().url ?? ""} mono />
            </Field>
            <Inline>
              <Button variant="primary" icon="copy" onClick={() => void copyLink(share().url ?? "")}>
                {b().copyLink}
              </Button>
              <Button variant="ghost" icon="external-link" onClick={() => window.open(share().url ?? "", "_blank", "noopener")}>
                {b().openLink}
              </Button>
            </Inline>
            <Show when={share().passwordProtected}>
              <Text muted>
                <Icon name="lock" /> {p().protected}
              </Text>
            </Show>
          </>
        )}
      </Show>
    </Dialog>
  );
}

type Place = { baseId: string | null; folder: string };

/**
 * "Verschieben nach …" and "Kopieren nach …" (image 08): the person walks the storages and their folders and picks
 * where the things go. Within their storage they move (or copy, when asked to); into another storage they are copied.
 * A folder never lands in itself or below itself. Folders load page by page; a page that failed keeps the folders
 * already shown and tries again in place.
 */
export function DestinationDialog(props: {
  bases: readonly BaseSummary[];
  baseId: string;
  /** The folder the things lie in now. */
  from: string;
  /** The words of the things ("3 Einträge", „Angebot.pdf“) and their sign. */
  what: string;
  mark: { icon: string; color?: string };
  paths: readonly string[];
  copyOnly: boolean;
  onClose: (destination: Destination | null) => void;
}) {
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const a = useFolderActionMessages();
  const locale = useLocale();
  const bases = () => props.bases.filter((base) => base.status === "existing");
  // it opens one level above the things' folder, so its neighbours are one click away (image 08)
  const [place, setPlace] = createSignal<Place>({ baseId: props.baseId, folder: props.from.split("/").slice(0, -1).join("/") });
  // the folder chosen in the list; without one the things go to the place itself
  const [target, setTarget] = createSignal<FileEntry | null>(null);
  const base = () => bases().find((item) => item.id === place().baseId) ?? null;
  const label = (item: BaseSummary) => baseLabel(item, { personal: a().personal }, locale());
  const [folders, setFolders] = createSignal<FileEntry[]>([]);
  const [next, setNext] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [restarted, setRestarted] = createSignal(false);
  let request: AbortController | undefined;
  const load = async (after?: string) => {
    const { baseId, folder } = place();
    request?.abort();
    if (!baseId) return;
    const pending = new AbortController();
    request = pending;
    setLoading(true);
    setFailed(false);
    try {
      const response = await apiClient.bases[":baseId"].entries.$get(
        { param: { baseId }, query: { path: folder, after, type: "directories" } },
        { init: { signal: pending.signal } },
      );
      if (!response.ok) {
        const failure = ErrorSchema.safeParse(
          await response
            .clone()
            .json()
            .catch(() => null),
        );
        if (pending.signal.aborted) return;
        // a continuation the server no longer takes starts the folders again from their start, once
        if (after && failure.success && failure.data.code === "cursor_invalid" && !restarted()) {
          setRestarted(true);
          setFolders([]);
          setNext(null);
          return void load();
        }
        await apiFailure(response, t().unavailable);
      }
      const result = await response.json();
      if (pending.signal.aborted) return;
      const items = result.items.filter(
        (entry: FileEntry) => entry.directory && !(baseId === props.baseId && props.paths.includes(entry.path)),
      );
      setFolders((shown) => (after ? [...shown, ...items] : items));
      setNext(result.next);
    } catch {
      // the folders already shown stay; the page that failed tries again in place
      if (!pending.signal.aborted) setFailed(true);
    } finally {
      if (!pending.signal.aborted) setLoading(false);
    }
  };
  createEffect(
    on(place, () => {
      setTarget(null);
      setFolders([]);
      setNext(null);
      setRestarted(false);
      void load();
    }),
  );
  onCleanup(() => request?.abort());

  const copy = () => props.copyOnly || place().baseId !== props.baseId;
  /** Where the things go: the folder chosen in the list, else the place itself. */
  const destination = () => target()?.path ?? place().folder;
  /** Nothing lands in itself or below itself; a move also needs another folder than the one the things lie in. */
  const invalid = () =>
    !place().baseId ||
    (place().baseId === props.baseId &&
      props.paths.some(
        (path) =>
          destination() === path ||
          destination().startsWith(`${path}/`) ||
          (!copy() && destination() === path.split("/").slice(0, -1).join("/")),
      ));
  const here = () => {
    const current = base();
    if (!current) return a().storages;
    return target()?.name ?? place().folder.split("/").filter(Boolean).at(-1) ?? label(current);
  };
  const crumbs = (): Crumb[] => {
    const current = base();
    const parts = place().folder.split("/").filter(Boolean);
    return [
      { label: a().storages, onGo: () => setPlace({ baseId: null, folder: "" }) },
      ...(current
        ? [
            { label: label(current), icon: storageIcon(current), onGo: () => setPlace({ baseId: current.id, folder: "" }) },
            ...parts.map((part, index) => ({
              label: part,
              onGo: () => setPlace({ baseId: current.id, folder: parts.slice(0, index + 1).join("/") }),
            })),
          ]
        : []),
    ];
  };

  // a new folder where the person stands, which they then enter
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const making = mutation.create({
    mutation: async (chosen: string) => {
      const { baseId, folder } = place();
      if (!baseId) return null;
      const path = [folder, chosen].filter(Boolean).join("/");
      const response = await apiClient.bases[":baseId"].directories.$post({ param: { baseId }, json: { path } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      return { baseId, folder: path };
    },
    onSuccess: (made) => {
      setNaming(false);
      setName("");
      if (made) setPlace(made);
    },
  });
  onCleanup(making.abort);
  const makeFolder = () => {
    const chosen = name().trim();
    if (!chosen || chosen.includes("/") || making.loading()) return;
    void making.mutate(chosen);
  };

  return (
    <Dialog
      title={copy() ? a().copyTitle(props.what) : a().moveTitle(props.what)}
      mark={props.mark}
      meta={a().fromFolder(
        props.from.split("/").filter(Boolean).at(-1) ?? label(bases().find((item) => item.id === props.baseId) ?? bases()[0]!),
      )}
      open
      onOpenChange={(open) => !open && props.onClose(null)}
      footStart={
        <Show when={place().baseId && !naming()}>
          <Button variant="ghost" icon="folder-plus" onClick={() => setNaming(true)}>
            {b().newFolder}
          </Button>
        </Show>
      }
      foot={
        <>
          <Button onClick={() => props.onClose(null)}>{b().cancel}</Button>
          <Button
            variant="primary"
            disabled={invalid()}
            onClick={() => props.onClose({ baseId: place().baseId!, folder: destination(), copy: copy() })}
          >
            {a().toPlace(here())}
          </Button>
        </>
      }
    >
      <Canvas label={a().where}>
        <DestinationCrumbs label={a().where} crumbs={crumbs()} />
      </Canvas>
      <Show when={copy() && !props.copyOnly}>
        <Text muted type="meta">
          {b().otherStorageCopies}
        </Text>
      </Show>
      <Show when={naming()}>
        <Field name="new-folder" label={b().newFolderName} error={making.error()?.message || undefined}>
          <Input
            value={name()}
            onInput={setName}
            autofocus
            autocomplete="off"
            onKeyDown={(event) => {
              if (event.key === "Enter") makeFolder();
              if (event.key === "Escape") {
                event.stopPropagation();
                setNaming(false);
              }
            }}
          />
        </Field>
      </Show>
      <List label={a().where}>
        <Show
          when={place().baseId}
          fallback={
            <For each={bases()}>
              {(item) => (
                <Row
                  icon={storageIcon(item)}
                  lines={[label(item)]}
                  onOpen={() => setPlace({ baseId: item.id, folder: "" })}
                  end={
                    <Button
                      variant="ghost"
                      icon="chevron-right"
                      label={a().enter(label(item))}
                      onClick={() => setPlace({ baseId: item.id, folder: "" })}
                    />
                  }
                />
              )}
            </For>
          }
        >
          <For each={folders()}>
            {(entry) => {
              const enter = () => setPlace({ baseId: place().baseId, folder: entry.path });
              return (
                <Row
                  mark={entrySign(entry)}
                  lines={place().baseId === props.baseId && entry.path === props.from ? [entry.name, a().liesHere] : [entry.name]}
                  // a click chooses the folder, its arrow opens it (image 08)
                  select={{ selected: target()?.path === entry.path, mode: "tint" }}
                  onOpen={() => setTarget((chosen) => (chosen?.path === entry.path ? null : entry))}
                  end={<Button variant="ghost" icon="chevron-right" label={a().enter(entry.name)} onClick={enter} />}
                />
              );
            }}
          </For>
        </Show>
      </List>
      <Show when={place().baseId}>
        <Show when={failed()}>
          <Text tone="bad">{b().loadFailed}</Text>
          <Button icon="refresh" onClick={() => void load(next() ?? undefined)}>
            {b().retry}
          </Button>
        </Show>
        <Show when={!failed() && !loading() && !folders().length && !next()}>
          <Text muted type="meta">
            {a().noFolders}
          </Text>
        </Show>
        <Show when={!failed() && next()}>
          {(cursor) => (
            <Button busy={loading()} onClick={() => void load(cursor())}>
              {b().loadMore}
            </Button>
          )}
        </Show>
      </Show>
    </Dialog>
  );
}
