import { createEffect, createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import { useFilePick } from "./behavior/files";
import { useField } from "./controls";
import { useFileDropMessages } from "./file-drop-messages";
import { Icon } from "./icon";
import { safeProps } from "./safe-props";

// File drops live here, not with the controls: a page without them loads none of their code.

/** Whether a drag carries files from outside the page, rather than text or an element dragged within it. */
const carriesFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");

/**
 * The ways a drag of files ends besides a drop on the place: it leaves the window, the drag ends elsewhere (`dragend`),
 * Escape, the page goes out of sight, a drop anywhere. `end` runs for each; the returned function lets go.
 */
const watchDragEnd = (end: () => void) => {
  const away = (event: DragEvent) => {
    // leaving the window: no element to go to, and the pointer at or beyond its edge (Safari names no relatedTarget)
    if (event.relatedTarget !== null) return;
    const { clientX: x, clientY: y } = event;
    if (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight) end();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") end();
  };
  const hidden = () => {
    if (document.visibilityState === "hidden") end();
  };
  window.addEventListener("dragleave", away, true);
  window.addEventListener("dragend", end, true);
  window.addEventListener("drop", end, true);
  window.addEventListener("keydown", escape, true);
  window.addEventListener("blur", end);
  document.addEventListener("visibilitychange", hidden);
  return () => {
    window.removeEventListener("dragleave", away, true);
    window.removeEventListener("dragend", end, true);
    window.removeEventListener("drop", end, true);
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("blur", end);
    document.removeEventListener("visibilitychange", hidden);
  };
};

/** The path from the drop, as the device's folder dialog gives it (`webkitRelativePath` is read-only on a File). */
const placed = (file: File, path: string) => {
  Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
  return file;
};

/**
 * How long one read of a dropped entry may take (a folder's next names, a file's handle). A browser answers either at
 * once for a local entry; a slow network share still answers within this, and the drop shows nothing until it is read,
 * so a person waiting longer takes it as stuck. An entry that has not answered by then counts as unreadable, and its
 * late answer is ignored.
 */
const ENTRY_READ_MS = 10_000;

/** One callback read of an entry: its answer, or null when it failed or did not answer within ENTRY_READ_MS. */
const readEntry = <T,>(start: (ok: (value: T) => void, failed: () => void) => void) =>
  new Promise<T | null>((resolve) => {
    // the first of answer, failure and deadline settles it; whatever comes after is ignored
    const deadline = setTimeout(() => resolve(null), ENTRY_READ_MS);
    const settle = (value: T | null) => {
      clearTimeout(deadline);
      resolve(value);
    };
    try {
      start(settle, () => settle(null));
    } catch {
      settle(null);
    }
  });

/**
 * Reads what a drop holds, down every folder, at most `max` entries (files and folders): the files with their paths
 * from the drop, every folder, and the entries that could not be read (also one that did not answer in time). "too
 * many" when the drop holds more than `max`; "gone" when the target left the page meanwhile (`alive`), so nothing is
 * handed over late. WebKit refuses to read a dropped file whose name starts with a dot; that one is unreadable too.
 */
const readDrop = async (entries: readonly FileSystemEntry[], max: number, alive: () => boolean) => {
  const files: File[] = [];
  const folders: string[] = [];
  const unreadable: string[] = [];
  let seen = 0;
  const visit = async (entry: FileSystemEntry, path: string): Promise<"ok" | "too many" | "gone"> => {
    if (!alive()) return "gone";
    if (++seen > max) return "too many";
    if (entry.isDirectory) {
      folders.push(path);
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await readEntry<FileSystemEntry[]>((ok, failed) => reader.readEntries(ok, failed));
        if (!alive()) return "gone";
        if (batch === null) {
          unreadable.push(path);
          return "ok";
        }
        if (!batch.length) return "ok";
        for (const child of batch) {
          const done = await visit(child, `${path}/${child.name}`);
          if (done !== "ok") return done;
        }
      }
    }
    const file = await readEntry<File>((ok, failed) => (entry as FileSystemFileEntry).file(ok, failed));
    if (!alive()) return "gone";
    if (file) files.push(path.includes("/") ? placed(file, path) : file);
    else unreadable.push(path);
    return "ok";
  };
  for (const entry of entries) {
    const done = await visit(entry, entry.name);
    if (done !== "ok") return done;
  }
  return { files, folders, unreadable };
};

