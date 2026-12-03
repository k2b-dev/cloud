import { startOfDay } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Avatar, Button, Canvas, Icon, Nav, type NavTreeNode, Notice, navTree, Pane, useToast, Workspace } from "@k2b/ui/v2";
import { createSignal, For, type JSX, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, BasesResult, FileEntry, MarkedEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { type PreviewVariant, previewSource, previewUrl } from "../preview-client";
import { activityUrl, filesUrl } from "../urls";
import { type StartMessages, useStartMessages } from "./start-messages";

/** A change someone else made since yesterday, as the server picked it from the first Activity page. */
export type StartNews = {
  id: string;
  actor: { kind: "user" | "visitor" | "system" | "observed"; name: string | null };
  action: string;
  name: string;
  directory: boolean;
  /** Where the thing is now, for its link; null when it is no longer reachable (moved away, deleted). */
  target: { baseId: string; path: string } | null;
  time: string;
  /** Several uploads into one folder (`name`, `target`) as one line, with the pictures of the first files. */
  upload?: { baseId: string; files: FileEntry[] };
};

/** A thing this person opened or changed lately, and what they did with it last: `opened` or the change's deed. */
export type StartRow = { base: MarkedEntry["base"]; entry: FileEntry; what: string; time: string };

export type FilesStartProps = {
  bases: BaseSummary[];
  /** Storage areas that could not be read: they say so above the lists, so a storage never vanishes silently. */
  issues: BasesResult["issues"];
  favorites: MarkedEntry[];
  /** How many favorites there are in storages the person reaches, also when only the first row is shown. */
  favoriteCount: number;
  /** The address asked for every favorite (`?favorites=all`); otherwise the first row of them. */
  allFavorites: boolean;
  /** null: the list could not be read. */
  recent: StartRow[] | null;
  news: StartNews[] | null;
  /** The person's active links, beside "Freigaben"; null when they could not be counted. */
  shareCount: number | null;
  /** The server's time and zone, so the server and the browser show the same days and times. */
  now: string;
  timeZone: string;
};

/** Favorites in the first row; more stand behind "Alle n anzeigen". */
export const FAVORITES_ROW = 5;

/** The sign of a thing by its kind: the symbol and colour of `Mark`, the type on its corner. */
export function entrySign(entry: { name: string; directory: boolean }): { icon: string; color: string; kind?: string } {
  if (entry.directory) return { icon: "folder", color: "#2563eb" };
  const ext = entry.name.includes(".") ? entry.name.split(".").at(-1)!.toLowerCase() : "";
  if (ext === "pdf") return { icon: "file-type-pdf", color: "#dc2626", kind: "PDF" };
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "svg"].includes(ext))
    return { icon: "photo", color: "#0d9488", kind: ext.slice(0, 4).toUpperCase() };
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return { icon: "table", color: "#15803d", kind: "XLS" };
  if (["doc", "docx", "odt", "rtf", "txt"].includes(ext)) return { icon: "file-text", color: "#1d4ed8", kind: "DOC" };
  if (["ppt", "pptx", "odp"].includes(ext)) return { icon: "presentation", color: "#c2410c", kind: "PPT" };
  if (ext === "md") return { icon: "markdown", color: "#52525b", kind: "MD" };
  if (["mp4", "mov", "webm", "mkv"].includes(ext)) return { icon: "movie", color: "#7c3aed", kind: "VID" };
  if (["zip", "tar", "gz", "7z"].includes(ext)) return { icon: "file-zip", color: "#b45309", kind: "ZIP" };
  if (["dxf", "dwg"].includes(ext)) return { icon: "ruler-2", color: "#0284c7", kind: ext.toUpperCase() };
  return { icon: "file", color: "#71717a" };
}

/**
 * The picture of a thing from Files' preview service, for the kinds it draws as a picture (photos, PDFs, Office
 * documents). The address carries the version, so the browser keeps it; one still being drawn answers without a
 * picture, and the thing's sign stands in its place until the next visit.
 */
