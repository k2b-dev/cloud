import { files as fileTools, isComposingKey } from "@k2b/stdlib/browser";
import { hotkeys } from "@k2b/stdlib/solid";
import {
  announce,
  Bar,
  Button,
  createCollectionSelection,
  Dialog,
  Empty,
  Field,
  FileDropTarget,
  Illustration,
  Input,
  Notice,
  Pane,
  Progress,
  Prose,
  Row,
  Section,
  SelectionBar,
  StatusRow,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { askBeforeLeaving } from "../../frame/leave-page";
import ToolScreen from "../../frame/ToolScreen";
import type { Site } from "../../site";
import type { ComposeNotice } from "./compose";
import {
  addSource,
  arrive,
  emptyHistory,
  type History,
  heldForms,
  type Layout,
  movePages,
  mustWait,
  type PageRef,
  planOf,
  rotatePages,
  type Source,
  type Step,
  step,
  stepPages,
  suggestedName,
  undo,
  validName,
} from "./document";
import { errorTexts, noticeText, pdfMessages, standsOut } from "./messages";
import PageGrid from "./PageGrid";
import type { Picture, Previews, Wanted } from "./previews";
import type { PdfWorker } from "./work";

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_PAGES = 5000;

type Opened = Source & { bytes: Uint8Array<ArrayBuffer> };
type Refused = { id: string; name: string; text: () => string };
type Saving =
  | { phase: "making"; done: number; total: number }
  | { phase: "ready"; bytes: Uint8Array<ArrayBuffer>; notices: ComposeNotice[]; files: readonly string[]; of: Layout }
  | { phase: "failed"; text: string };

export default function PdfEditor(props: { site: Site }) {
  const locale = useLocale();
  const t = () => pdfMessages.resolve([locale()]).t;
  const language = () => (locale().startsWith("de") ? "de" : "en");
  const toast = useToast();

  const [history, setHistory] = createSignal<History>(emptyHistory);
  const layout = () => history().now;
  const pages = () => layout().pages;
  // every file that was added, also one a step back took away again
  const [opened, setOpened] = createSignal<ReadonlyMap<string, Opened>>(new Map());
  const source = (id: string) => opened().get(id);
  const files = createMemo(() => layout().sources.map((id) => source(id)!));
  const [refused, setRefused] = createSignal<readonly Refused[]>([]);
  /** Files with form fields that could not simply follow the others. One put first stays here for a step back. */
  const [held, setHeld] = createSignal<readonly Opened[]>([]);
  const forms = createMemo(() => heldForms(files(), held()));
  const [reading, setReading] = createSignal<{ done: number; total: number }>();
  const [pictures, setPictures] = createSignal<ReadonlyMap<string, Picture>>(new Map());
  const [saving, setSaving] = createSignal<Saving>();
  const [name, setName] = createSignal("");

  const selection = createCollectionSelection({ ids: () => pages().map((page) => page.key), checklist: true });
  const chosen = () => selection.selected().size;

  let worker: Promise<PdfWorker> | undefined;
  /** The code of the worker loads with the first file. A load that failed is tried again with the next one. */
  const pdfWorker = () => {
    worker ??= import("./work").then(
      (module) => module.createPdfWorker(),
      (error: unknown) => {
        worker = undefined;
        throw error;
      },
    );
    return worker;
  };
  const [noPictures, setNoPictures] = createSignal(false);
  let previews: Previews | undefined;
  let loading: Promise<void> | undefined;
  let wanted: readonly Wanted[] = [];
  const loadPreviews = () => {
    setNoPictures(false);
    loading ??= import("./previews").then(
      (module) => {
        previews = module.createPreviews({
          bytes: (id) => (layout().sources.includes(id) ? source(id)?.bytes : undefined),
          width: () => Math.round(200 * Math.min(devicePixelRatio, 2)),
          onChange: setPictures,
        });
        previews.show(wanted);
      },
      () => {
        loading = undefined;
        setNoPictures(true);
      },
    );
  };
  const want = (next: readonly Wanted[]) => {
    wanted = next;
    previews?.show(next);
  };

  // ---- opening files ----

  let nextId = 0;
  let intake = new AbortController();
  /** A chosen file that is not read yet; `since` counts the steps that the person took after choosing it. */
  type Chosen = { file: File; since: number };
  const queue: Chosen[] = [];
  let current: Chosen | undefined;
  let working = false;
  const refuse = (id: string, fileName: string, text: () => string) => setRefused((all) => [...all, { id, name: fileName, text }]);
  const totalBytes = () => [...files(), ...forms().waiting].reduce((sum, file) => sum + file.size, 0);

  /** A file with form fields can only be the first one; the page says so before the person arranges anything. */
  const take = (file: Opened, since: number) => {
    setOpened((all) => new Map(all).set(file.id, file));
    loadPreviews();
    if (mustWait(files(), file)) return setHeld((all) => [...all, file]);
    setHistory((history) => arrive(history, file, since));
  };

  const read = async (chosen: Chosen, signal: AbortSignal) => {
    const { file } = chosen;
    const id = `f${++nextId}`;
    const say = (code: keyof (typeof errorTexts)["en"]) => () => errorTexts[language()][code](file.name);
    if (totalBytes() + file.size > MAX_BYTES) return refuse(id, file.name, say("TOO_LARGE"));
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      signal.throwIfAborted();
      const done = await (await pdfWorker()).run({ type: "inspect", bytes }, signal);
      if (done.type !== "inspected") return;
      const result = done.result;
      if (!result.ok) return refuse(id, file.name, say(result.error.code));
      const info = result.data;
      if (info.protection !== "none")
        return refuse(id, file.name, say(info.protection === "password" ? "PASSWORD_REQUIRED" : "RESTRICTED"));
      if (info.dynamicForm) return refuse(id, file.name, say("UNSUPPORTED"));
      const count = [...files(), ...forms().waiting].reduce((sum, each) => sum + each.pages.length, 0);
      if (count + info.pages.length > MAX_PAGES) return refuse(id, file.name, say("TOO_MANY_PAGES"));
      take({ id, name: file.name, size: file.size, pages: info.pages, form: info.fields.length > 0, bytes }, chosen.since);
    } catch {
      if (!signal.aborted) refuse(id, file.name, () => t().workerFailed);
    }
  };

  const pump = async () => {
    if (working) return;
    working = true;
    const signal = intake.signal;
    let done = 0;
    while (queue.length > 0 && !signal.aborted) {
      setReading({ done: done + 1, total: done + queue.length });
      current = queue.shift()!;
      await read(current, signal);
      current = undefined;
      done += 1;
    }
    working = false;
    setReading();
    // a cancel may have been followed by new files
    if (queue.length > 0) void pump();
  };
  const addFiles = (list: File[]) => {
    queue.push(...list.map((file) => ({ file, since: 0 })));
    void pump();
  };
  const refuseDropped = (list: File[]) => {
    for (const file of list) refuse(`f${++nextId}`, file.name, () => t().notPdf({ file: file.name }));
  };
  const cancelReading = () => {
    queue.length = 0;
    intake.abort();
    intake = new AbortController();
    setReading();
  };
  const choose = async () => {
    try {
      addFiles(await fileTools.showFileDialog({ accept: "application/pdf,.pdf", multiple: true }));
    } catch {
      // the person closed the dialog
    }
  };

  /** A step of the person, or a step back. Files that are still being read go beneath it. */
  const act = (next: (history: History) => History, steps: 1 | -1 = 1) => {
    const before = history();
    const after = setHistory(next);
    if (after === before) return;
    for (const chosen of current ? [current, ...queue] : queue) chosen.since = Math.max(0, chosen.since + steps);
  };
  const putFirst = (file: Opened) => act((history) => step(history, addSource(history.now, file, true)));
  /** Forgets what a removed file left behind: its bytes, its open document and its pictures. */
  const forget = () => {
    const needed = new Set([...history().before, history().now].flatMap((each) => each.sources));
    for (const file of held()) needed.add(file.id);
    setOpened((all) => new Map([...all].filter(([id]) => needed.has(id))));
    previews?.keep(layout().sources);
  };
  const leaveOut = (file: Opened) => {
    setHeld((all) => all.filter((each) => each.id !== file.id));
    forget();
  };

  // ---- changing pages ----

  const change = (next: (current: Layout) => Layout) => act((history) => step(history, next(history.now)));
  const move = (keys: ReadonlySet<string>, index: number) => {
    change((current) => movePages(current, keys, index));
    announce(t().moved({ count: keys.size, position: pages().findIndex((page) => keys.has(page.key)) + 1 }));
  };
  const stepChosen = (by: Step) => {
    const keys = selection.selected();
    change((current) => stepPages(current, keys, by));
    announce(t().moved({ count: keys.size, position: pages().findIndex((page) => keys.has(page.key)) + 1 }));
  };
  const rotate = (keys: ReadonlySet<string>, by: 90 | -90) => {
    change((current) => rotatePages(current, keys, by));
    announce(t().turned({ count: keys.size }));
  };
  const back = () => {
    act(undo, -1);
    forget();
  };
  // The key belongs to the pages. A registered shortcut takes it from text fields too, so there is none while the save
  // dialog is open: there it takes back typing, and the PDF is made from the pages as they stand.
  const dialogOpen = createMemo(() => saving() !== undefined);
  createEffect(() => {
    if (dialogOpen()) return;
    const shortcut = hotkeys.create({ "mod+z": { label: t().undo, run: () => void back() } });
    onCleanup(shortcut.dispose);
  });

  const startOver = async () => {
    const confirmed = await Dialog.confirm({
      title: t().startOverTitle,
      description: t().startOverText,
      confirm: t().startOver,
      danger: true,
      cancel: t().cancel,
    });
    if (!confirmed) return;
    cancelReading();
    previews?.dispose();
    previews = loading = undefined;
    selection.clear();
    setHistory(emptyHistory);
    setOpened(new Map());
    setHeld([]);
    setRefused([]);
  };

  // ---- saving ----

  let making: AbortController | undefined;
  const closeSave = () => {
    making?.abort();
    making = undefined;
    setSaving();
  };
  const save = async () => {
    closeSave();
    const abort = new AbortController();
    making = abort;
    const of = layout();
    const plan = planOf(of);
    const chosenFiles = plan.files.map((id) => source(id)!);
    const first = chosenFiles[0]!;
    setName(suggestedName(first.name, chosenFiles.length > 1 ? t().suffixCombined : t().suffixEdited));
    setSaving({ phase: "making", done: 0, total: 1 });
    try {
      const done = await (await pdfWorker()).run(
        { type: "compose", files: chosenFiles.map((file) => file.bytes), plan },
        abort.signal,
        (step, total) => setSaving({ phase: "making", done: step, total }),
      );
      if (done.type !== "composed" || abort.signal.aborted) return;
      const result = done.result;
      if (result.ok)
        return setSaving({
          phase: "ready",
          bytes: result.bytes,
          notices: result.notices,
          files: chosenFiles.map((file) => file.name),
          of,
        });
      const file = result.error.file === undefined ? t().newPdf : chosenFiles[result.error.file]!.name;
      setSaving({ phase: "failed", text: errorTexts[language()][result.error.code](file) });
    } catch {
      if (!abort.signal.aborted) setSaving({ phase: "failed", text: t().workerFailed });
    }
  };
  /** The arrangement that the person has in a downloaded file. A step back can lead to it again. */
  let saved: Layout | undefined;
  const download = () => {
    const current = saving();
    if (current?.phase !== "ready" || !validName(name())) return;
    fileTools.downloadFileFromContent(new Blob([current.bytes], { type: "application/pdf" }), name().trim(), "application/pdf");
    saved = current.of;
    closeSave();
    toast(t().downloaded, { status: "ok" });
  };

  // A changed arrangement exists only in this tab. Once the person said to leave, nothing asks a second time.
  let leaving = false;
  const unsaved = () => !leaving && history().before.length > 1 && history().now !== saved;
  askBeforeLeaving(unsaved, async () => {
    leaving = await Dialog.confirm({ title: t().leaveTitle, description: t().leaveText, confirm: t().leave });
    return leaving;
  });
  onMount(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (unsaved()) event.preventDefault();
    };
    // a page that comes back from the browser's memory asks again
    const shown = () => {
      leaving = false;
    };
    addEventListener("beforeunload", warn);
    addEventListener("pageshow", shown);
    onCleanup(() => {
      removeEventListener("beforeunload", warn);
      removeEventListener("pageshow", shown);
    });
  });
  onCleanup(() => {
    cancelReading();
    closeSave();
    previews?.dispose();
    void worker?.then((each) => each.dispose());
  });

  // ---- drawing ----

  const facts = (page: PageRef, index: number) => {
    const file = source(page.source)!;
    const info = file.pages[page.page - 1]!;
    const number = layout().sources.indexOf(page.source) + 1;
    return {
      width: info.width,
      height: info.height,
      rotation: info.rotation,
      label: files().length > 1 ? `${index + 1} · ${t().fileNumber({ number })}` : String(index + 1),
      name: t().pageName({ number: index + 1, file: file.name, page: page.page }),
    };
  };
  const lead = () => `${t().pageCount({ count: pages().length })} · ${t().fileCount({ count: files().length })}`;
  const makingOf = () => {
    const current = saving();
    return current?.phase === "making" ? current : undefined;
  };
  const failedOf = () => {
    const current = saving();
    return current?.phase === "failed" ? current : undefined;
  };
  const noticesOf = (strong: boolean) => {
    const current = saving();
    if (current?.phase !== "ready") return [];
    return current.notices
      .filter((notice) => standsOut(notice.code) === strong)
      .map((notice) => noticeText(language(), notice, notice.file === undefined ? t().newPdf : current.files[notice.file]!));
  };

  return (
    <ToolScreen
      site={props.site}
      primary={
        pages().length > 0
          ? { label: t().save, icon: "download", onClick: () => void save() }
          : { label: t().addFirst, icon: "file-plus", onClick: () => void choose() }
      }
      end={
        <Show
          when={pages().length > 0}
          fallback={
            <>
              <Show when={history().before.length > 0}>
                <Button variant="ghost" icon="arrow-back-up" onClick={back}>
                  {t().undo}
                </Button>
              </Show>
              <Button variant="primary" floats icon="file-plus" onClick={() => void choose()}>
                {t().addFirst}
              </Button>
            </>
          }
        >
          <Button variant="ghost" danger icon="trash" onClick={() => void startOver()}>
            {t().startOver}
          </Button>
          <Button variant="ghost" icon="arrow-back-up" disabled={history().before.length === 0} onClick={back}>
            {t().undo}
          </Button>
          <Button icon="file-plus" onClick={() => void choose()}>
            {t().add}
          </Button>
          <Button variant="primary" floats icon="download" onClick={() => void save()}>
            {t().save}
          </Button>
        </Show>
      }
    >
      <FileDropTarget label={t().dropHint} accept="application/pdf,.pdf" onFiles={addFiles} onReject={refuseDropped} />
      <Pane
        label={t().gridLabel}
        scrollKey="tools-pdf"
        status={
          pages().length > 0 && (
            <StatusRow
              lead={lead()}
              facts={[{ after: t().staysLocal }]}
              select={{
                label: t().selectAll,
                checked: chosen() === 0 ? false : chosen() === pages().length ? true : "mixed",
                onChange: (checked) => (checked ? selection.all() : selection.clear()),
              }}
            />
          )
        }
      >
        <Show when={reading()}>
          {(current) => (
            <Bar
              start={<Progress value={current().done - 1} of={current().total} label={t().readingProgress(current())} />}
              end={<Button onClick={cancelReading}>{t().cancel}</Button>}
            />
          )}
        </Show>
        <For each={forms().waiting}>
          {(file) => (
            <Show
              when={forms().blocker}
              fallback={
                <Notice
                  tone="warn"
                  title={t().formTitle({ file: file.name })}
                  actions={[{ label: t().leaveOut, onClick: () => leaveOut(file) }]}
                  primary={{ label: t().putFirst, onClick: () => putFirst(file) }}
                >
                  {forms().only
                    ? `${t().formText} ${t().formOnlyOne({
                        files: forms()
                          .waiting.map((each) => each.name)
                          .join(", "),
                      })}`
                    : t().formText}
                </Notice>
              }
            >
              {(blocker) => (
                <Notice tone="bad" title={t().notAdded} actions={[{ label: t().close, onClick: () => leaveOut(file) }]}>
                  {t().twoForms({ file: file.name, first: blocker().name })}
                </Notice>
              )}
            </Show>
          )}
        </For>
        <For each={refused()}>
          {(file) => (
            <Notice
              tone="bad"
              title={t().notAdded}
              actions={[{ label: t().close, onClick: () => setRefused((all) => all.filter((each) => each.id !== file.id)) }]}
            >
              {file.text()}
            </Notice>
          )}
        </For>
        <Show
          when={pages().length > 0}
          fallback={
            <Empty
              fill={!forms().waiting.length && !refused().length}
              illustration={<Illustration name="upload" />}
              text={`${t().dropHint} ${t().staysLocal}.`}
            />
          }
        >
          <Show when={files().length > 1}>
            <Section title={t().filesTitle} count={files().length}>
              <For each={files()}>
                {(file, index) => (
                  <Row
                    mark={{ icon: "file-type-pdf" }}
                    lines={[`${index() + 1} · ${file.name}`, t().pageCount({ count: file.pages.length })]}
                  />
                )}
              </For>
            </Section>
          </Show>
          {/* it stays while pages are chosen, so nothing moves under the pointer */}
          <Section title={t().gridLabel}>
            <Text type="meta" muted>
              {t().moveHint}
            </Text>
          </Section>
          <PageGrid
            pages={pages()}
            facts={facts}
            selection={selection}
            picture={(key) => (noPictures() ? { failed: true } : pictures().get(key))}
            onWanted={want}
            onMove={move}
            onRotate={rotate}
            label={t().gridLabel}
            noPicture={t().noPicture}
            dragLabel={(count) => t().dragging({ count })}
          />
        </Show>
        <SelectionBar
          count={chosen()}
          onClear={selection.clear}
          actions={[
            { label: t().rotateRight, icon: "rotate-clockwise", onClick: () => rotate(selection.selected(), 90) },
            { label: t().rotateLeft, icon: "rotate", onClick: () => rotate(selection.selected(), -90) },
            { label: t().earlier, icon: "arrow-left", onClick: () => stepChosen("earlier") },
            { label: t().later, icon: "arrow-right", onClick: () => stepChosen("later") },
          ]}
          more={[
            { label: t().toStart, icon: "arrow-bar-to-left", onClick: () => stepChosen("start") },
            { label: t().toEnd, icon: "arrow-bar-to-right", onClick: () => stepChosen("end") },
          ]}
        />
      </Pane>
      <Dialog
        title={t().saveTitle}
        open={saving() !== undefined}
        onOpenChange={(open) => !open && closeSave()}
        foot={
          <>
            <Button onClick={closeSave}>{t().cancel}</Button>
            <Button variant="primary" icon="download" disabled={saving()?.phase !== "ready" || !validName(name())} onClick={download}>
              {t().download}
            </Button>
          </>
        }
      >
        <Show when={makingOf()}>
          {(current) => (
            <Progress value={current().done} of={Math.max(1, current().total)} label={`${t().making} · ${t().makingProgress(current())}`} />
          )}
        </Show>
        <Show when={failedOf()}>
          {(current) => (
            <Notice tone="bad" title={t().saveFailed}>
              {current().text}
            </Notice>
          )}
        </Show>
        <Show when={saving()?.phase === "ready"}>
          <Show when={noticesOf(true).length > 0}>
            <Notice tone="warn" title={t().decideTitle}>
              <For each={noticesOf(true)}>{(text) => <p>{text}</p>}</For>
            </Notice>
          </Show>
          <Show
            when={noticesOf(false).length > 0}
            fallback={<Show when={noticesOf(true).length === 0}>{<Text>{t().nothingLost}</Text>}</Show>}
          >
            <Prose>
              <h3>{t().lostTitle}</h3>
              <ul>
                <For each={noticesOf(false)}>{(text) => <li>{text}</li>}</For>
              </ul>
            </Prose>
          </Show>
          <Field label={t().nameLabel} hint={t().originalsStay} error={validName(name()) ? undefined : t().nameInvalid}>
            {/* several lines, so a long name is seen whole; a name has no line breaks */}
            <Input
              multiline
              rows={1}
              value={name()}
              onInput={(value) => setName(value.replace(/[\r\n]+/g, ""))}
              onKeyDown={(event) => {
                if (isComposingKey(event)) return;
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          </Field>
        </Show>
      </Dialog>
    </ToolScreen>
  );
}