/** Whether `file` is of a kind `accept` names, as an input's `accept`: ".pdf", "image/*", "application/pdf". */
const accepts = (file: File, accept: string | undefined) => {
  if (!accept?.trim()) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.split(",").some((rule) => {
    const wanted = rule.trim().toLowerCase();
    if (!wanted) return false;
    if (wanted.startsWith(".")) return name.endsWith(wanted);
    if (wanted.endsWith("/*")) return type.startsWith(wanted.slice(0, -1));
    return type === wanted;
  });
};

export type FileDropProps = {
  /** Called with the files a person dropped or picked that pass `accept` and `maxSize`. */
  onFiles: (files: File[]) => void;
  /** Called with the files `accept` or `maxSize` ruled out, to say why. */
  onReject?: (files: File[]) => void;
  /** The kinds of file it takes, as an input's `accept` ("image/*,.pdf"); every kind without it. */
  accept?: string;
  /** The largest file it takes, in bytes. */
  maxSize?: number;
  /** One file at a time; several by default. */
  single?: boolean;
  /** A quiet note after the way to pick, such as "bis 50 MB je Datei". */
  hint?: string;
  /**
   * The app's own way to choose files in place of the device's file dialog, such as Cloud's `chooseFiles` (this device
   * or another app). Its files pass `accept` and `maxSize` as picked ones do, and only the first with `single`; `[]`
   * (the person cancelled) changes nothing. While it runs, a second press asks nothing. A rejection says "The files
   * could not be loaded." in place of the hint until the next choice; an app that can say more says it itself.
   */
  choose?: () => Promise<readonly File[]>;
  disabled?: boolean;
};

/**
 * A place to drop files or pick them, such as in a dialog that attaches files (approved Notebooks proposal of 03.12.):
 * a thin dashed edge on the column's text edges, "Drag files here" and a quiet "or Choose files · hint". While files
 * are dragged over it, its edge is whole in the app's colour over its tint and it says "Release to attach"; a drag that
 * leaves the window, ends elsewhere, Escape or a hidden page ends that. On a touch screen, where nothing is dragged, its
 * one button is a quiet action above the hint. Pasted files arrive too while the focus is in it.
 * Inside a Field its label focuses the picker, and its hint and error describe it.
 */
export const FileDrop = (incoming: FileDropProps) => {
  const props = safeProps(incoming);
  const field = useField();
  const disabled = () => props.disabled || field?.disabled;
  const words = createUniqueId();
  const note = createUniqueId();
  let trigger: HTMLElement | undefined;
  field?.named(() => trigger?.focus());
  const t = useFileDropMessages();
  const pick = useFilePick(() => ({
    onValueChange: (files) => {
      if (!disabled() && files.length) props.onFiles(files);
    },
    onReject: (files) => {
      if (!disabled()) props.onReject?.(files);
    },
    accept: props.accept,
    maxSize: props.maxSize,
    multiple: !props.single,
    disabled: disabled(),
  }));
  // the app's own chooser could not load the files: said in place of the hint until the next choice, in the words of
  // this catalog (a cause's message is no text for the person)
  const [failure, setFailure] = createSignal<string>();
  // one choice at a time: a second press while the chooser runs asks nothing
  let choosing = false;
  let choice = 0;
  onCleanup(() => choice++);
  const chooseWith = (choose: () => Promise<readonly File[]>) => {
    if (choosing || disabled()) return;
    choosing = true;
    const request = ++choice;
    setFailure();
    // a chooser that throws at once fails as one that rejects
    Promise.resolve()
      .then(() => (!disabled() && request === choice ? choose() : []))
      .then(
        (files) => {
          if (disabled() || request !== choice) return;
          const fit = (file: File) => accepts(file, props.accept) && (props.maxSize === undefined || file.size <= props.maxSize);
          const taken = files.filter(fit).slice(0, props.single ? 1 : undefined);
          const rejected = files.filter((file) => !fit(file));
          if (taken.length) props.onFiles(taken);
          if (rejected.length) props.onReject?.(rejected);
        },
        () => {
          if (!disabled() && request === choice) setFailure(t().failed);
        },
      )
      .finally(() => {
        choosing = false;
      });
  };
  // over: the elements the drag entered and has not left, so crossing a child never flickers
  const [over, setOver] = createSignal(false);
  const entered = new Set<EventTarget>();
  const reset = () => {
    entered.clear();
    setOver(false);
  };
  createEffect(() => {
    if (!disabled()) return;
    choice++;
    reset();
  });
  const described = () => [field?.described, (failure() ?? props.hint) ? note : undefined].filter(Boolean).join(" ") || undefined;
  onMount(() => onCleanup(watchDragEnd(reset)));
  return (
    <pick.Root
      class="k2-file-drop"
      data-k2-part="FileDrop"
      data-disabled={disabled() ? "" : undefined}
      data-invalid={field?.invalid ? "" : undefined}
      role={field?.label ? "group" : undefined}
      aria-labelledby={field?.label}
      aria-describedby={field?.described}
    >
      <pick.Dropzone
        class="k2-file-drop-zone"
        data-over={over() ? "" : undefined}
        onDragEnter={(event: DragEvent) => {
          if (disabled() || !carriesFiles(event) || !event.target) return;
          entered.add(event.target);
          setOver(true);
        }}
        onDragLeave={(event: DragEvent) => {
          if (event.target) entered.delete(event.target);
          if (!entered.size) setOver(false);
        }}
      >
        <Icon name={over() ? "download" : "cloud-upload"} />
        <span class="k2-file-drop-words">{over() ? t().release : t().drag}</span>
        <span class="k2-file-drop-note">
          <span class="k2-file-drop-or">{t().or}</span>
          {/* One quiet action; a touch screen gives it a full-height target (v2.css). */}
          <pick.Trigger
            ref={(element: HTMLElement) => {
              trigger = element;
            }}
            class="k2-btn"
            data-k2-part="Button"
            aria-labelledby={field?.label ? `${field.label} ${words}` : undefined}
            aria-describedby={described()}
            aria-invalid={field?.invalid ? "true" : undefined}
            onClick={(event: MouseEvent) => {
              // the app's chooser in place of the device's dialog: the handler runs before core's, which it skips
              if (!props.choose || disabled()) return;
              event.preventDefault();
              chooseWith(props.choose);
            }}
          >
            <Icon name="paperclip" />
            <span class="k2-btn-label" id={words}>
              {t().choose}
            </span>
          </pick.Trigger>
          <Show when={failure() ?? props.hint}>
            {(hint) => (
              <>
                <span class="k2-file-drop-dot" aria-hidden="true">
                  ·
                </span>
                <span class="k2-file-drop-hint" id={note} role={failure() ? "alert" : undefined} data-failed={failure() ? "" : undefined}>
                  {hint()}
                </span>
              </>
            )}
          </Show>
        </span>
      </pick.Dropzone>
      <pick.Input />
    </pick.Root>
  );
};

