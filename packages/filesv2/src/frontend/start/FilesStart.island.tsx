import { startOfDay } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  Empty,
  Failed,
  FileDrop,
  Icon,
  Illustration,
  Loading,
  Notice,
  Pane,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, type JSX, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, FileEntry, MarkedEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { createFilesUploads } from "../files-uploads";
import { loadActivity, loadFavorites, loadRecent } from "../history-api";
import { previewSource } from "../preview-client";
import { UploadSurface } from "../UploadPanel";
import { activityUrl, filesUrl } from "../urls";
import { entrySign, pictureOf } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { personalBase, storageIcon } from "../v2/files-places";
import { type StartMessages, useStartMessages } from "./start-messages";
import { FAVORITES_ROW, type FilesStartProps, type StartNews, type StartRow } from "./start-model";
import { NEWS_LIMIT, recentRows, startOfYesterday, toNewsList } from "./start-rows";

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
/** A file opens beside its folder; a folder opens itself. */
const entryHref = (baseId: string, entry: { path: string; directory: boolean }) =>
  entry.directory ? filesUrl(baseId, entry.path) : filesUrl(baseId, parentOf(entry.path), null, entry.path);
/** "Werkstatt › Küche Lindqvist": the storage and the folder the thing lies in, the levels between them left out. */
const placeOf = (storage: string, path: string) => {
  const folders = parentOf(path).split("/").filter(Boolean);
  return folders.length ? `${storage} › ${folders.at(-1)}` : storage;
};
/** The folder the thing lies in, or its storage at the top. */
const folderOf = (storage: string, path: string) => parentOf(path).split("/").filter(Boolean).at(-1) ?? storage;

