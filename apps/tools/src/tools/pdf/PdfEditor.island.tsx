import { files as fileTools, isComposingKey } from "@k2b/stdlib/browser";
import type { PdfErrorCode, PdfNotice, PdfPageInfo } from "@k2b/stdlib/pdf";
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
import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { askBeforeLeaving } from "../../frame/leave-page";
import ToolScreen from "../../frame/ToolScreen";
import type { Site } from "../../site";
import {
  type History,
  type Layout,
  movePages,
  type PageRef,
  pagesOf,
  rotatePages,
  type Step,
  startWith,
  step,
  stepPages,
  suggestedName,
  undo,
  validName,
} from "./document";
import { errorTexts, noticeText, pdfMessages, standsOut } from "./messages";
import PageGrid from "./PageGrid";
import type { Picture, Previews, Wanted } from "./previews";

const MAX_BYTES = 100 * 1024 * 1024;

type Opened = { id: string; name: string; bytes: Uint8Array<ArrayBuffer>; pages: readonly PdfPageInfo[] };
type Saving =
  | { phase: "making"; done: number; total: number }
  | { phase: "ready"; bytes: Uint8Array<ArrayBuffer>; notices: readonly PdfNotice[]; file: string; of: Layout }
  | { phase: "failed"; text: string };

const isPdf = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