/** What a drop of folders brought besides its files (`FileDropTarget folders`). */
export type DroppedFolders = {
  /** Every folder the drop held, by its path from the drop ("Fotos", "Fotos/Vorher"), the empty ones too. */
  folders: string[];
  /** Entries the browser could not read, by their path, such as a system folder on a volume's root. */
  unreadable: string[];
};

export type FileDropTargetProps = {
  /** What a drop does, such as "Zum Einfügen an der Cursorstelle loslassen": it shows while files are dragged in. */
  label: string;
  /**
   * Called with the dropped files that pass `accept`. With `folders`, a dropped folder's files come as a folder picked
   * with the device's dialog gives them: each with its path from the drop in `webkitRelativePath` ("Fotos/Vorher/1.jpg"),
   * and `dropped` says which folders the drop held and what could not be read.
   */
  onFiles: (files: File[], dropped?: DroppedFolders) => void;
  /**
   * Take whole folders: their files, read down every level, and their folders. `maxEntries` bounds the reading (files
   * and folders together), from the app's own budget, such as what one upload may hold; a drop with more takes nothing
   * and calls `onTooMany`. Without `folders` a dropped folder brings nothing, as before.
   */
  folders?: { maxEntries: number; onTooMany?: () => void };
  /** Called with the dropped files `accept` ruled out, also when it took some of the others. */
  onReject?: (files: File[]) => void;
  accept?: string;
  disabled?: boolean;
};

type Target = { zone: HTMLElement; active: () => boolean; take: (files: File[], dropped?: DroppedFolders) => void };
/** The page's targets that are in place, so a drop goes to one of them: the innermost that may take it. */
const targets = new Set<Target>();
/** Which target a drop went to, decided once per drop (every target listens to it): none when a FileDrop takes it. */
const decided = new WeakMap<Event, Target | null>();

/** The place a target covers: its nearest positioned part, where its zone stands; the page without one. */
const placeOf = (zone: HTMLElement): HTMLElement => {
  for (let part = zone.parentElement; part; part = part.parentElement) if (getComputedStyle(part).position !== "static") return part;
  return document.body;
};

