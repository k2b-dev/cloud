import { type DateContext, dates } from "@k2b/stdlib";
import { personColor, useLocale } from "@k2b/ui";
import { Button, Canvas, Failed, Popover, VirtualList } from "@k2b/ui/v2";
import { createEffect, createSignal, Index, on, onCleanup, onMount, Show } from "solid-js";
import type { NotebookActivityActor } from "../../../../lib/activity-actions";
import { describeNoteActivityEntry } from "../../../activity-messages";
import { dayAndTime, shortWhen } from "../../../lib/short-when";
import { buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { takeHeadPresses } from "../editor/early-input";
import type { NoteHeadStore } from "./head-store";

/** Activity rows before "n more": enough to see what happened lately. */
const NEWEST_ACTIVITY = 4;
/** Words read per minute for the reading time. */
const WORDS_PER_MINUTE = 200;

type Props = {
  head: NoteHeadStore;
  /** Where the line stands: the note's surface, whose text is drawn anew while the page lives. */
  surface: () => HTMLElement | undefined;
  currentUserId: string;
  dateConfig: DateContext;
  /** Offers the version history, which the server opens for no one else. */
  canWrite: boolean;
};

const Face = (props: { actor: Pick<NotebookActivityActor, "kind" | "id" | "displayName" | "avatarHash"> | null; name: string }) => (
  <Show
    when={props.actor?.kind === "user" && props.actor.id && props.actor.avatarHash ? props.actor : undefined}
    fallback={
      <span class="nb-title-face" aria-hidden="true" style={{ background: personColor(props.name) }}>
        {Array.from(props.name)[0]?.toUpperCase()}
      </span>
    }
  >
    {(actor) => (
      <img
        class="nb-title-face"
        alt=""
        src={`/api/accounts/users/${encodeURIComponent(actor().id!)}/avatar?rev=${encodeURIComponent(actor().avatarHash!)}`}
      />
    )}
  </Show>
);

/** Who changed the note last: its newest versions and activity, when it was created, and its length. */
const ChangePanel = (props: Props) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [all, setAll] = createSignal(false);
  const activity = props.head.activity;
  const name = (actor: NotebookActivityActor | null) =>
    !actor || actor.kind === "system"
      ? t().automatic
      : actor.kind === "user" && actor.id === props.currentUserId
        ? t().you
        : actor.displayName;
  const rows = () => (all() ? activity.items() : activity.items().slice(0, NEWEST_ACTIVITY));
  const hidden = () => activity.items().length - rows().length;
  const nothing = () => activity.loaded() && !activity.failed() && !activity.hasMore() && rows().length === 0;
  const minutes = () => Math.max(1, Math.round(props.head.words() / WORDS_PER_MINUTE));
  const versions = () => (props.canWrite ? props.head.versions.shown() : null);
  return (
    <>
      <Show when={versions()?.items.length ? versions() : null}>
        {(shown) => (
          <section aria-labelledby="nb-panel-versions">
            <h3 id="nb-panel-versions">
              {t().versions}
              <span>{t().versionCount({ count: shown().total })}</span>
            </h3>
            <ul>
              {/* The panel reads them anew when it opens, with the focus on the first: a row stays the same element, or the
                  focus would fall out of the panel. */}
              <Index each={shown().items}>
                {(version) => {
                  const by = () => version().contributors[0] ?? null;
                  const names = () =>
                    version()
                      .contributors.map((person) => name(person))
                      .join(", ") || t().automatic;
                  return (
                    <li>
                      <a class="nb-event" href={buildVersionsUrl(props.head.notebookId, props.head.noteId(), version().id)}>
                        <Face actor={by()} name={by()?.displayName ?? names()} />
                        <span class="nb-nm">{names()}</span>
                        <time dateTime={version().createdAt}>{dayAndTime(version().createdAt, props.dateConfig)}</time>
                      </a>
                    </li>
                  );
                }}
              </Index>
            </ul>
          </section>
        )}
      </Show>
      <Show when={props.canWrite}>
        <a class="nb-panel-all" href={buildVersionsUrl(props.head.notebookId, props.head.noteId())}>
          <i class="ti ti-history" aria-hidden="true" />
          {t().allVersions}
        </a>
      </Show>
      <Show when={!nothing()}>
        <section aria-labelledby="nb-panel-activity" aria-busy={activity.loading()}>
          <h3 id="nb-panel-activity">{t().activity}</h3>
          <Show when={activity.failed() && !activity.loading() && rows().length === 0}>
            <Failed text={t().activityNotLoaded} onRetry={activity.retry} />
          </Show>
          <Show when={rows().length > 0}>
            {/* Opened, the list loads its older pages at its end. */}
            <VirtualList
              items={rows()}
              rowKey={(item) => item.id}
              label={t().activity}
              rowHeight={32}
              paging={all() ? activity : undefined}
              row={(item) => (
                <div class="nb-event">
                  <Face actor={item().actor} name={item().actor.displayName} />
                  <span class="nb-nm">
                    <b>{name(item().actor)}</b> · {describeNoteActivityEntry(item().action, locale())}
                    {item().occurrenceCount > 1 ? ` ${t().times({ count: item().occurrenceCount })}` : ""}
                  </span>
                  <time dateTime={item().lastOccurredAt}>{shortWhen(item().lastOccurredAt, props.dateConfig)}</time>
                </div>
              )}
            />
          </Show>
          <Show when={activity.failed() && activity.read() === "fresh" && !activity.loading() && rows().length > 0}>
            <p class="nb-panel-failed" role="alert">
              {t().activityLoadShort}
              <Button variant="text" icon="refresh" onClick={activity.retry}>
                {t().reload}
              </Button>
            </p>
          </Show>
          <Show when={all() || hidden() > 0 || (activity.loaded() && activity.hasMore())}>
            <button type="button" class="nb-panel-more" onClick={() => setAll((before) => !before)}>
              {all() ? t().showLess : hidden() > 0 ? t().showMore({ count: hidden() }) : t().showOlder}
            </button>
          </Show>
        </section>
      </Show>
      <p class="nb-panel-foot">
        <span>
          {t().createdOn({
            date: dates.formatDate(props.head.data().createdAt, props.dateConfig),
            name: props.head.data().noteAuthors.createdBy ? name(props.head.data().noteAuthors.createdBy) : null,
          })}
        </span>
        <span>{`${t().words({ count: props.head.words() })} · ${t().readingMinutes({ count: minutes() })}`}</span>
      </p>
    </>
  );
};

