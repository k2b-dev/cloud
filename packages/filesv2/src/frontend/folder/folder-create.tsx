import { mutation, query } from "@k2b/stdlib/solid";
import { Button, confirm, Dialog, Field, Input, List, type MenuEntry, Row, SegmentedControl, Text, useToast } from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { BATCH_LIMIT, type EditorInfo, type FolderBatchResult } from "../../contracts";
import { isMarkdown } from "../../document-assets";
import { type DocumentKind, documentExtension } from "../../documents";
import type { FileTemplate } from "../../template-contracts";
import { useAssetMessages } from "../asset-messages";
import { useBrowserMessages } from "../browser-messages";
import { apiFailure } from "../file-preview";
import type { CommaMode } from "../folder-plan";
import { createFolderPlanner } from "../folder-planner";
import { useFilesMessages } from "../messages";
import { UploadConflict, uploadFile } from "../uploads";
import { editorUrl } from "../urls";
import { useFolderMessages } from "./folder-messages";

/** Where "Neu" creates: the open folder of a storage, and whether the person may create there. */
export type CreatePlace = {
  baseId: string;
  /** The folder's path in its storage; "" at the top. */
  path: string;
  /** The folder's name for the dialogs' line ("in Küche Lindqvist"). */
  name: string;
  /** The office editor, where an administrator configured one: documents, tables and presentations open in it. */
  editor: EditorInfo | null;
};

type Naming = {
  title: string;
  icon: string;
  label: string;
  initial: string;
  /** Creates the thing under this name and says where it goes next; throws what went wrong. */
  create: (name: string) => Promise<void>;
};

/**
 * "Neu" in a folder (cloud-dev/files-v2-mockup v4, image 05): a new folder or a small tree of them (image 09), a
 * Markdown document, a document, table or presentation of the office editor, a file from a template, or an empty
 * file, each asked for its name in a dialog of its own. What opens in an editor goes there; anything else shows on the
 * folder's page again.
 */