const decide = (event: DragEvent): Target | null => {
  const known = decided.get(event);
  if (known !== undefined) return known;
  const into = event.target instanceof Node ? event.target : document.body;
  // a drop on a FileDrop is its own: it takes it at its place, right after the page heard it. Read along the drop's
  // whole path, since at the document a FileDrop in a shadow root shows only as its host.
  if (event.composedPath().some((part) => part instanceof Element && part.classList.contains("k2-file-drop-zone"))) {
    decided.set(event, null);
    return null;
  }
  const able = [...targets].filter((target) => target.active());
  const holding = able.filter((target) => placeOf(target.zone).contains(into));
  const innermost = (holding.length ? holding : able).reduce<Target | null>(
    (inner, target) => (!inner || placeOf(inner.zone).contains(placeOf(target.zone)) ? target : inner),
    null,
  );
  decided.set(event, innermost);
  return innermost;
};

/**
 * The whole page as a place to drop files, such as a note that takes files at the caret: while files are dragged over
 * the window, its place (the nearest positioned part, a `Pane`) shows a dashed edge in the app's colour over a light
 * tint with `label` in a pill in its middle; a drop anywhere hands the files over. A target that is disabled, inert,
 * in a hidden place or behind a modal dialog (also a native one) takes nothing and shows nothing; of two that may take a drop, the
 * innermost place takes it, before anything inside it hears the drop (an editor that would read the files as text). A
 * drop on a `FileDrop` goes to no target. A drag that leaves the window, ends elsewhere, Escape or a hidden page ends
 * the edge.
 */
export const FileDropTarget = (incoming: FileDropTargetProps) => {
  const props = safeProps(incoming);
  const [dragging, setDragging] = createSignal(false);
  let zone: HTMLSpanElement | undefined;
  // it may take files: in place and on, not inert, its place in sight (a hidden panel's target is not), and not behind a
  // native modal dialog (whose background is inert without an attribute): then only targets inside that dialog take
  const active = () => {
    if (!zone?.isConnected || props.disabled || zone.closest("[inert]")) return false;
    const place = placeOf(zone);
    if (place !== document.body && typeof place.checkVisibility === "function" && !place.checkVisibility()) return false;
    const modal = document.querySelector("dialog:modal");
    return !modal || modal.contains(zone);
  };
  onMount(() => {
    const own = zone!;
    // false once the target leaves the page: a folder drop still being read then hands nothing over
    let alive = true;
    const entry: Target = {
      zone: own,
      active,
      take: (files: File[], dropped?: DroppedFolders) => {
        const taken = files.filter((file) => accepts(file, props.accept));
        const rejected = files.filter((file) => !taken.includes(file));
        if (taken.length || dropped?.folders.length || dropped?.unreadable.length) props.onFiles(taken, dropped);
        if (rejected.length) props.onReject?.(rejected);
      },
    };
    targets.add(entry);
    const enter = (event: DragEvent) => {
      if (carriesFiles(event)) setDragging(active());
    };
    // the drop goes to the innermost place that may take it, a drop on a FileDrop to none. Heard on its way down, before
    // anything inside the place: an editor there that reads dropped files as text never sees them.
    const drop = (event: DragEvent) => {
      setDragging(false);
      if (!carriesFiles(event)) return;
      const to = decide(event);
      if (!to) return;
      event.preventDefault();
      event.stopPropagation();
      if (to !== entry) return;
      const folders = props.folders;
      // the entries are only there while the drop is handled: taken now, read after
      const entries = folders
        ? [...(event.dataTransfer?.items ?? [])].flatMap((item) => {
            const found = item.kind === "file" ? item.webkitGetAsEntry?.() : null;
            return found ? [found] : [];
          })
        : [];
      if (!folders || !entries.some((found) => found.isDirectory)) return entry.take([...(event.dataTransfer?.files ?? [])]);
      void readDrop(entries, folders.maxEntries, () => alive).then((read) => {
        // a target that left the page while the drop was read hands nothing over
        if (read === "gone" || !alive) return;
        if (read === "too many") return folders.onTooMany?.();
        entry.take(read.files, { folders: read.folders, unreadable: read.unreadable });
      });
    };
    // a file dragged over the page or dropped where no target takes it: never let the browser open it and leave
    const guard = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragover", guard);
    document.addEventListener("drop", drop, true);
    document.addEventListener("drop", guard);
    const ends = watchDragEnd(() => setDragging(false));
    onCleanup(() => {
      alive = false;
      targets.delete(entry);
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragover", guard);
      document.removeEventListener("drop", drop, true);
      document.removeEventListener("drop", guard);
      ends();
    });
  });
  return (
    <span ref={zone} class="k2-file-target" data-k2-part="FileDropTarget" data-dragging={dragging() ? "" : undefined}>
      <span class="k2-file-target-pill">
        <Icon name="download" />
        {props.label}
      </span>
    </span>
  );
};