/**
 * Answers the buttons under the title: the panel of the last change, and the contents. They are markup of the text
 * (`noteHeadHtml`): the server, the editor and Book draw them, so a press is taken here, at the note's surface, whoever
 * drew the button.
 */
export function HeadPanels(props: Props) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [button, setButton] = createSignal<HTMLElement>();
  const [open, setOpen] = createSignal(false);
  // Another note is open now.
  createEffect(on(props.head.noteId, () => setOpen(false), { defer: true }));

  onMount(() => {
    const surface = props.surface();
    if (!surface) return;
    const contents: Record<string, (value: string) => void> = {
      "data-nb-contents": props.head.toggleContents,
      "data-nb-more": props.head.toggleMore,
      "data-nb-compare": props.head.compareAgain,
      "data-nb-heading": props.head.openHeading,
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>(".nb-head button") : null;
      if (!target) return;
      // Known before the press reaches the button, so its own popover answers this very press.
      if (target.hasAttribute("data-nb-part")) setButton(target);
      for (const [name, answer] of Object.entries(contents)) if (target.hasAttribute(name)) answer(target.getAttribute(name)!);
    };
    surface.addEventListener("click", onClick, true);
    onCleanup(() => surface.removeEventListener("click", onClick, true));
    onCleanup(
      takeHeadPresses(props.head.noteId, ({ name, value }) => {
        const pressed = surface.querySelector<HTMLElement>(`[${name}="${CSS.escape(value)}"]`);
        pressed?.removeAttribute("aria-busy");
        if (!contents[name]) return pressed?.click();
        // As a press beside the panel does.
        setOpen(false);
        contents[name](value);
      }),
    );
    // The text is drawn anew around a panel that is open or about to open, such as when the editor takes over: the new
    // button takes it.
    const redrawn = new MutationObserver(() => {
      if (!button() || button()!.isConnected) return;
      const drawn = surface.querySelector<HTMLElement>("[data-nb-part]");
      if (drawn) setButton(drawn);
    });
    redrawn.observe(surface, { childList: true, subtree: true });
    onCleanup(() => redrawn.disconnect());
  });

  return (
    <Show when={button()}>
      {(trigger) => (
        <Popover
          trigger={trigger()}
          label={t().lastChange}
          width={340}
          open={open()}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) props.head.versions.refresh();
          }}
          content={
            <Canvas label={t().lastChange}>
              <div class="nb-panel">
                <ChangePanel {...props} />
              </div>
            </Canvas>
          }
        />
      )}
    </Show>
  );
}