export function createFolderCreate(place: () => CreatePlace) {
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const t = useFilesMessages();
  const assets = useAssetMessages();
  const toast = useToast();
  const [folder, setFolder] = createSignal(false);
  const [naming, setNaming] = createSignal<Naming | null>(null);
  const [picking, setPicking] = createSignal(false);

  const pathOf = (name: string) => (place().path ? `${place().path}/${name}` : name);
  /** The folder's page again, as the server reads it now: the new thing stands in it. */
  const reload = () => window.location.reload();
  const created = async (response: Response | { ok: boolean; json: () => Promise<unknown> }, fallback: string) => {
    if (!response.ok) await apiFailure(response as { json: () => Promise<unknown> }, fallback);
  };
  const document = (kind: DocumentKind, title: string, icon: string): Naming => ({
    title,
    icon,
    label: b().documentName(documentExtension(kind, place().editor?.documentFormat ?? "odf")),
    initial: "",
    create: async (name) => {
      const response = await apiClient.bases[":baseId"].documents.$post({
        param: { baseId: place().baseId },
        json: { path: pathOf(name), kind },
      });
      await created(response, t().unavailable);
      const made = await response.json();
      window.location.assign(editorUrl(place().baseId, made.entry.path));
    },
  });
  const markdown = (): Naming => ({
    title: assets().markdown,
    icon: "markdown",
    label: assets().filename,
    initial: assets().defaultMarkdown,
    create: async (name) => {
      const path = pathOf(isMarkdown(name) ? name : `${name}.md`);
      const response = await apiClient.bases[":baseId"].markdown.$post({ param: { baseId: place().baseId }, json: { path } });
      await created(response, assets().failed);
      const made = await response.json();
      window.location.assign(editorUrl(place().baseId, made.entry.path));
    },
  });
  const empty = (): Naming => ({
    title: f().emptyFile,
    icon: "file-plus",
    label: b().newFileName,
    initial: "",
    create: async (name) => {
      const request = new AbortController();
      let onConflict: "error" | "overwrite" = "error";
      for (;;) {
        try {
          await uploadFile(place().baseId, pathOf(name), new File([], name), {
            onConflict,
            signal: request.signal,
            fallback: t().unavailable,
          });
          toast(b().documentCreated(name), { status: "ok" });
          return reload();
        } catch (error) {
          if (!(error instanceof UploadConflict) || onConflict === "overwrite") throw error;
          const replace = await confirm({
            title: b().replaceTitle,
            description: b().replaceQuestion(name),
            confirm: b().replaceAll,
            cancel: b().cancel,
            danger: true,
          });
          if (!replace) return;
          onConflict = "overwrite";
        }
      }
    },
  });
  const fromTemplate = (template: FileTemplate): Naming => ({
    title: assets().template,
    icon: "file-description",
    label: assets().filename,
    initial: template.filename,
    create: async (name) => {
      const response = await apiClient.templates[":id"].use.$post({
        param: { id: template.id },
        json: { baseId: place().baseId, path: pathOf(name) },
      });
      await created(response, assets().failed);
      toast(b().documentCreated(name), { status: "ok" });
      reload();
    },
  });

  const items = (): MenuEntry[] => [
    { label: b().newFolder, icon: "folder-plus", keys: "⇧N", onClick: () => setFolder(true) },
    "separator",
    { label: assets().markdown, icon: "markdown", onClick: () => setNaming(markdown()) },
    ...(place().editor
      ? [
          { label: f().textDocument, icon: "file-text", onClick: () => setNaming(document("text", f().textDocument, "file-text")) },
          { label: f().spreadsheet, icon: "table", onClick: () => setNaming(document("spreadsheet", f().spreadsheet, "table")) },
          {
            label: f().presentation,
            icon: "presentation",
            onClick: () => setNaming(document("presentation", f().presentation, "presentation")),
          },
        ]
      : []),
    { label: f().fromTemplate, icon: "file-description", onClick: () => setPicking(true) },
    { label: f().emptyFile, icon: "file-plus", onClick: () => setNaming(empty()) },
  ];

  const dialogs = (): JSX.Element => (
    <>
      <Show when={folder()}>
        <NewFolder place={place()} onClose={() => setFolder(false)} onDone={reload} />
      </Show>
      <Show when={naming()}>{(asked) => <NameDialog place={place()} naming={asked()} onClose={() => setNaming(null)} />}</Show>
      <TemplatePicker
        open={picking()}
        onClose={() => setPicking(false)}
        onPick={(template) => {
          setPicking(false);
          setNaming(fromTemplate(template));
        }}
      />
    </>
  );
  /** "Neuer Ordner", as ⇧N on the page opens it. */
  const newFolder = () => setFolder(true);
  return { items, dialogs, newFolder };
}

/** One name for a new thing in the folder, in a dialog of its own; its failure stays in the dialog. */
function NameDialog(props: { place: CreatePlace; naming: Naming; onClose: () => void }) {
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const t = useFilesMessages();
  const [name, setName] = createSignal(props.naming.initial);
  const making = mutation.create({
    mutation: async (chosen: string) => {
      await props.naming.create(chosen).catch((error: unknown) => {
        throw error instanceof Error ? error : new Error(t().unavailable);
      });
    },
  });
  onCleanup(making.abort);
  const busy = making.loading;
  const failure = () => making.error()?.message ?? "";
  const submit = async () => {
    const chosen = name().trim();
    if (!chosen || busy()) return;
    if ((await making.mutate(chosen)) === "success") props.onClose();
  };
  return (
    <Dialog
      title={props.naming.title}
      mark={{ icon: props.naming.icon }}
      meta={f().inFolder(props.place.name)}
      open
      onOpenChange={(open) => !open && !busy() && props.onClose()}
      dismissible={!busy()}
      foot={
        <>
          <Button disabled={busy()} onClick={props.onClose}>
            {b().cancel}
          </Button>
          <Button variant="primary" mutation={making} failed={false} disabled={!name().trim()} action={() => void submit()}>
            {f().createIt}
          </Button>
        </>
      }
    >
      <Field name="name" label={props.naming.label} error={failure() || undefined}>
        <Input
          value={name()}
          onInput={setName}
          autofocus
          autocomplete="off"
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </Field>
    </Dialog>
  );
}