export const pictureOf = (baseId: string, entry: FileEntry, size: PreviewVariant) =>
  ["image", "pdf", "office"].includes(previewSource(entry) ?? "") ? previewUrl(baseId, entry, size) : undefined;

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
/** A file opens beside its folder; a folder opens itself. */
const entryHref = (baseId: string, entry: { path: string; directory: boolean }) =>
  entry.directory ? filesUrl(baseId, entry.path) : filesUrl(baseId, parentOf(entry.path), null, entry.path);
/** "Werkstatt › Küche Lindqvist": the storage and the folder the thing lies in, the levels between them left out. */
const placeOf = (storage: string, path: string) => {
  const folders = parentOf(path).split("/").filter(Boolean);
  return folders.length ? `${storage} › ${folders.at(-1)}` : storage;
};
/** The sign of a storage, the same in the sidebar's tree and before a row's place: a home or a group. */
const storageIcon = (base: { kind: BaseSummary["kind"] }) => (base.kind === "users" ? "home" : "users");
/** The folder the thing lies in, or its storage at the top. */
const folderOf = (storage: string, path: string) => parentOf(path).split("/").filter(Boolean).at(-1) ?? storage;

/** The day a time belongs to in the person's zone, as `YYYY-MM-DD`. */
const dayOf = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

const treeKey = (baseId: string, path: string) => `${baseId}\u0000${path}`;
const splitKey = (key: string) => {
  const at = key.indexOf("\u0000");
  return { baseId: key.slice(0, at), path: key.slice(at + 1) };
};

/**
 * "Zuletzt", the start page of Files (cloud-dev/files-v2-mockup v4, image 14): the favorites as tiles, what this person
 * opened lately by day, and beside it what others changed since yesterday. The server reads all three; the tiles' star
 * is the one deed. It replaces "Alle Ablagen" and the favorites page, whose addresses lead here.
 */