/** The day a time belongs to in the person's zone, as `YYYY-MM-DD`. */
const dayOf = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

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

  const [marks, setMarks] = createSignal(props.favorites);
  const [recent, setRecent] = createSignal(props.recent);
  const [news, setNews] = createSignal(props.news);
  const retryFavorites = mutation.create({
    mutation: (_: void, { abortSignal }) => loadFavorites(abortSignal, t().favoritesFailed),
    onSuccess: (items) => setMarks(items),
  });
  const retryRecent = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const [opened, changes] = await Promise.all([
        loadRecent(abortSignal, t().recentFailed),
        loadActivity({ actor: "me" }, abortSignal, t().recentFailed),
      ]);
      return recentRows(opened, changes.items, props.bases);
    },
    onSuccess: (items) => setRecent(items),
  });
  const retryNews = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const from = startOfYesterday(new Date(props.now), props.timeZone).toISOString();
      const page = await loadActivity({ from }, abortSignal, t().newsFailed);
      return toNewsList(
        page.items.filter((entry) => !(entry.actor.kind === "user" && entry.actor.userId === props.self) && entry.state === "done"),
      ).slice(0, NEWS_LIMIT);
    },
    onSuccess: (items) => setNews(items),
  });
  const home = personalBase(props.bases);
  const uploads = createFilesUploads();
  const firstVisit = () => !!home && !props.issues.length && marks()?.length === 0 && recent()?.length === 0 && news()?.length === 0;
  // ── favorites: the star is the one deed; a removed tile leaves at once and comes back when the server refuses ──
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(new Set());
  const favoriteKey = (item: MarkedEntry) => `${item.base.id}\u0000${item.entry.path}`;
  const unfavorite = mutation.keyed((_key: string) => ({
    mutation: async (item: MarkedEntry, { abortSignal }) => {
      const response = await apiClient.bases[":baseId"].favorite.$post(
        { param: { baseId: item.base.id }, json: { path: item.entry.path, favorite: false } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().favoriteFailed);
      return response.json();
    },
    onSuccess: () => toast(t().favoriteRemoved),
  }));
  const removeFavorite = async (item: MarkedEntry, button: HTMLElement) => {
    const tile = button.closest("li");
    const sibling = tile?.nextElementSibling;
    const next = sibling && sibling.getClientRects().length ? sibling : tile?.previousElementSibling;
    const focus = next?.querySelector<HTMLButtonElement>("button") ?? tile?.closest("section")?.querySelector("h2");
    const key = favoriteKey(item);
    setRemoved((current) => new Set([...current, key]));
    focus?.focus();
    const outcome = await unfavorite(key).mutate(item);
    if (outcome !== "success") {
      setRemoved((current) => new Set([...current].filter((value) => value !== key)));
      toast(t().favoriteFailed);
    }
  };
  const favorites = () => (marks() ?? []).filter((item) => !removed().has(favoriteKey(item)));
  const shownFavorites = () => (props.allFavorites ? favorites() : favorites().slice(0, FAVORITES_ROW));
  // the server sent one more than the row holds when more exist; removing one keeps the way to all of them
  const moreFavorites = () => !props.allFavorites && (marks()?.length ?? 0) > FAVORITES_ROW;

  // ── recent: by day, newest first ──
  const recentDays = () => {
    const days: { day: string; items: StartRow[] }[] = [];
    for (const item of recent() ?? []) {
      const day = dayOf(item.time, props.timeZone);
      const last = days.at(-1);
      if (last?.day === day) last.items.push(item);
      else days.push({ day, items: [item] });
    }
    return days;
  };

  return (
    <Workspace
      sidebar={<FilesNav bases={props.bases} shareCount={props.shareCount} current="recent" />}
      primary={createAction(props.bases, t().create)}
    >
      <Pane label={t().recent}>
        <Canvas label={t().recent}>
          {/* one drawing with its own column beside it: the column gives way below 1000 px of the page (mockup v4) */}
          <UploadSurface queue={uploads} />
          <div class="fz-page">
            <Show
              when={firstVisit() && home}
              fallback={
                <>
                  <div class="fz">
                    <For each={props.issues}>
                      {(issue) => <Notice tone="warn">{issue.area === "freeipa" ? t().freeipaUnavailable : t().cloudUnavailable}</Notice>}
                    </For>
                    <a class="fz-activity" href={activityUrl({})}>
                      {t().newFromOthers} ›
                    </a>
                    <Show when={news() === null}>
                      <div class="fz-activity">
                        <Show when={!retryNews.loading()} fallback={<Loading />}>
                          <Failed text={t().newsFailed} onRetry={() => void retryNews.mutate()} />
                        </Show>
                      </div>
                    </Show>
                    <Show
                      when={marks()}
                      fallback={
                        <Show when={!retryFavorites.loading()} fallback={<Loading />}>
                          <Failed text={t().favoritesFailed} onRetry={() => void retryFavorites.mutate()} />
                        </Show>
                      }
                    >
                      <Favorites
                        t={t()}
                        items={shownFavorites()}
                        more={moreFavorites()}
                        count={props.favoriteCount === null ? null : props.favoriteCount - removed().size}
                        all={props.allFavorites}
                        label={label}
                        onRemove={removeFavorite}
                      />
                    </Show>
                    <Show
                      when={recent()}
                      fallback={
                        <Show when={!retryRecent.loading()} fallback={<Loading />}>
                          <Failed text={t().recentFailed} onRetry={() => void retryRecent.mutate()} />
                        </Show>
                      }
                    >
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
                    <Show
                      when={news()}
                      fallback={
                        <Show when={!retryNews.loading()} fallback={<Loading />}>
                          <Failed text={t().newsFailed} onRetry={() => void retryNews.mutate()} />
                        </Show>
                      }
                    >
                      {(news) => (
                        <Show when={news().length > 0} fallback={<p class="fz-note">{t().noNews}</p>}>
                          <ul class="fz-feed">
                            <For each={news()}>{(item) => <NewsRow item={item} t={t()} time={time(item.time)} />}</For>
                          </ul>
                        </Show>
                      )}
                    </Show>
                  </aside>
                </>
              }
            >
              {(base) => (
                <div class="fz">
                  <Empty illustration={<Illustration name="folder" />} text={t().empty} />
                  <FileDrop
                    hint={label(base())}
                    onFiles={(files) => {
                      const baseId = base().id;
                      uploads.add(
                        { baseId, root: "", folders: [], policy: "ask", total: files.length },
                        { key: JSON.stringify([baseId, ""]), label: label(base()), href: filesUrl(baseId) },
                        files.map((file) => ({ file, path: file.name })),
                      );
                    }}
                  />
                </div>
              )}
            </Show>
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
  /** How many favorites there are in all; null when only the first row was checked. */
  count: number | null;
  all: boolean;
  label: (base: MarkedEntry["base"]) => string;
  onRemove: (item: MarkedEntry, button: HTMLElement) => void;
}): JSX.Element {
  return (
    <section class="fz-group" aria-label={props.t.favorites}>
      <h2 class="fz-gh" data-v2="ListGroup" tabindex="-1">
        {props.t.favorites}
        <Show when={props.count}>{(count) => <em>{count()}</em>}</Show>
        <Show when={props.more || (props.all && props.items.length > FAVORITES_ROW)}>
          <a href={props.all ? "/app/filesv2" : "/app/filesv2?favorites=all"}>
            {props.all
              ? props.t.showFewerFavorites
              : props.count === null
                ? props.t.showAllFavoritesPlain
                : props.t.showAllFavorites(props.count)}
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
                      onClick={(event) => props.onRemove(item, event.currentTarget)}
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