/** "Neuer Ordner" (image 09): one name or a small tree, each planned folder checked against the storage as it is typed. */
function NewFolder(props: { place: CreatePlace; onClose: () => void; onDone: (result: FolderBatchResult) => void }) {
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const t = useFilesMessages();
  const planner = createFolderPlanner({
    baseId: props.place.baseId,
    parent: props.place.path,
    onDone: (result) => {
      props.onClose();
      props.onDone(result);
    },
    // a partial outcome stays in the dialog; the folder's page shows what exists once it closes
    onPartial: () => undefined,
    messages: b,
    unavailable: () => t().unavailable,
  });
  const tone = (value: string) => (value === "danger" ? "bad" : value === "success" ? "ok" : undefined);
  return (
    <Dialog
      title={b().newFolder}
      mark={{ icon: "folder-plus" }}
      meta={f().inFolder(props.place.name)}
      open
      onOpenChange={(open) => !open && !planner.saving() && props.onClose()}
      dismissible={!planner.saving()}
      foot={
        <>
          <Button disabled={planner.saving()} onClick={props.onClose}>
            {b().cancel}
          </Button>
          <Button variant="primary" busy={planner.saving()} disabled={!planner.canSubmit()} onClick={() => void planner.submit()}>
            {b().createFolders(planner.toCreate())}
          </Button>
        </>
      }
    >
      <Field name="folders" label={b().newFolderName} hint={b().newFolderHint}>
        <Input
          value={planner.input()}
          onInput={planner.setInput}
          autofocus
          autocomplete="off"
          onKeyDown={(event) => {
            if (event.key === "Enter") void planner.submit();
          }}
        />
      </Field>
      <Show when={planner.plan().comma}>
        <SegmentedControl
          label={b().folderComma}
          value={planner.commas()}
          onChange={(value) => planner.setCommas(value as CommaMode)}
          options={[
            { value: "split", label: b().folderCommaSplit },
            { value: "literal", label: b().folderCommaLiteral },
          ]}
        />
      </Show>
      <Text tone={tone(planner.summary().tone)} muted={planner.summary().tone === "hint"} type="meta">
        {planner.summary().text}
      </Text>
      <Show when={planner.rows().length > 0}>
        <List label={b().folderPreview}>
          <For each={planner.rows().slice(0, BATCH_LIMIT)}>
            {(planned) => (
              <Row
                icon={planner.icon(planned)}
                level={Math.min(planned.depth + 1, 6) as 1 | 2 | 3 | 4 | 5 | 6}
                lines={[planned.name || b().folderEmptyName]}
                end={
                  <Show when={planner.note(planned)}>
                    {(note) => (
                      <Text type="meta" tone={tone(note().tone)} muted={note().tone === "muted"}>
                        {note().text}
                      </Text>
                    )}
                  </Show>
                }
              />
            )}
          </For>
        </List>
      </Show>
    </Dialog>
  );
}

/** "Aus Vorlage …": the templates the person may use, searchable, page by page. */
function TemplatePicker(props: { open: boolean; onClose: () => void; onPick: (template: FileTemplate) => void }) {
  const assets = useAssetMessages();
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const [search, setSearch] = createSignal("");
  // the templates load once the person opens the picker, never with the folder's page
  const list = query.createInfinite({
    enabled: () => props.open,
    source: () => search().trim(),
    loadPage: async (q, { cursor, abortSignal }) => {
      const response = await apiClient.templates.$get(
        { query: { q, after: typeof cursor === "string" ? cursor : undefined } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) await apiFailure(response, assets().failed);
      return response.json();
    },
    getNextCursor: (page) => page.next,
  });
  const templates = () => list.pages().flatMap((page) => page.items);
  return (
    <Dialog
      title={assets().template}
      mark={{ icon: "file-description" }}
      meta={assets().templateHint}
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      foot={<Button onClick={props.onClose}>{b().cancel}</Button>}
    >
      <Input type="search" icon="search" value={search()} onInput={setSearch} label={f().templateSearch} autofocus />
      <Show when={!list.error()} fallback={<Text tone="bad">{assets().failed}</Text>}>
        <List label={assets().template}>
          <For each={templates()}>
            {(template) => (
              <Row
                icon="file-description"
                lines={[template.name, template.description || template.filename]}
                action={{ label: template.name, onClick: () => props.onPick(template) }}
              />
            )}
          </For>
        </List>
        <Show when={list.hasMore()}>
          <Button busy={list.loadingMore()} onClick={() => void list.loadMore()}>
            {b().loadMore}
          </Button>
        </Show>
      </Show>
    </Dialog>
  );
}