export default function FilesStart(props: FilesStartProps) {
  const t = useStartMessages();
  const locale = useLocale();
  const toast = useToast();
  const label = (base: { name: string; kind?: BaseSummary["kind"]; owner?: BaseSummary["owner"] }) =>
    baseLabel(base, { personal: t().personal }, locale());
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const dayName = (day: string) => {
    const today = dayOf(props.now, props.timeZone);
    // the calendar day before, also on days of 23 and 25 hours
    const startOfToday = startOfDay(new Date(props.now), { timeZone: props.timeZone });
    const yesterday = dayOf(new Date(startOfToday.getTime() - 1).toISOString(), props.timeZone);
    if (day === today) return t().today;
    if (day === yesterday) return t().yesterday;
    return new Intl.DateTimeFormat(locale(), { timeZone: "UTC", weekday: "long", day: "2-digit", month: "2-digit" }).format(
      new Date(`${day}T12:00:00Z`),
    );
  };

  // ── favorites: the star is the one deed; a removed tile leaves at once and comes back when the server refuses ──
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(new Set());
  const favoriteKey = (item: MarkedEntry) => `${item.base.id}\u0000${item.entry.path}`;
  const unfavorite = mutation.create<unknown, MarkedEntry>({
    mutation: async (item, { abortSignal }) => {
      const response = await apiClient.bases[":baseId"].favorite.$post(
        { param: { baseId: item.base.id }, json: { path: item.entry.path, favorite: false } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().favoriteFailed);
      return response.json();
    },
    onSuccess: () => toast(t().favoriteRemoved),
  });
  const removeFavorite = async (item: MarkedEntry) => {
    const key = favoriteKey(item);
    setRemoved((current) => new Set([...current, key]));
    const outcome = await unfavorite.mutate(item);
    if (outcome !== "success") {
      setRemoved((current) => new Set([...current].filter((value) => value !== key)));
      toast(t().favoriteFailed);
    }
  };
  const favorites = () => props.favorites.filter((item) => !removed().has(favoriteKey(item)));
  const shownFavorites = () => (props.allFavorites ? favorites() : favorites().slice(0, FAVORITES_ROW));
  // the server sent one more than the row holds when more exist; removing one keeps the way to all of them
  const moreFavorites = !props.allFavorites && props.favorites.length > FAVORITES_ROW;

  // ── recent: by day, newest first ──
  const recentDays = () => {
    const days: { day: string; items: StartRow[] }[] = [];
    for (const item of props.recent ?? []) {
      const day = dayOf(item.time, props.timeZone);
      const last = days.at(-1);
      if (last?.day === day) last.items.push(item);
      else days.push({ day, items: [item] });
    }
    return days;
  };

  // ── the folder tree of the sidebar: each storage loads its folders the first time it opens ──
  const [children, setChildren] = createSignal<Record<string, { items: FileEntry[]; next: string | null }>>({});
  const loadFolders = async (key: string, after?: string) => {
    const { baseId, path } = splitKey(key);
    const response = await apiClient.bases[":baseId"].entries.$get({ param: { baseId }, query: { path, after, type: "directories" } });
    if (!response.ok) throw new Error(String(response.status));
    const page = await response.json();
    setChildren((current) => ({
      ...current,
      [key]: { items: [...(after ? (current[key]?.items ?? []) : []), ...page.items.filter((entry) => entry.directory)], next: page.next },
    }));
  };
  const node = (baseId: string, entry: FileEntry): NavTreeNode => {
    const key = treeKey(baseId, entry.path);
    const loaded = children()[key];
    return {
      key,
      label: entry.name,
      icon: "folder",
      href: filesUrl(baseId, entry.path),
      ...(loaded ? { children: loaded.items.map((child) => node(baseId, child)), more: loaded.next ? true : undefined } : { branch: true }),
    };
  };
  const tree = () =>
    props.bases.map((base): NavTreeNode => {
      const key = treeKey(base.id, "");
      const loaded = children()[key];
      return {
        key,
        label: label(base),
        icon: storageIcon(base),
        href: filesUrl(base.id),
        dot: base.status === "existing" ? undefined : "warn",
        ...(base.status !== "existing"
          ? {}
          : loaded
            ? { children: loaded.items.map((entry) => node(base.id, entry)), more: loaded.next ? true : undefined }
            : { branch: true }),
      };
    });

  // "Neu" and the trash lead to the person's own storage, where the old folder view creates and keeps deleted things;
  // without one (no home, or a machine's) neither is offered, never another storage in its place
  const home = () => props.bases.find((base) => base.kind === "users" && !base.owner && base.status === "existing");
  const create = () => {
    const own = home();
    return own ? { label: t().create, icon: "plus", href: filesUrl(own.id) } : undefined;
  };
  const trash = () => {
    const own = home();
    return own ? [{ label: t().trash, icon: "trash", href: `${filesUrl(own.id)}&view=trash` }] : undefined;
  };
  const nav = () => (
    <Nav
      title={t().files}
      icon="folders"
      primary={create()}
      foot={trash()}
      groups={[
        {
          items: [
            { label: t().recent, icon: "clock", href: "/app/filesv2", current: true },
            { label: t().activity, icon: "history", href: activityUrl({ actor: "me" }) },
            { label: t().shares, icon: "world-share", href: "/app/filesv2?view=shares", count: props.shareCount || undefined },
          ],
        },
        {
          label: t().storage,
          tree: navTree({
            label: t().folders,
            items: tree(),
            load: (key) => loadFolders(key),
            loadMore: (key) => {
              const next = key ? children()[key]?.next : null;
              return key && next ? loadFolders(key, next) : Promise.resolve();
            },
          }),
        },
      ]}
    />
  );

  return (
    <Workspace sidebar={nav()} primary={create()}>
      <Pane label={t().recent}>
        <Canvas label={t().recent}>
          {/* one drawing with its own column beside it: the column gives way below 1000 px of the page (mockup v4) */}
          <div class="fz-page">
            <div class="fz">
              <For each={props.issues}>
                {(issue) => <Notice tone="warn">{issue.area === "freeipa" ? t().freeipaUnavailable : t().cloudUnavailable}</Notice>}
              </For>
              <Favorites
                t={t()}
                items={shownFavorites()}
                more={moreFavorites}
                count={props.favoriteCount - removed().size}
                all={props.allFavorites}
                label={label}
                onRemove={removeFavorite}
              />
              <Show when={props.recent} fallback={<p class="fz-note">{t().recentFailed}</p>}>
                <Show when={recentDays().length > 0} fallback={<p class="fz-note">{t().noRecent}</p>}>
                  <For each={recentDays()}>
                    {(group) => (
                      <section class="fz-group" aria-label={dayName(group.day)}>
                        <h2 class="fz-gh" data-v2="ListGroup">
                          {dayName(group.day)} <em>{group.items.length}</em>
                        </h2>
                        <ul class="fz-rows">
                          <For each={group.items}>
                            {(item) => (
                              <li class="fz-row" data-v2="Row">
                                <a class="fz-open" href={entryHref(item.base.id, item.entry)}>
                                  <Thumb baseId={item.base.id} entry={item.entry} />
                                  <span class="fz-tx">
                                    <span class="fz-name">{item.entry.name}</span>
                                    {/* the phone says the row in one line under the name */}
                                    <span class="fz-meta">
                                      {t().what(item.what)} · {time(item.time)} · {folderOf(label(item.base), item.entry.path)}
                                    </span>
                                  </span>
                                </a>
                                <span class="fz-place">
                                  <Icon name={storageIcon(item.base)} />
                                  <span>{placeOf(label(item.base), item.entry.path)}</span>
                                </span>
                                <span class="fz-what">{t().what(item.what)}</span>
                                <time class="fz-time" datetime={item.time}>
                                  {time(item.time)}
                                </time>
                              </li>
                            )}
                          </For>
                        </ul>
                      </section>
                    )}
                  </For>
                </Show>
              </Show>
            </div>
            <aside class="fz fz-side" aria-label={t().newFromOthers}>
              <h2 class="fz-sh">
                {t().newFromOthers} <em>{t().sinceYesterday}</em>
                <a href={activityUrl({})}>{t().allActivity} ›</a>
              </h2>
              <Show when={props.news} fallback={<p class="fz-note">{t().newsFailed}</p>}>
                {(news) => (
                  <Show when={news().length > 0} fallback={<p class="fz-note">{t().noNews}</p>}>
                    <ul class="fz-feed">
                      <For each={news()}>{(item) => <NewsRow item={item} t={t()} time={time(item.time)} />}</For>
                    </ul>
                  </Show>
                )}
              </Show>
            </aside>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}

function Favorites(props: {
  t: StartMessages;
  items: MarkedEntry[];
  /** More favorites exist than the first row shows. */
  more: boolean;
  /** How many favorites there are in all. */
  count: number;
  all: boolean;
  label: (base: MarkedEntry["base"]) => string;
  onRemove: (item: MarkedEntry) => void;
}): JSX.Element {
  return (
    <section class="fz-group" aria-label={props.t.favorites}>
      <h2 class="fz-gh" data-v2="ListGroup">
        {props.t.favorites}
        <Show when={props.count > 0}>
          <em>{props.count}</em>
        </Show>
        <Show when={props.more || (props.all && props.items.length > FAVORITES_ROW)}>
          <a href={props.all ? "/app/filesv2" : "/app/filesv2?favorites=all"}>
            {props.all ? props.t.showFewerFavorites : props.t.showAllFavorites(props.count)}
          </a>
        </Show>
      </h2>
      <Show when={props.items.length > 0} fallback={<p class="fz-note">{props.t.noFavorites}</p>}>
        {/* the row beside "Alle n anzeigen" is a preview: on the phone it shows two rows of two; all favorites show every one */}
        <ul class="fz-tiles" data-first-row={props.more ? "" : undefined}>
          <For each={props.items}>
            {(item) => {
              const sign = entrySign(item.entry);
              const picture = pictureOf(item.base.id, item.entry, "large");
              return (
                <li class="fz-tile">
                  <a class="fz-open" href={entryHref(item.base.id, item.entry)}>
                    <span class="fz-face" style={{ "--c": sign.color }}>
                      <Icon name={sign.icon} />
                      {/* the picture lies over the sign; one that fails or is still being drawn leaves the sign */}
                      <Show when={picture}>{(src) => <img src={src()} alt="" loading="lazy" decoding="async" />}</Show>
                      <Show when={sign.kind}>
                        <span class="fz-kind">{sign.kind}</span>
                      </Show>
                    </span>
                    <span class="fz-name">{item.entry.name}</span>
                    <span class="fz-place">{placeOf(props.label(item.base), item.entry.path)}</span>
                  </a>
                  <span class="fz-star">
                    <Button
                      icon="star"
                      variant="ghost"
                      pressed
                      label={props.t.removeFavorite(item.entry.name)}
                      onClick={() => props.onRemove(item)}
                    />
                  </span>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
}

/** A row's thumbnail: the thing's picture over its sign, 32 px (40 on the phone) as in the mockup's rows. */
function Thumb(props: { baseId: string; entry: FileEntry }) {
  const sign = entrySign(props.entry);
  const picture = pictureOf(props.baseId, props.entry, "small");
  return (
    <span class="fz-th" style={{ "--c": sign.color }} aria-hidden="true">
      <Icon name={sign.icon} />
      <Show when={picture}>{(src) => <img src={src()} alt="" loading="lazy" decoding="async" />}</Show>
    </span>
  );
}

/** Pictures in the strip of an upload line; "+n" counts the rest. */
const STRIP = 3;

function NewsRow(props: { item: StartNews; t: StartMessages; time: string }) {
  const who = () =>
    props.item.actor.kind === "visitor"
      ? props.t.visitor
      : props.item.actor.kind === "user"
        ? (props.item.actor.name ?? props.t.someone)
        : props.t.system;
  const upload = props.item.upload;
  const words = upload
    ? [
        props.t.uploadedMany({ count: upload.files.length, photos: upload.files.every((file) => previewSource(file) === "image") }),
        props.t.uploadedManyAfter,
      ]
    : [props.t.did(props.item.action), props.t.didAfter(props.item.action)];
  const pictures = upload?.files.flatMap((file) => {
    const src = pictureOf(upload.baseId, file, "small");
    return src ? [{ file, src }] : [];
  });
  const rest = upload && pictures ? upload.files.length - Math.min(pictures.length, STRIP) : 0;
  return (
    <li class="fz-news" data-v2="Row">
      <Show
        when={props.item.actor.kind === "user"}
        fallback={
          <span class="fz-sys">
            <Icon name={props.item.actor.kind === "visitor" ? "world" : "folders"} />
          </span>
        }
      >
        <Avatar name={who()} decorative />
      </Show>
      <span class="fz-say">
        <b>{who()}</b> {words[0]}{" "}
        <Show when={props.item.target} fallback={<span>{props.item.name}</span>}>
          {(target) => (
            <a class="fz-ref" href={entryHref(target().baseId, { path: target().path, directory: props.item.directory })}>
              {props.item.name}
            </a>
          )}
        </Show>
        <Show when={words[1]}>{(after) => <> {after()}</>}</Show>
        <Show when={pictures && pictures.length > 0}>
          <span class="fz-strip">
            <For each={pictures!.slice(0, STRIP)}>
              {(picture) => (
                <a
                  class="fz-pic"
                  href={entryHref(upload!.baseId, picture.file)}
                  aria-label={picture.file.name}
                  style={{ "--c": entrySign(picture.file).color }}
                >
                  <Icon name={entrySign(picture.file).icon} />
                  <img src={picture.src} alt="" loading="lazy" decoding="async" />
                </a>
              )}
            </For>
            <Show when={rest > 0}>
              <span class="fz-pic fz-rest" role="img" aria-label={props.t.morePictures(rest)}>
                {`+${rest}`}
              </span>
            </Show>
          </span>
        </Show>
      </span>
      <time class="fz-time" datetime={props.item.time}>
        {props.time}
      </time>
    </li>
  );
}
