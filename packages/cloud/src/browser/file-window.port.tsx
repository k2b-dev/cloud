/* MOCKUP PORT: the "Add files" window, ported from the approved mockup; styles/file-window.port.css. @k2b/ui gives the
   search line, the buttons, the states, the large view and the drop. The sidebar that keeps its rows, the tiles with an
   application's pictures and the row of chosen files are drawn here, because no shared part has this shape. The state
   and every rule are in `file-window-state.ts`. */
import { dates, fileIcons } from "@k2b/stdlib";
import { lightboxRenderers } from "@k2b/ui";
import {
  Button,
  Empty,
  Failed,
  FileDropTarget,
  Hit,
  Icon,
  Illustration,
  Lightbox,
  type LightboxItem,
  SearchHead,
  usePhone,
} from "@k2b/ui/v2";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import type { ChooseFilesOptions, FileProviderList } from "./choose-files-options";
import { type FileProviderCaller, providerIcon } from "./file-providers";
import type { FileWindowMemoryStore } from "./file-window-memory";
import { fileWindowMessages } from "./file-window-messages";
import { createPlacement, type Item, type Pick, type Place, placeKey, type WindowEntry } from "./file-window-model";
import { devicePreviewItem, previewItem } from "./file-window-preview";
import { createFileWindow, type FileWindowState, type Row } from "./file-window-state";

/** Below this width of the window itself its places are a tab, as on a phone; a settings page can be that narrow too. */
const NARROW_PX = 720;
/** Up to so many entries are drawn at once; of more, only the ones around the visible part. */
const DRAWN = 240;
const SKELETON_ROWS = 3;

const iconName = (icon: string) => icon.split(" ")[1]?.replace(/^ti-/, "") ?? "file";
const COLORS: [RegExp, string][] = [
  [/red/, "red"],
  [/emerald|green|teal/, "emerald"],
  [/blue|sky|indigo/, "blue"],
  [/orange|yellow|amber/, "amber"],
  [/purple|violet/, "violet"],
  [/pink|rose/, "rose"],
  [/cyan/, "cyan"],
];
/** The symbol of a file and the data colour of its kind; an application may name a symbol of its own. */
const signOf = (entry: WindowEntry) => {
  const sign = fileIcons.getFileIcon({
    name: entry.name,
    type: entry.kind === "folder" ? "directory" : "file",
    mimeType: entry.kind === "file" ? entry.mediaType : undefined,
  });
  const color = COLORS.find(([pattern]) => pattern.test(sign.split(" ")[1] ?? ""))?.[1] ?? "zinc";
  return { icon: iconName(providerIcon(entry.icon, `ti ${sign.split(" ")[0]}`)), color: `var(--k2-data-${color})` };
};
const isPhoto = (entry: WindowEntry) => entry.kind === "file" && /^(?:image|video)\//.test(entry.mediaType ?? "");

/** The end of a long name, from a word on where one begins: the kind and the number of a file stand there. */
const nameEnd = (name: string) => {
  const end = name.slice(-13);
  const word = end.indexOf(" ");
  return word >= 0 && word < 6 ? end.slice(word + 1) : end;
};

/** Tells an element once that it comes into view, or close to it; one observer serves the whole list. */
const createSight = (root: () => Element) => {
  const seen = new Map<Element, () => void>();
  let observer: IntersectionObserver | undefined;
  onCleanup(() => observer?.disconnect());
  const forget = (element: Element) => {
    seen.delete(element);
    observer?.unobserve(element);
  };
  return (element: Element, come: () => void) => {
    seen.set(element, come);
    // The list itself is there only once the window stands.
    queueMicrotask(() => {
      if (!seen.has(element)) return;
      observer ??= new IntersectionObserver(
        (entries) => {
          for (const { target, isIntersecting } of entries) {
            if (!isIntersecting) continue;
            seen.get(target)?.();
            forget(target);
          }
        },
        { root: root(), rootMargin: "160px" },
      );
      observer.observe(element);
    });
    return () => forget(element);
  };
};

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export type FileWindowProps = {
  options: ChooseFilesOptions;
  providers: () => FileProviderList;
  retryProviders: () => void;
  caller: () => FileProviderCaller;
  memory: FileWindowMemoryStore;
  order: readonly string[];
  /** The window is there and may take the focus. */
  ready?: (target: HTMLElement | null) => void;
  close: (files: File[]) => void;
};

