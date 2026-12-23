import { refreshCurrentPath } from "@k2b/ssr/nav";
import { startOfDay } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Empty, Failed, Icon, Illustration, Notice, navRail, Pane, Workspace } from "@k2b/ui/v2";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import type { BaseSummary, FileEntry, MarkedEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { useStateMessages } from "../state-messages";
import { filesUrl } from "../urls";
import { entrySign, pictureOf } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { storageIcon } from "../v2/files-places";
import { createQuickAccess } from "../v2/quick-access";
import { type StartMessages, startName, useStartMessages } from "./start-messages";
import { FAVORITES_ROW, type FilesStartProps, type StartRow } from "./start-model";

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

/** Favorites followed by files this person recently opened or changed. */
export default function FilesStart(props: FilesStartProps) {
  const t = useStartMessages();
  const s = useStateMessages();
  const locale = useLocale();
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

  // ── favorites: the star is the one deed; a tile and its folder in the sidebar are one mark and leave together ──
  const quick = createQuickAccess(() => props.quick);
  const placeOfMark = (item: MarkedEntry) => ({ baseId: item.base.id, path: item.entry.path });
  const favorites = () => (props.favorites ?? []).filter((item) => !quick.gone(placeOfMark(item)));
  const shownFavorites = () => (props.allFavorites ? favorites() : favorites().slice(0, FAVORITES_ROW));
  // the server sent one more than the row holds when more exist; removing one keeps the way to all of them
  const moreFavorites = !props.allFavorites && (props.favorites?.length ?? 0) > FAVORITES_ROW;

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

  const retry = () => void refreshCurrentPath();

  return (
    <Workspace
      sidebar={
        <FilesNav bases={props.bases} shareCount={props.shareCount} quick={quick} current={props.allFavorites ? "favorites" : "recent"} />
      }
      collapsible={navRail}
      primary={createAction(props.bases, t().create)}
    >
      <Pane label={startName(t(), props.allFavorites)}>
        <Canvas label={startName(t(), props.allFavorites)}>
          <div class="fz">
            <For each={props.issues}>
              {(issue) => <Notice tone="warn">{issue.area === "freeipa" ? t().freeipaUnavailable : t().cloudUnavailable}</Notice>}
            </For>
            <Show when={props.favorites}>
              {(all) => (
                <Favorites
                  t={t()}
                  items={shownFavorites()}
                  more={moreFavorites}
                  count={props.favoriteCount === null ? null : props.favoriteCount - (all().length - favorites().length)}
                  all={props.allFavorites}
                  label={label}
                  onRemove={(item) => void quick.remove(placeOfMark(item))}
                />
              )}
            </Show>
            <Show when={recentDays().length > 0}>
              {/* own changes come from a read of their own; the opened files stay when it fails */}
              <Show when={props.changesFailed}>
                <div class="fz-quiet">
                  <Failed quiet text={t().changesFailed} onRetry={retry} />
                </div>
              </Show>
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
          </div>
        </Canvas>
        {/* what has nothing to show stands in the middle of the place its rows leave free */}
        <Switch>
          {/* one read brings both lists: when it fails, neither of them looks empty */}
          <Match when={!props.favorites}>
            <Failed title={t().marksFailed} text={s().againText} retryLabel={s().again} onRetry={retry} />
          </Match>
          <Match when={props.recent?.length === 0 && props.changesFailed}>
            <Failed title={t().changesNotLoaded} text={s().againText} retryLabel={s().again} onRetry={retry} />
          </Match>
          <Match when={props.recent?.length === 0}>
            <Empty illustration={<Illustration name="folder" />} text={t().noRecent} />
          </Match>
        </Switch>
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
  onRemove: (item: MarkedEntry) => void;
}): JSX.Element {
  return (
    <section class="fz-group" aria-label={props.t.favorites}>
      <h2 class="fz-gh" data-v2="ListGroup">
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
      <Show
        when={props.items.length > 0}
        fallback={
          <div class="fz-quiet">
            <Empty quiet text={props.t.noFavorites} />
          </div>
        }
      >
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