export default function PdfEditor(props: { site: Site }) {
  const locale = useLocale();
  const t = () => pdfMessages.resolve([locale()]).t;
  const language = () => (locale().startsWith("de") ? "de" : "en");
  const toast = useToast();

  const [opened, setOpened] = createSignal<Opened>();
  const [history, setHistory] = createSignal<History>(startWith([]));
  const pages = () => history().now;
  /** Why the last choice did not open. What was open before is still there. */
  const [refused, setRefused] = createSignal<string>();
  const [reading, setReading] = createSignal(false);
  const [pictures, setPictures] = createSignal<ReadonlyMap<string, Picture>>(new Map());
  const [saving, setSaving] = createSignal<Saving>();
  const [name, setName] = createSignal("");

  const selection = createCollectionSelection({ ids: () => pages().map((page) => page.key), checklist: true });
  const chosen = () => selection.selected().size;

  // ---- the pictures of the open file ----

  const [noPictures, setNoPictures] = createSignal(false);
  let previews: Previews | undefined;
  /** The workers of the file before: the next pair starts when they have ended. */
  let closing: Promise<void> | undefined;
  let wanted: readonly Wanted[] = [];
  const dropPictures = () => {
    if (previews) closing = previews.dispose();
    previews = undefined;
  };
  const drawPictures = async (file: Opened) => {
    setNoPictures(false);
    try {
      const { createPreviews } = await import("./previews");
      await closing;
      if (opened() !== file) return;
      previews = createPreviews({
        bytes: file.bytes,
        width: () => Math.round(200 * Math.min(devicePixelRatio, 2)),
        onChange: setPictures,
      });
      previews.show(wanted);
    } catch {
      if (opened() === file) setNoPictures(true);
    }
  };
  const want = (next: readonly Wanted[]) => {
    wanted = next;
    previews?.show(next);
  };

  const missesPictures = () => noPictures() || [...pictures().values()].some((picture) => "failed" in picture);
  const drawAgain = () => {
    // the button goes with the click, so the focus moves on to the pages
    document.querySelector<HTMLElement>('.pdf-grid [tabindex="0"]')?.focus({ preventScroll: true });
    const file = opened();
    if (previews) previews.again();
    else if (file) void drawPictures(file);
  };

  const [asking, setAsking] = createSignal(false);
  const ask = async (question: Parameters<typeof Dialog.confirm>[0]) => {
    setAsking(true);
    try {
      return await Dialog.confirm(question);
    } finally {
      setAsking(false);
    }
  };

  // ---- opening a file ----

  let nextId = 0;
  let attempt = new AbortController();
  const cancelReading = () => {
    attempt.abort();
    setReading(false);
  };
  /** Shows this file, or none, in place of the open one. */
  const show = (file?: Opened) => {
    closeSave();
    selection.clear();
    dropPictures();
    saved = undefined;
    batch(() => {
      setOpened(file);
      setHistory(startWith(file ? pagesOf(file.id, file.pages) : []));
    });
    if (file) void drawPictures(file);
  };
  /** The open file stays until the new one has been read and the person has let go of unsaved changes. */
  const open = async (file: File) => {
    cancelReading();
    attempt = new AbortController();
    const { signal } = attempt;
    setRefused();
    if (file.size > MAX_BYTES) return setRefused(t().tooBig({ file: file.name }));
    const refuse = (code: PdfErrorCode) => setRefused(errorTexts[language()][code](file.name));
    setReading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { runPdf } = await import("./work");
      const done = await runPdf({ type: "inspect", bytes }, signal);
      if (signal.aborted || done.type !== "inspected") return;
      setReading(false);
      const { result } = done;
      if (!result.ok) return refuse(result.error.code);
      const info = result.data;
      if (info.protection !== "none") return refuse(info.protection === "password" ? "PASSWORD_REQUIRED" : "RESTRICTED");
      if (info.dynamicForm) return refuse("UNSUPPORTED");
      if (unsaved() && !(await ask({ title: t().replaceTitle, description: t().changesLost, confirm: t().replace, danger: true }))) return;
      if (signal.aborted) return;
      show({ id: `f${++nextId}`, name: file.name, bytes, pages: info.pages });
    } catch {
      if (signal.aborted) return;
      setReading(false);
      setRefused(t().workerFailed({ file: file.name }));
    }
  };
  const drop = (files: File[]) => {
    const file = files[0];
    if (!file) return;
    if (files.length > 1) return setRefused(t().oneAtATime);
    if (!isPdf(file)) return setRefused(t().notPdf({ file: file.name }));
    void open(file);
  };
  const choose = async () => {
    let file: File;
    try {
      file = await fileTools.showFileDialog({ accept: "application/pdf,.pdf" });
    } catch {
      return; // the person closed the dialog
    }
    await open(file);
  };

  // ---- changing pages ----

  const change = (next: (current: Layout) => Layout) => setHistory((history) => step(history, next(history.now)));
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
  const back = () => setHistory(undo);
  // The key belongs to the pages. A registered shortcut takes it from text fields too, so there is none while the save
  // dialog is open: there it takes back typing, and the PDF is made from the pages as they stand. Behind a question the
  // pages do not change either.
  const dialogOpen = createMemo(() => saving() !== undefined || asking());
  createEffect(() => {
    if (dialogOpen()) return;
    const shortcut = hotkeys.create({ "mod+z": { label: t().undo, run: () => void back() } });
    onCleanup(shortcut.dispose);
  });

  const startOver = async () => {
    const confirmed = await ask({
      title: t().startOverTitle,
      description: t().startOverText,
      confirm: t().startOver,
      danger: true,
      cancel: t().cancel,
    });
    if (!confirmed) return;
    show();
    setRefused();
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
    const file = opened();
    if (!file) return;
    const abort = new AbortController();
    making = abort;
    const of = pages();
    setName(suggestedName(file.name, t().suffixEdited));
    setSaving({ phase: "making", done: 0, total: 1 });
    try {
      const { runPdf } = await import("./work");
      const plan = of.map(({ page, turn }) => ({ page, turn }));
      const done = await runPdf({ type: "compose", bytes: file.bytes, plan }, abort.signal, (step, total) =>
        setSaving({ phase: "making", done: step, total }),
      );
      if (abort.signal.aborted || done.type !== "composed") return;
      const { result } = done;
      if (result.ok) setSaving({ phase: "ready", ...result.data, file: file.name, of });
      else setSaving({ phase: "failed", text: errorTexts[language()][result.error.code](file.name) });
    } catch {
      if (!abort.signal.aborted) setSaving({ phase: "failed", text: t().workerFailed({ file: file.name }) });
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
  const unsaved = () => !leaving && history().before.length > 0 && history().now !== saved;
  askBeforeLeaving(unsaved, async () => {
    leaving = await ask({ title: t().leaveTitle, description: t().changesLost, confirm: t().leave });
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
    show();
  });

  // ---- drawing ----

  const facts = (file: Opened, page: PageRef, index: number) => {
    const { width, height, rotation } = file.pages[page.page - 1]!;
    return {
      width,
      height,
      rotation,
      label: String(index + 1),
      name: t().pageName({ number: index + 1, file: file.name, page: page.page }),
    };
  };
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
      .map((notice) => noticeText(language(), notice, current.file));
  };

  return (
    <ToolScreen
      site={props.site}
      primary={
        opened()
          ? { label: t().save, icon: "download", disabled: reading(), onClick: () => void save() }
          : { label: t().open, icon: "file-plus", busy: reading(), onClick: () => void choose() }
      }
      end={
        <Show
          when={opened()}
          fallback={
            <Button variant="primary" floats icon="file-plus" busy={reading()} onClick={() => void choose()}>
              {t().open}
            </Button>
          }
        >
          {/* what would answer a question of its own waits until the new file is there or cancelled */}
          <Button variant="ghost" danger icon="trash" disabled={reading()} onClick={() => void startOver()}>
            {t().startOver}
          </Button>
          <Button variant="ghost" icon="arrow-back-up" disabled={history().before.length === 0} onClick={back}>
            {t().undo}
          </Button>
          <Button icon="file-plus" busy={reading()} onClick={() => void choose()}>
            {t().open}
          </Button>
          <Button variant="primary" floats icon="download" disabled={reading()} onClick={() => void save()}>
            {t().save}
          </Button>
        </Show>
      }
    >
      <FileDropTarget label={t().dropHint} onFiles={drop} />
      <Pane
        label={t().gridLabel}
        scrollKey="tools-pdf"
        status={
          opened() && (
            <StatusRow
              lead={t().pageCount({ count: pages().length })}
              facts={[{ after: t().staysLocal }]}
              select={{
                label: t().selectAll,
                checked: chosen() === 0 ? false : chosen() === pages().length ? true : "mixed",
                onChange: (checked) => (checked ? selection.all() : selection.clear()),
              }}
              filters={
                missesPictures() && (
                  <Button icon="refresh" onClick={drawAgain}>
                    {t().drawAgain}
                  </Button>
                )
              }
            />
          )
        }
      >
        <Show when={reading()}>
          <Bar start={<Progress value={0} of={1} label={t().reading} />} end={<Button onClick={cancelReading}>{t().cancel}</Button>} />
        </Show>
        <Show when={refused()}>
          {(text) => (
            <Notice tone="bad" title={t().notOpened} actions={[{ label: t().close, onClick: () => setRefused() }]}>
              {text()}
            </Notice>
          )}
        </Show>
        <Show
          when={opened()}
          keyed
          fallback={<Empty fill={!refused()} illustration={<Illustration name="upload" />} text={`${t().dropHint} ${t().staysLocal}.`} />}
        >
          {(file) => (
            <>
              <Section title={t().fileTitle}>
                <Row mark={{ icon: "file-type-pdf" }} lines={[file.name]} />
              </Section>
              {/* it stays while pages are chosen, so nothing moves under the pointer */}
              <Section title={t().gridLabel}>
                <Text type="meta" muted>
                  {t().moveHint}
                </Text>
              </Section>
              <PageGrid
                pages={pages()}
                facts={(page, index) => facts(file, page, index)}
                selection={selection}
                picture={(key) => (noPictures() ? { failed: true } : pictures().get(key))}
                onWanted={want}
                onMove={move}
                onRotate={rotate}
                label={t().gridLabel}
                noPicture={t().noPicture}
                dragLabel={(count) => t().dragging({ count })}
              />
            </>
          )}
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
          <Field label={t().nameLabel} hint={t().originalStays} error={validName(name()) ? undefined : t().nameInvalid}>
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