export function FileWindow(props: FileWindowProps): JSX.Element {
  const locale = () => props.caller().locale;
  const t = () => fileWindowMessages.resolve([locale()]).t;
  const id = createUniqueId();
  const phone = usePhone();
  const multiple = props.options.multiple ?? false;
  let root!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  let side: HTMLDivElement | undefined;
  let field: HTMLInputElement | undefined;
  let devicePicker!: HTMLInputElement;
  let photoPicker!: HTMLInputElement;
  let cameraPicker!: HTMLInputElement;

  // ── Room ──
  const [width, setWidth] = createSignal(phone() ? window.innerWidth : Math.min(1160, window.innerWidth - 48));
  const narrow = () => phone() || width() < NARROW_PX;
  const [area, setArea] = createSignal({ width: width() - (narrow() ? 0 : 232), height: 520 });
  const [sideHeight, setSideHeight] = createSignal(520);
  const [scrolled, setScrolled] = createSignal(0);
  const [placesTab, setPlacesTab] = createSignal(false);

  const state: FileWindowState = createFileWindow({
    options: props.options,
    providers: () => props.providers(),
    caller: () => props.caller(),
    memory: props.memory,
    order: props.order,
    // On a phone the places scroll anyway: they may take two screens.
    room: () => (narrow() ? { row: 48, head: 46, height: 2 * area().height } : { row: 34, head: 34, height: sideHeight() }),
    placesShown: () => !narrow() || placesTab(),
    t,
    locale,
    close: (files) => props.close(files),
  });
  const [tiles, setTiles] = createSignal(props.memory.read().view === "tiles");
  const setLayout = (next: boolean) => {
    setTiles(next);
    props.memory.change(() => ({ view: next ? "tiles" : "list" }));
  };
  // Hits stand in rows, which leave room for where each one lies; pictures are told apart by the picture.
  const asTiles = () => tiles() && !(state.searching() && !state.pictures);
  const showsPlaces = () => narrow() && placesTab() && !state.searching();
  const columns = () => {
    if (!asTiles()) return 1;
    const edge = narrow() ? 8 : 14;
    const gap = narrow() ? 4 : 8;
    const least = narrow() ? 108 : 138;
    return Math.max(narrow() ? 3 : 2, Math.floor((area().width - 2 * edge + gap) / (least + gap)));
  };
  const rowHeight = () => (asTiles() ? (narrow() ? 160 : 172) : narrow() ? 56 : 44);

  onMount(() => {
    const measure = () => {
      batch(() => {
        if (root.clientWidth) setWidth(root.clientWidth);
        if (scroller.clientHeight) setArea({ width: scroller.clientWidth, height: scroller.clientHeight });
        if (side?.clientHeight) setSideHeight(side.clientHeight - 16);
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(scroller);
    onCleanup(() => observer.disconnect());
    // On a phone the first look is at the files; its keyboard opens once the person taps the field.
    props.ready?.(phone() ? scroller : (field ?? null));
  });
  const refocus = () => {
    if (!phone()) field?.focus({ preventScroll: true });
  };

  // ── Aim: a press counts for what stood there when the person aimed ──
  const mainPlaces = createPlacement(() => performance.now());
  const sidePlaces = createPlacement(() => performance.now());
  const showsFolders = () => !narrow() && !state.searching() && state.shown()?.kind === "recent" && state.lastFolders().length > 0;
  createEffect(() => {
    const keys = state
      .sections()
      .flatMap((section) => [...(section.title ? [`title ${section.key}`] : []), ...section.rows.map((row) => row.key)]);
    mainPlaces.set(`${asTiles()} ${columns()} ${showsFolders()} ${state.state()}`, [
      ...(showsFolders() ? state.lastFolders().map((folder) => `last ${placeKey(folder.place)}`) : []),
      ...keys,
    ]);
  });
  createEffect(() => {
    sidePlaces.set(
      `${showsPlaces()}`,
      state
        .groups()
        .flatMap((group) => [
          `head ${group.appId}`,
          ...Array.from({ length: group.rows }, (_, at) =>
            group.places?.[at] ? `place ${placeKey(group.places[at])}` : `rest ${group.appId} ${at}`,
          ),
        ]),
    );
  });
  let pressed: { key: string; steady: boolean } | undefined;
  let last: string | undefined;
  /** Whether a click means the entry it hit: it stood there long enough, and a second click hit the same one. */
  const meant = (event: MouseEvent, key: string) => {
    if (event.detail === 0) return true;
    const same = event.detail < 2 || last === key;
    last = key;
    return same && pressed?.key === key && pressed.steady;
  };

  // ── Marks and keys: the focus stays in the search field, the arrows move the mark ──
  const indexOf = createMemo(() => new Map(state.rows().map((row, index) => [row.key, index])));
  const markIndex = () => {
    const key = state.mark();
    return key === undefined || showsPlaces() ? -1 : (indexOf().get(key) ?? -1);
  };
  const optionId = (index: number) => `${id}-${index}`;
  let grid: HTMLDivElement | undefined;
  const reveal = (index: number) => {
    const element = document.getElementById(optionId(index));
    if (element) element.scrollIntoView({ block: "nearest" });
    else scroller.scrollTop = (grid?.offsetTop ?? 0) + Math.floor(index / columns()) * rowHeight() - area().height / 2;
  };
  const moveMark = (step: number) => {
    const rows = state.rows();
    if (!rows.length || showsPlaces()) return;
    const at = markIndex();
    const next = at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step));
    state.moveMark(rows[next]!.key);
    reveal(next);
  };

  const tops = new Map<string, number>();
  const viewKey = () => {
    const view = state.view();
    return view?.kind === "folder" ? placeKey(view.place) : "recent";
  };
  const leave = () => tops.set(viewKey(), scroller.scrollTop);
  /** A new view starts at its top; a step up returns to where the person was. */
  const arrive = (top = 0) => {
    queueMicrotask(() => {
      scroller.scrollTop = top;
      setScrolled(scroller.scrollTop);
    });
  };
  createEffect(on([state.shown, state.searching], () => arrive(returning ? (tops.get(viewKey()) ?? 0) : 0), { defer: true }));
  let returning = false;
  const go = (way: () => unknown, up = false) => {
    if (!up) leave();
    returning = up;
    setPlacesTab(false);
    way();
  };
  const openRow = (row: Row) => {
    if (row.more !== undefined) return state.openBlock(row.more);
    const { item } = row;
    go(() => state.openPlace(item.place ?? state.stepInto(item, row.from)));
  };
  const up = () => {
    if (showsPlaces()) return;
    if (state.canGoUp()) go(() => state.up(), true);
    else if (narrow() && state.view()?.kind === "folder") setPlacesTab(true);
  };

  let anchor: string | undefined;
  const clickRow = (row: Row, index: number, event: MouseEvent) => {
    const before = last;
    if (!meant(event, row.key) || state.busy()) return;
    if (row.more !== undefined || row.item.entry.kind === "folder") return openRow(row);
    state.moveMark(row.key);
    const { item } = row;
    const why = state.reason(item);
    if (why) return state.say({ text: `${item.entry.name}: ${why}` });
    if (!multiple) return state.toggle(item, row.from);
    const from = anchor === undefined ? undefined : indexOf().get(anchor);
    if (event.shiftKey && from !== undefined) return state.selectMany(state.rows().slice(Math.min(from, index), Math.max(from, index) + 1));
    anchor = row.key;
    // The first click of a double click selected the file or took it back; either way it is part of what is added.
    if (event.detail === 2 && before === row.key && !phone()) {
      const pick = state.pickOf(item, row.from);
      return void state.add(!pick || state.chosen().has(pick.key) ? state.picks() : [...state.picks(), pick]);
    }
    state.toggle(item, row.from);
  };
  const enter = () => {
    const row = state.rows()[markIndex()];
    if (!row) return state.searching() ? undefined : void state.add(state.picks());
    // The first hit is marked by itself; one that has just come cannot be the one the person means.
    if (!state.moved() && !mainPlaces.steady(row.key)) return;
    if (row.more !== undefined || row.item.entry.kind === "folder") return openRow(row);
    if (multiple && state.chosen().has(row.key)) return void state.add(state.picks());
    const why = state.reason(row.item);
    if (why) return state.say({ text: `${row.item.entry.name}: ${why}` });
    state.toggle(row.item, row.from);
  };
  const keys = (event: KeyboardEvent) => {
    if (large() || event.isComposing || event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
    const { target, key } = event;
    const inField = target === field;
    const onButton = !inField && target.closest("button") !== null;
    const command = event.ctrlKey || event.metaKey;
    const take = (work: () => unknown) => {
      event.preventDefault();
      event.stopPropagation();
      work();
    };
    if (key === "Escape") {
      if (state.busy()) return take(state.stop);
      if (state.query()) return take(() => state.setQuery(""));
      return;
    }
    if (command && key === "Enter") return take(() => void state.add(state.picks()));
    if (key === "ArrowDown") return take(() => moveMark(columns()));
    if (key === "ArrowUp") return event.altKey ? take(up) : take(() => moveMark(-columns()));
    if (key === "ArrowLeft" && event.altKey) return take(up);
    if ((key === "ArrowLeft" || key === "ArrowRight") && !event.altKey && !state.query() && columns() > 1)
      return take(() => moveMark(key === "ArrowRight" ? 1 : -1));
    if (key === "Backspace" && !state.query() && !onButton) return take(up);
    if (command && key.toLowerCase() === "a" && multiple && !state.query()) return take(() => state.selectMany(state.rows()));
    if (onButton && (key === "Enter" || key === " ")) return;
    if (key === "Enter") return take(enter);
    if (key === " " && !state.query())
      return take(() => {
        const row = state.rows()[markIndex()];
        if (row?.item?.entry.kind === "file") openLarge(row.key);
      });
    // Typing anywhere in the window searches.
    if (!inField && key.length === 1 && !command && !event.altKey) field?.focus({ preventScroll: true });
  };

  // ── The large view ──
  type Seen = { key: string; item?: Item; from?: Place; pick?: Pick };
  const [large, setLarge] = createSignal<{ files: Seen[]; index: number }>();
  const openLarge = (key: string) => {
    const files = state
      .rows()
      .flatMap((row): Seen[] =>
        row.more === undefined && row.item.entry.kind === "file" ? [{ key: row.key, item: row.item, from: row.from }] : [],
      );
    const at = files.findIndex((file) => file.key === key);
    if (at < 0) return;
    const from = Math.max(0, at - 40);
    setLarge({ files: files.slice(from, at + 41), index: at - from });
  };
  const openChosen = (key: string) => {
    const files = state.picks().map((pick): Seen => ({ key: pick.key, item: pick.item, pick }));
    setLarge({
      files,
      index: Math.max(
        0,
        files.findIndex((file) => file.key === key),
      ),
    });
  };
  const largeItems = createMemo(
    on(
      () => large()?.files,
      (files) =>
        (files ?? []).flatMap((file): LightboxItem[] => {
          if (file.pick?.file) return [devicePreviewItem(file.pick.file, state.bytes(file.pick.size))];
          const { item } = file;
          const provider = item && state.app(item.appId)?.source();
          if (!item || !provider || item.entry.kind !== "file") return [];
          return [
            previewItem({
              entry: item.entry,
              provider,
              caller: props.caller,
              maxBytes: state.limitOf(item.appId),
              accept: props.options.accept,
              meta: state.reason(item) ?? state.bytes(item.entry.size),
              blocked: state.problem(item) !== undefined,
              known: () => state.knownRead(file.key),
              onRead: (read) => state.keepRead(file.key, read),
            }),
          ];
        }),
    ),
  );
  const closeLarge = () => {
    const seen = large()?.files[large()!.index];
    setLarge(undefined);
    refocus();
    const index = seen && indexOf().get(seen.key);
    if (seen && index !== undefined) {
      state.moveMark(seen.key);
      reveal(index);
    }
  };
  const LargeAction = () => {
    const seen = () => large()?.files[large()?.index ?? 0];
    const chosen = () => state.chosen().has(seen()?.key ?? "");
    const possible = () => {
      const file = seen();
      return file?.pick !== undefined || (file?.item !== undefined && state.problem(file.item) === undefined);
    };
    const press = () => {
      const file = seen();
      if (!file) return;
      if (file.pick)
        return state.setChoice(chosen() ? state.picks().filter((pick) => pick.key !== file.key) : [...state.picks(), file.pick]);
      if (!file.item) return;
      if (!multiple) setLarge(undefined);
      state.toggle(file.item, file.from);
    };
    return (
      <Show when={possible()}>
        <span class="k2-ui" data-port="file-window-large">
          <Button
            variant={multiple && chosen() ? "secondary" : "primary"}
            icon={multiple && chosen() ? "check" : undefined}
            onClick={press}
          >
            {multiple ? (chosen() ? t().isSelected : t().select) : t().take}
          </Button>
        </span>
      </Show>
    );
  };

  // ── Files from this device ──
  const pick = (input: HTMLInputElement) => input.click();
  const taken = (event: Event & { currentTarget: HTMLInputElement }) => {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = "";
    if (files.length) state.takeDevice(files);
  };
  onMount(() => {
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length || large()) return;
      event.preventDefault();
      state.takeDevice(files);
    };
    document.addEventListener("paste", paste);
    onCleanup(() => document.removeEventListener("paste", paste));
  });
  /** What of the choice are pictures, for the phone's photos and camera; nothing when no picture is possible. */
  const pictureTypes = () => {
    const tokens = (props.options.accept ?? "").split(",").flatMap((token) => token.trim().toLowerCase() || []);
    if (!tokens.length || tokens.includes("*/*")) return "image/*";
    return tokens.filter((token) => /^image\/|^\.(?:jpe?g|png|gif|webp|avif|heic|heif)$/.test(token)).join(",");
  };

  let dropped: File[] = [];
  let refusedDrop: File[] = [];
  /** A drop arrives in two parts, the possible files and the others; both are judged together. */
  const settleDrop = () => {
    if (!dropped.length && !refusedDrop.length) return;
    state.takeDevice(dropped, refusedDrop);
    [dropped, refusedDrop] = [[], []];
  };

  // ── Pieces ──
  const zone = timeZone();
  const dated = new Map<string, string>();
  /** When a file was changed, in the person's words; a long folder asks for the same words often. */
  const changed = (entry: WindowEntry) => {
    const { updatedAt } = entry;
    if (!updatedAt) return "";
    const known = dated.get(updatedAt);
    if (known !== undefined) return known;
    const words = dates.formatDateTimeRelative(updatedAt, { locale: locale(), timeZone: zone, style: "short" });
    dated.set(updatedAt, words);
    return words;
  };
  const appOf = (item: Item) => state.app(item.appId)?.source();
  const FolderSign = () => (
    <svg class="fw-folder" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2" />
    </svg>
  );
  const Marked = (marked: { text: string }) => {
    const parts = () => {
      if (!state.searching()) return [marked.text];
      const escaped = state.words().map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      return marked.text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
    };
    return <For each={parts()}>{(part, index) => (index() % 2 === 1 ? <Hit>{part}</Hit> : part)}</For>;
  };
  const watch = createSight(() => scroller);
  /** The sheet with the kind of the file; the application's picture covers it once it is there. */
  const Picture = (picture: { entry: WindowEntry; small?: boolean; atOnce?: boolean }) => {
    const [address, setAddress] = createSignal(picture.atOnce ? picture.entry.thumbnailHref : undefined);
    const [loaded, setLoaded] = createSignal(false);
    const sign = () => signOf(picture.entry);
    return (
      <span
        class={picture.small ? "fw-small" : "fw-sheet"}
        data-photo={isPhoto(picture.entry) ? "" : undefined}
        data-loaded={loaded() ? "" : undefined}
        style={{ "--fw-kind": picture.entry.kind === "folder" ? "var(--k2-subtle)" : sign().color }}
        ref={(element) => {
          if (picture.entry.thumbnailHref && !picture.atOnce) onCleanup(watch(element, () => setAddress(picture.entry.thumbnailHref)));
        }}
      >
        <Icon name={sign().icon} />
        <Show when={address()}>
          {(href) => (
            <img
              src={href()}
              alt=""
              decoding="async"
              draggable={false}
              onLoad={() => setLoaded(true)}
              onError={() => {
                setLoaded(false);
                setAddress(undefined);
              }}
            />
          )}
        </Show>
      </span>
    );
  };
  const Entry = (entry: { row: Row & { item: Item }; index: number }) => {
    const { item } = entry.row;
    const data = item.entry;
    const file = data.kind === "file";
    const chosen = () => state.chosen().has(item.key);
    const reason = () => state.reason(item);
    const mixed = () => !state.searching() && state.shown()?.kind === "recent";
    const busy = () => state.progress().get(item.key)?.state;
    const line = (short = false) => {
      const why = short ? state.shortReason(item) : reason();
      if (why) return why;
      const facts = [...(data.tags ?? []).map((tag) => tag.label), ...(state.searching() && data.location ? [data.location] : [])];
      if (data.detail) facts.push(data.detail);
      else if (mixed()) facts.push(appOf(item)?.name ?? "");
      if (!facts.length && file && asTiles()) facts.push(changed(data));
      return facts.join(" · ");
    };
    const long = () => asTiles() && data.name.length > (narrow() ? 24 : 30);
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: the search field keeps the focus and takes the keys for the marked entry
      // biome-ignore lint/a11y/useFocusableInteractive: `aria-activedescendant` of the search field points here
      <div
        id={optionId(entry.index)}
        role="option"
        aria-selected={chosen()}
        aria-disabled={reason() ? true : undefined}
        aria-label={[data.name, line(), file ? changed(data) : t().folder, file ? state.bytes(data.size) : ""].filter(Boolean).join(", ")}
        class={asTiles() ? "fw-tile" : "fw-row"}
        data-aim={item.key}
        data-chosen={chosen() ? "" : undefined}
        data-mark={markIndex() === entry.index && !phone() ? "" : undefined}
        data-blocked={reason() ? "" : undefined}
        title={[data.name, reason()].filter(Boolean).join(": ")}
        onMouseDown={(event) => !phone() && event.preventDefault()}
        onClick={(event) => clickRow(entry.row, entry.index, event)}
      >
        <span class="fw-picture">
          <Show when={asTiles() && !file} fallback={<Picture entry={data} small={!asTiles()} />}>
            <FolderSign />
          </Show>
          <Show when={busy() === "loading" || busy() === "waiting"}>
            <span class="fw-turning">
              <Icon name="loader-2" />
            </span>
          </Show>
        </span>
        <span class="fw-words">
          <span class="fw-name" data-long={long() ? "" : undefined}>
            <Show when={long()} fallback={<Marked text={data.name} />}>
              <span>{data.name}</span>
              <span>{nameEnd(data.name)}</span>
            </Show>
          </span>
          <Show when={line()}>
            <span class="fw-line" data-reason={reason() ? "" : undefined}>
              <Show when={mixed() && !reason()}>
                <Icon name={iconName(appOf(item)?.icon ?? "")} />
              </Show>
              <span>{line(asTiles())}</span>
            </span>
          </Show>
        </span>
        <Show when={!asTiles()}>
          <span class="fw-changed">{item.place ? "" : changed(data)}</span>
          <span class="fw-size">{file ? state.bytes(data.size) : ""}</span>
        </Show>
        <Show when={file}>
          <button
            type="button"
            class="fw-look"
            tabindex={-1}
            title={t().view}
            aria-label={t().viewNamed({ name: data.name })}
            onClick={(event) => {
              event.stopPropagation();
              if (!meant(event, item.key)) return;
              openLarge(item.key);
            }}
          >
            <Icon name="maximize" />
          </button>
          <Show when={multiple && !reason()}>
            <span class="fw-check" aria-hidden="true">
              <Icon name="check" />
            </span>
          </Show>
        </Show>
      </div>
    );
  };
  const MoreRow = (more: { row: Row & { more: string }; index: number }) => (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the search field keeps the focus and takes the keys for the marked entry
    // biome-ignore lint/a11y/useFocusableInteractive: `aria-activedescendant` of the search field points here
    <div
      id={optionId(more.index)}
      role="option"
      aria-selected={false}
      class="fw-row fw-more"
      data-aim={more.row.key}
      data-mark={markIndex() === more.index && !phone() ? "" : undefined}
      onMouseDown={(event) => !phone() && event.preventDefault()}
      onClick={(event) => clickRow(more.row, more.index, event)}
    >
      <span class="fw-words">{state.moreLabel(more.row.more)}</span>
    </div>
  );
  const Rows = (part: { rows: readonly Row[]; from: number }) => (
    <div class={asTiles() ? "fw-tiles" : "fw-rows"} style={{ "--fw-columns": columns() }}>
      <For each={part.rows}>
        {(row, index) =>
          row.more === undefined ? <Entry row={row} index={part.from + index()} /> : <MoreRow row={row} index={part.from + index()} />
        }
      </For>
    </div>
  );
  /** Of a long folder only the rows around the visible part are drawn, inside the full height. */
  const Windowed = () => {
    const range = createMemo(
      () => {
        const count = state.rows().length;
        const full = Math.ceil(count / columns()) * rowHeight();
        if (count <= DRAWN) return { from: 0, to: count, top: 0, full };
        const above = scrolled() - (grid?.offsetTop ?? 0);
        const first = Math.max(0, Math.floor(above / rowHeight()) - 3);
        const last = Math.ceil((above + area().height) / rowHeight()) + 3;
        return { from: first * columns(), to: Math.min(count, last * columns()), top: first * rowHeight(), full };
      },
      undefined,
      { equals: (a, b) => a.from === b.from && a.to === b.to && a.full === b.full && a.top === b.top },
    );
    return (
      // Padding, not a transform: the rows that stay keep their place on the page, so only the new ones are painted.
      <div ref={grid} class="fw-long" style={{ height: `${range().full}px`, "padding-top": `${range().top}px` }}>
        <Rows rows={state.rows().slice(range().from, range().to)} from={range().from} />
      </div>
    );
  };
  createEffect(() => {
    // The next page is read before the end comes into view; a short folder reads on until the area is full.
    const left = Math.ceil(state.rows().length / columns()) * rowHeight() - scrolled() - area().height;
    if (state.shown()?.kind === "folder" && !state.searching() && state.page()?.next && state.more() === "idle" && left < 2 * area().height)
      queueMicrotask(() => void state.loadMore());
  });

  const Skeleton = () => (
    <div class={asTiles() ? "fw-tiles" : "fw-rows"} role="status" aria-label={t().loading} style={{ "--fw-columns": columns() }}>
      <For each={Array.from({ length: columns() * (asTiles() ? SKELETON_ROWS : 8) })}>
        {() => (
          <div class={asTiles() ? "fw-tile" : "fw-row"} data-waits="">
            <span class="fw-picture">
              <i />
            </span>
            <span class="fw-words">
              <i />
              <i />
            </span>
          </div>
        )}
      </For>
    </div>
  );
  const Full = (full: { children: JSX.Element }) => <div class="fw-full">{full.children}</div>;

  // ── Sidebar ──
  const current = () => {
    const view = state.view();
    return !state.searching() && view?.kind === "folder" ? view.place : undefined;
  };
  const isCurrent = (place: { appId: string; steps: readonly { id: string }[] }) => {
    const open = current();
    return open?.appId === place.appId && open.steps[0]?.id === place.steps[0]?.id;
  };
  const PlaceRow = (row: { aim: string; label: string; icon: string; current?: boolean; note?: string; onOpen: () => void }) => (
    <button
      type="button"
      class="fw-place"
      data-aim={row.aim}
      title={row.label}
      aria-current={row.current ? "page" : undefined}
      onClick={(event) => {
        if (!meant(event, row.aim)) return;
        row.onOpen();
        if (event.detail) refocus();
      }}
    >
      <Icon name={row.icon} />
      <span class="fw-place-name">{row.label}</span>
      <Show when={row.note}>
        <small>{row.note}</small>
      </Show>
    </button>
  );
  const Groups = () => (
    <For each={state.groups().map((group) => group.appId)}>
      {(appId) => {
        const group = createMemo(() => state.groups().find((entry) => entry.appId === appId) ?? state.groups()[0]!);
        let section!: HTMLElement;
        const toggle = (event: MouseEvent) => {
          const shown = group().places?.length ?? 0;
          state.toggleGroup(appId);
          if (event.detail) refocus();
          else section.querySelectorAll<HTMLElement>(".fw-place")[Math.max(0, group().hidden === undefined ? shown : 0)]?.focus();
        };
        return (
          <section class="fw-app" aria-label={group().name} ref={section}>
            <h3>
              <span>{group().name}</span>
              <Show when={group().less}>
                <button type="button" onClick={toggle}>
                  {t().showLess}
                </button>
              </Show>
            </h3>
            <div class="fw-app-places" style={{ "min-height": `calc(var(--fw-place) * ${group().rows})` }}>
              <Switch>
                <Match when={group().state === "failed"}>
                  <p class="fw-silent" role="status">
                    <span>{t().silent}</span>
                    <button type="button" aria-label={t().retryApp({ app: group().name })} onClick={() => state.retryApp(appId)}>
                      {t().retry}
                    </button>
                  </p>
                </Match>
                <Match when={group().state === "refused"}>
                  <p class="fw-silent">{t().gone}</p>
                </Match>
                <Match when={!group().places}>
                  <For each={[70, 52, 60]}>
                    {(share) => (
                      <span class="fw-place" data-waits="" aria-hidden="true">
                        <i style={{ width: `${share}%` }} />
                      </span>
                    )}
                  </For>
                </Match>
                <Match when={group().places}>
                  {(places) => (
                    <>
                      <For each={places()}>
                        {(place) => (
                          <PlaceRow
                            aim={`place ${placeKey(place)}`}
                            label={state.placeName(place)}
                            icon={iconName(providerIcon(place.steps[0]?.icon, place.steps.length ? "ti ti-folder" : "ti ti-files"))}
                            current={isCurrent(place)}
                            onOpen={() => go(() => state.openPlace(place))}
                          />
                        )}
                      </For>
                      <Show when={group().hidden}>
                        {(count) => (
                          <button
                            type="button"
                            class="fw-place fw-all"
                            data-aim={`rest ${appId} ${group().rows - 1}`}
                            onClick={(event) => meant(event, `rest ${appId} ${group().rows - 1}`) && toggle(event)}
                          >
                            <Icon name="dots" />
                            <span class="fw-place-name">{t().showAll({ count: count() })}</span>
                          </button>
                        )}
                      </Show>
                    </>
                  )}
                </Match>
              </Switch>
            </div>
          </section>
        );
      }}
    </For>
  );
  /** Until the applications are known, two groups hold the place, so the sidebar is never empty. */
  const WaitingGroups = () => (
    <div role="status" aria-label={t().looking}>
      <For each={[0, 1]}>
        {() => (
          <div class="fw-app" aria-hidden="true">
            <h3>
              <i data-waits="" />
            </h3>
            <For each={[70, 52, 60]}>
              {(share) => (
                <span class="fw-place" data-waits="">
                  <i style={{ width: `${share}%` }} />
                </span>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
  const Places = () => (
    <Show when={state.apps().length === 0 && props.providers().state === "loading"} fallback={<Groups />}>
      <WaitingGroups />
    </Show>
  );
  // The places are one stop of the Tab key; the arrows go from place to place.
  const stops = () => [...(side?.querySelectorAll<HTMLButtonElement>("button.fw-place") ?? [])];
  createEffect(() => {
    void [state.groups(), current(), state.searching(), narrow()];
    queueMicrotask(() => {
      const list = stops();
      const stop = list.find((button) => button.ariaCurrent === "page") ?? list[0];
      for (const button of list) button.tabIndex = button === stop ? 0 : -1;
    });
  });
  const sideKeys = (event: KeyboardEvent) => {
    const list = stops();
    const at = event.target instanceof HTMLButtonElement ? list.indexOf(event.target) : -1;
    if (at < 0) return;
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    list[Math.max(0, Math.min(list.length - 1, next))]?.focus();
  };

  // ── Path ──
  const openApp = () => {
    const place = current();
    return place && state.app(place.appId)?.source();
  };
  const title = () => {
    const place = current();
    return place ? state.placeName(place) : t().recent;
  };
  const Path = () => (
    <ol class="fw-path">
      <Show when={current()} fallback={<li class="fw-here">{state.view() ? t().recent : ""}</li>}>
        {(place) => (
          <>
            <li class="fw-from">{openApp()?.name}</li>
            <For each={place().steps.length ? place().steps : [undefined]}>
              {(step, index) => (
                <li>
                  <Icon name="chevron-right" />
                  <Show
                    when={step && index() < place().steps.length - 1}
                    fallback={<strong class="fw-here">{step?.name ?? t().allFiles}</strong>}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        const next = place().steps[index() + 1]!;
                        const target = { appId: place().appId, steps: place().steps.slice(0, index() + 1) };
                        go(() => state.openPlace(target, `${place().appId}\u0000${next.id}`), true);
                        refocus();
                      }}
                    >
                      {step?.name}
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </>
        )}
      </Show>
    </ol>
  );
  const Tabs = () => (
    <div class="fw-tabs" role="tablist">
      <Show when={state.offersRecent()}>
        <button type="button" role="tab" aria-selected={!placesTab()} onClick={() => go(state.openRecent)}>
          {t().recent}
        </button>
      </Show>
      <button type="button" role="tab" aria-selected={placesTab()} onClick={() => setPlacesTab(true)}>
        {t().places}
      </button>
    </div>
  );
  // Without recent files a phone starts with the places, which are all it can offer first.
  createEffect(
    on(
      () => props.providers().state === "ready" && state.apps().length > 0 && !state.offersRecent(),
      (only) => {
        if (only && narrow()) setPlacesTab(true);
      },
    ),
  );

  const Failure = () => {
    const folder = () => title();
    const text = () => {
      const why = state.failure();
      if (why === "offline") return t().offline;
      if (why === "unavailable") return t().unavailable({ app: openApp()?.name ?? "" });
      return t().loadFailed({ folder: folder() });
    };
    const refused = () => state.failure() === "access" || state.failure() === "missing";
    return (
      <Show
        when={refused()}
        fallback={
          <Failed
            illustration={<Illustration name={state.failure() === "failed" ? "error" : "offline"} />}
            text={text()}
            retryLabel={t().retry}
            onRetry={state.retryView}
          />
        }
      >
        <Empty
          illustration={<Illustration name={state.failure() === "access" ? "lock" : "missing"} />}
          text={state.failure() === "access" ? t().noAccess({ folder: folder() }) : t().notFound({ folder: folder() })}
          inlineAction={{
            label: t().backTo({ place: state.offersRecent() ? t().recent : t().places }),
            onClick: () => (state.offersRecent() ? go(state.openRecent) : setPlacesTab(true)),
          }}
        />
      </Show>
    );
  };
  const Nothing = () => {
    const contextual = () => {
      const place = current();
      return place && place.steps.length === 0 && state.contextual(place.appId);
    };
    return (
      <Show
        when={state.hidden() === 0}
        fallback={<Empty illustration={<Illustration name="filter" />} text={t().onlyOthers({ count: state.hidden() })} />}
      >
        <Show
          when={current()}
          fallback={
            <Empty
              illustration={<Illustration name="folder" />}
              text={t().nothingRecent}
              inlineAction={{ label: t().fromDevice, onClick: () => pick(devicePicker) }}
            />
          }
        >
          <Empty
            illustration={<Illustration name="folder" />}
            text={contextual() ? (props.options.noMatchingFiles ?? t().noMatchingFiles) : t().emptyFolder}
          />
        </Show>
      </Show>
    );
  };
  const LastFolders = () => (
    <ul class="fw-last" aria-label={t().lastFolders}>
      <For each={state.lastFolders()}>
        {(folder) => (
          <li data-gone={folder.gone ? "" : undefined}>
            <button
              type="button"
              data-aim={`last ${placeKey(folder.place)}`}
              title={state.placeName(folder.place)}
              disabled={folder.gone}
              onClick={(event) => {
                if (!meant(event, `last ${placeKey(folder.place)}`)) return;
                go(() => state.openPlace(folder.place));
                refocus();
              }}
            >
              <span class="fw-small" style={{ "--fw-kind": "var(--k2-subtle)" }}>
                <Icon name={iconName(providerIcon(folder.place.steps.at(-1)?.icon, "ti ti-folder"))} />
              </span>
              <span class="fw-words">
                <span class="fw-name">{state.placeName(folder.place)}</span>
                <span class="fw-line">
                  <Icon name={iconName(folder.app.icon)} />
                  <span>{folder.app.name}</span>
                </span>
              </span>
            </button>
          </li>
        )}
      </For>
    </ul>
  );

  // ── Foot ──
  const limits = () => {
    const { maxBytes, maxFiles, maxTotalBytes } = props.options;
    return [
      maxBytes === undefined ? "" : t().limitPerFile({ limit: state.bytes(maxBytes) }),
      multiple && maxFiles !== undefined ? t().limitFiles({ count: maxFiles }) : "",
      maxTotalBytes === undefined ? "" : t().limitTotal({ limit: state.bytes(maxTotalBytes) }),
    ].filter(Boolean);
  };
  const sum = () => state.picks().reduce((total, entry) => total + entry.size, 0);
  let strip: HTMLUListElement | undefined;
  createEffect(
    on(
      () => state.picks().length,
      (count, before) => {
        if (count > (before ?? 0)) queueMicrotask(() => strip?.scrollTo({ left: strip.scrollWidth }));
      },
    ),
  );
  const Chosen = () => (
    <Show
      when={state.picks().length > 0}
      fallback={<p class="fw-hint">{[...(phone() ? [] : [t().hint({ multiple })]), ...limits()].join(" · ")}</p>}
    >
      <ul class="fw-strip" ref={strip} aria-label={t().selected}>
        <For each={state.picks()}>
          {(chosen) => {
            const progress = () => state.progress().get(chosen.key);
            const entry = (): WindowEntry =>
              chosen.item?.entry ?? { kind: "file", id: chosen.key, name: chosen.name, size: chosen.size, mediaType: chosen.file?.type };
            return (
              <li class="fw-chip" data-failed={progress()?.state === "failed" ? "" : undefined}>
                <button
                  type="button"
                  class="fw-chip-open"
                  title={chosen.name}
                  aria-label={t().viewNamed({ name: chosen.name })}
                  onClick={() => openChosen(chosen.key)}
                >
                  <Picture entry={entry()} small atOnce />
                  <span>{chosen.name.length > 26 ? `${chosen.name.slice(0, 13).trimEnd()}…${chosen.name.slice(-11)}` : chosen.name}</span>
                </button>
                <button
                  type="button"
                  class="fw-chip-remove"
                  aria-label={t().remove({ name: chosen.name })}
                  disabled={state.busy()}
                  onClick={() => {
                    state.setChoice(state.picks().filter((other) => other.key !== chosen.key));
                    refocus();
                  }}
                >
                  <Icon name="x" />
                </button>
                <Show when={state.busy() && progress()}>
                  {(value) => <i class="fw-run" style={{ width: `${value().state === "done" ? 100 : value().share * 100}%` }} />}
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
      <Show when={props.options.maxTotalBytes}>
        {(limit) => (
          <Show when={sum() > limit() * 0.7}>
            <span class="fw-sum" data-over={sum() > limit() ? "" : undefined}>
              {narrow() ? state.bytes(sum()) : t().sum({ size: state.bytes(sum()), limit: state.bytes(limit()) })}
            </span>
          </Show>
        )}
      </Show>
    </Show>
  );
  /** Said once for assistive technology: what is chosen, or how far the transfer is. */
  const spoken = () => {
    if (state.busy()) {
      const all = [...state.progress().values()];
      return t().loadingFiles({ done: all.filter((entry) => entry.state === "done").length, total: all.length });
    }
    return state.picks().length ? t().selectedCount({ count: state.picks().length }) : "";
  };

  return (
    <div class="k2-ui fw-host">
      <div
        data-port="file-window"
        data-narrow={narrow() ? "" : undefined}
        ref={(element) => {
          root = element;
          element.addEventListener("keydown", keys);
          element.addEventListener(
            "pointerdown",
            (event) => {
              const key = event.target instanceof Element ? event.target.closest("[data-aim]")?.getAttribute("data-aim") : undefined;
              const places = key && /^(?:place|rest) /.test(key) ? sidePlaces : mainPlaces;
              pressed = key ? { key, steady: places.steady(key) } : undefined;
            },
            true,
          );
        }}
      >
        <SearchHead
          label={t().search}
          placeholder={t().search}
          value={state.query()}
          maxLength={200}
          onInput={(value) => state.setQuery(value)}
          onCancel={() => props.close([])}
          results={{
            controls: `${id}-list`,
            expanded: state.rows().length > 0 && !showsPlaces(),
            active: markIndex() >= 0 ? optionId(markIndex()) : undefined,
          }}
          ref={(element) => {
            field = element;
          }}
          end={
            <Show when={state.query()}>
              <button
                type="button"
                class="fw-clear"
                aria-label={t().clearSearch}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  state.setQuery("");
                  field?.focus({ preventScroll: true });
                }}
              >
                <Icon name="x" />
              </button>
            </Show>
          }
        />
        <div class="fw-body">
          <Show when={!narrow()}>
            <nav class="fw-side" aria-label={t().places}>
              <div class="fw-side-top">
                <button type="button" class="fw-place fw-own" onClick={() => pick(devicePicker)}>
                  <Icon name="device-laptop" />
                  <span class="fw-place-name">{t().device}</span>
                </button>
                <Show when={state.offersRecent()}>
                  <button
                    type="button"
                    class="fw-place"
                    aria-current={!state.searching() && state.view()?.kind === "recent" ? "page" : undefined}
                    onClick={(event) => {
                      go(state.openRecent);
                      if (event.detail) refocus();
                    }}
                  >
                    <Icon name="clock" />
                    <span class="fw-place-name">{t().recent}</span>
                  </button>
                </Show>
              </div>
              <div
                class="fw-side-places"
                ref={(element) => {
                  side = element;
                  element.addEventListener("keydown", sideKeys);
                  const observer = new ResizeObserver(() => element.clientHeight && setSideHeight(element.clientHeight - 16));
                  observer.observe(element);
                  onCleanup(() => {
                    observer.disconnect();
                    side = undefined;
                  });
                }}
              >
                <Places />
              </div>
            </nav>
          </Show>
          <section class="fw-main" aria-label={title()}>
            <Show when={narrow() && !state.searching()}>
              <div class="fw-device">
                <Show when={pictureTypes() && phone()}>
                  <button type="button" onClick={() => pick(photoPicker)}>
                    <Icon name="photo" />
                    {t().photos}
                  </button>
                  <button type="button" onClick={() => pick(cameraPicker)}>
                    <Icon name="camera" />
                    {t().camera}
                  </button>
                </Show>
                <Show when={!state.pictures || !phone()}>
                  <button type="button" onClick={() => pick(devicePicker)}>
                    <Icon name={phone() ? "file" : "device-laptop"} />
                    {phone() ? t().deviceShort : t().device}
                  </button>
                </Show>
              </div>
            </Show>
            <div class="fw-bar">
              <Switch fallback={<Path />}>
                <Match when={state.searching()}>
                  <strong class="fw-here" role="status">
                    {state.hits() === 0 && state.searchAsking() ? t().searching : t().hits({ count: state.hits(), more: state.moreHits() })}
                  </strong>
                </Match>
                <Match when={narrow() && !placesTab() && current()}>
                  <button type="button" class="fw-back" aria-label={t().back} onClick={up}>
                    <Icon name="chevron-left" />
                  </button>
                  <span class="fw-two">
                    <strong class="fw-here">{title()}</strong>
                    <small>{openApp()?.name}</small>
                  </span>
                </Match>
                <Match when={narrow()}>
                  <Tabs />
                </Match>
              </Switch>
              <Show when={state.state() === "waiting" || (state.searching() && state.searchAsking() && state.hits() > 0)}>
                <span class="fw-turns">
                  <Icon name="loader-2" />
                </span>
              </Show>
              <span class="fw-space" />
              <Show when={state.waiting() > 0 && !state.searching() && !showsPlaces() && state.view()?.kind === "recent"}>
                <button
                  type="button"
                  class="fw-newer"
                  onClick={() => {
                    state.showNewer();
                    arrive();
                    refocus();
                  }}
                >
                  {t().newer({ count: state.waiting() })}
                </button>
              </Show>
              <Show when={!showsPlaces() && !(state.searching() && !state.pictures)}>
                <Button
                  variant="ghost"
                  icon={tiles() ? "list" : "layout-grid"}
                  label={tiles() ? t().asList : t().asTiles}
                  onClick={() => {
                    setLayout(!tiles());
                    refocus();
                  }}
                />
              </Show>
            </div>
            {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: a list box or a group, which both take a name */}
            <div
              class="fw-scroll"
              id={`${id}-list`}
              role={showsPlaces() ? "group" : "listbox"}
              aria-label={showsPlaces() ? t().places : state.searching() ? t().results : title()}
              aria-multiselectable={multiple && !showsPlaces() ? true : undefined}
              aria-busy={state.state() === "waiting" || state.state() === "loading" ? true : undefined}
              data-old={state.state() === "waiting" ? "" : undefined}
              tabindex={-1}
              ref={scroller}
              onScroll={(event) => setScrolled(event.currentTarget.scrollTop)}
            >
              <Switch>
                <Match when={props.providers().state === "error" && state.apps().length === 0}>
                  <Full>
                    <Failed
                      illustration={<Illustration name="offline" />}
                      text={t().appsFailed}
                      retryLabel={t().retry}
                      onRetry={props.retryProviders}
                    />
                  </Full>
                </Match>
                <Match when={props.providers().state === "ready" && state.apps().length === 0}>
                  <Full>
                    <Empty
                      illustration={<Illustration name="upload" />}
                      text={t().noApps}
                      inlineAction={{ label: t().fromDevice, onClick: () => pick(devicePicker) }}
                    />
                  </Full>
                </Match>
                <Match when={state.searching()}>
                  <Show
                    when={state.rows().length > 0}
                    fallback={
                      <Show when={!state.searchAsking()} fallback={<Skeleton />}>
                        <Full>
                          <Empty illustration={<Illustration name="search" />} text={t().noHits({ query: state.query().trim() })} />
                        </Full>
                      </Show>
                    }
                  >
                    <For each={state.sections().map((section) => section.key)}>
                      {(key) => {
                        const section = createMemo(() => state.sections().find((entry) => entry.key === key));
                        const from = () => {
                          let before = 0;
                          for (const entry of state.sections()) {
                            if (entry.key === key) break;
                            before += entry.rows.length;
                          }
                          return before;
                        };
                        return (
                          // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox; a fieldset is no part of one
                          <div role="group" aria-label={section()?.title}>
                            <h3 class="fw-group">{section()?.title}</h3>
                            <Rows rows={section()?.rows ?? []} from={from()} />
                          </div>
                        );
                      }}
                    </For>
                  </Show>
                  <For each={state.searchNotes()}>
                    {(note) => (
                      <p class="fw-note" role="status">
                        {note.text}{" "}
                        <Show when={note.retry}>
                          {(appId) => (
                            <button type="button" onClick={() => state.retryApp(appId())}>
                              {t().retry}
                            </button>
                          )}
                        </Show>
                      </p>
                    )}
                  </For>
                </Match>
                <Match when={showsPlaces()}>
                  <Show when={state.lastFolders().some((folder) => !folder.gone)}>
                    <section class="fw-app" aria-label={t().lastFolders}>
                      <h3>
                        <span>{t().lastFolders}</span>
                      </h3>
                      <For each={state.lastFolders()}>
                        {(folder) => (
                          <PlaceRow
                            aim={`last ${placeKey(folder.place)}`}
                            label={state.placeName(folder.place)}
                            icon={iconName(providerIcon(folder.place.steps.at(-1)?.icon, "ti ti-folder"))}
                            note={folder.app.name}
                            onOpen={() => go(() => state.openPlace(folder.place))}
                          />
                        )}
                      </For>
                    </section>
                  </Show>
                  <Places />
                </Match>
                <Match when={state.state() === "loading" || (state.shown()?.kind === "recent" && state.recentLoading())}>
                  <Skeleton />
                </Match>
                <Match when={state.state() === "failed"}>
                  <Full>
                    <Failure />
                  </Full>
                </Match>
                <Match when={state.rows().length === 0 && !state.page()?.next}>
                  <Show when={showsFolders()}>
                    <LastFolders />
                  </Show>
                  <Full>
                    <Nothing />
                  </Full>
                </Match>
                <Match when={true}>
                  <Show when={showsFolders()}>
                    <LastFolders />
                  </Show>
                  <Show when={!asTiles() && !narrow()}>
                    <div class="fw-columns" aria-hidden="true">
                      <span>{t().name}</span>
                      <span>{t().changed}</span>
                      <span>{t().size}</span>
                    </div>
                  </Show>
                  <Windowed />
                  <Show when={state.more() === "failed"}>
                    <Failed quiet text={t().moreFailed} retryLabel={t().retry} onRetry={() => void state.loadMore()} />
                  </Show>
                  <Show when={state.hidden() > 0}>
                    <p class="fw-note">{t().hidden({ count: state.hidden() })}</p>
                  </Show>
                  <Show when={state.shown()?.kind === "recent"}>
                    <For each={state.recentSilent()}>
                      {(entry) => (
                        <p class="fw-note" role="status">
                          {t().recentSilent({ app: entry.source().name })}{" "}
                          <button type="button" onClick={() => state.retryApp(entry.appId)}>
                            {t().retry}
                          </button>
                        </p>
                      )}
                    </For>
                  </Show>
                </Match>
              </Switch>
            </div>
            <Show when={state.notice()}>
              {(notice) => (
                <div class="fw-notice" role="status">
                  <span>{notice().text}</span>
                  <For each={notice().actions ?? []}>
                    {(action) => (
                      <button type="button" onClick={action.run}>
                        {action.label}
                      </button>
                    )}
                  </For>
                  <Show when={state.over() === undefined}>
                    <button type="button" class="fw-notice-close" aria-label={t().close} onClick={state.dismiss}>
                      <Icon name="x" />
                    </button>
                  </Show>
                </div>
              )}
            </Show>
          </section>
        </div>
        <Show when={multiple || !phone()}>
          <footer class="fw-foot">
            <div class="fw-chosen">
              <Chosen />
            </div>
            <div class="fw-acts">
              <Show when={!phone()}>
                <Button variant="ghost" onClick={() => (state.busy() ? state.stop() : props.close([]))}>
                  {t().cancel}
                </Button>
              </Show>
              <Show when={multiple}>
                <span class="fw-add">
                  <Button
                    variant="primary"
                    disabled={state.picks().length === 0 || state.over() !== undefined}
                    busy={state.busy()}
                    onClick={() => void state.add(state.picks())}
                  >
                    {t().add({ count: state.picks().length })}
                  </Button>
                </span>
              </Show>
            </div>
          </footer>
        </Show>
        <span class="fw-spoken" role="status">
          {spoken()}
        </span>
        <FileDropTarget
          label={t().drop({ multiple })}
          accept={props.options.accept}
          disabled={state.busy()}
          onFiles={(files) => {
            dropped = files;
            queueMicrotask(settleDrop);
          }}
          onReject={(files) => {
            refusedDrop = files;
            queueMicrotask(settleDrop);
          }}
        />
        <input
          type="file"
          hidden
          data-picker="device"
          accept={props.options.accept}
          multiple={multiple}
          ref={devicePicker}
          onChange={taken}
        />
        <input type="file" hidden data-picker="photos" accept={pictureTypes()} multiple={multiple} ref={photoPicker} onChange={taken} />
        <input type="file" hidden data-picker="camera" accept="image/*" capture="environment" ref={cameraPicker} onChange={taken} />
        <Show when={large()}>
          {(open) => (
            <Lightbox
              renderers={lightboxRenderers}
              items={largeItems()}
              index={open().index}
              onIndexChange={(index) => setLarge({ ...open(), index })}
              onClose={closeLarge}
              actions={() => <LargeAction />}
            />
          )}
        </Show>
      </div>
    </div>
  );
}
