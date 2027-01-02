import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { type DateContext, dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Avatar, Button, Canvas, Popover } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { notebookWorkspaceMessages } from "../messages";
import {
  JUMP_TO_PARTICIPANT_EVENT,
  NOTE_SOFT_NAVIGATED_EVENT,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_RETRY_EVENT,
  PRESENCE_STATUS_EVENT,
  type PresenceLocationsEventDetail,
  type PresenceStatusEventDetail,
} from "./detail/events";
import { PageFaces } from "./NotePageFaces";

type Seen = { people: NotebookPresenceParticipant[]; at: string | null };
const NOBODY: Seen = { people: [], at: null };

/** The other people in the open note, where they write, and whether the workspace's connection still tells of them. */
export const createNotePeople = (options: { me: string; noteId: Accessor<string> }) => {
  const [seen, setSeen] = createSignal(NOBODY);
  const [places, setPlaces] = createSignal<PresenceLocationsEventDetail>({});
  // Unknown until the socket reports, so the server's and the browser's first picture are the same.
  const [status, setStatus] = createSignal<PresenceStatusEventDetail["status"]>("connecting");
  const [retrying, setRetrying] = createSignal(false);
  onMount(() => {
    const onPeople = (event: Event) => {
      const people = (event as CustomEvent<NotebookPresenceParticipant[]>).detail;
      // An interrupted connection reports nobody: the people last seen stay, with their time.
      if (Array.isArray(people) && status() === "live") setSeen({ people, at: new Date().toISOString() });
    };
    const onStatus = (event: Event) => {
      const { status: next } = (event as CustomEvent<PresenceStatusEventDetail>).detail;
      // A try after an interruption knows nothing new yet.
      setRetrying(next === "connecting" && status() === "down");
      if (!retrying()) setStatus(next);
    };
    const onPlaces = (event: Event) => setPlaces((event as CustomEvent<PresenceLocationsEventDetail>).detail);
    let shown = options.noteId();
    const onNote = (event: Event) => {
      const { noteId } = (event as CustomEvent<{ noteId: string }>).detail;
      if (noteId === shown) return;
      shown = noteId;
      setSeen(NOBODY);
      setPlaces({});
    };
    window.addEventListener(PRESENCE_STATUS_EVENT, onStatus);
    window.addEventListener(PRESENCE_EVENT, onPeople);
    window.addEventListener(PRESENCE_LOCATIONS_EVENT, onPlaces);
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    onCleanup(() => {
      window.removeEventListener(PRESENCE_STATUS_EVENT, onStatus);
      window.removeEventListener(PRESENCE_EVENT, onPeople);
      window.removeEventListener(PRESENCE_LOCATIONS_EVENT, onPlaces);
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    });
  });
  const others = createMemo(() =>
    seen()
      .people.filter((person) => person.userId !== options.me)
      .map((person) => ({ ...person, place: places()[person.userId] }))
      .sort((a, b) => Number(!!b.place?.writing) - Number(!!a.place?.writing)),
  );
  return { others, status, retrying, seenAt: () => seen().at };
};
export type NotePeople = ReturnType<typeof createNotePeople>;

/**
 * Who is here, in the bar: the faces of the others, and a press on them opens the list. A person who writes leads to the
 * place they write at. While the connection is interrupted it says so, shows who was last seen and offers to try again.
 */
export function PeopleButton(props: {
  people: NotePeople;
  /** The editor knows who writes and where; a note that is only shown does not. */
  knowsPlaces: boolean;
  dateConfig: DateContext;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [button, setButton] = createSignal<HTMLButtonElement>();
  const [open, setOpen] = createSignal(false);
  const others = () => props.people.others();
  const down = () => props.people.status() === "down";
  const faces = () =>
    others().map((person) => ({
      name: person.displayName,
      color: person.color,
      image: cloudAvatarSource(person.userId, person.avatarHash),
    }));
  const label = () => {
    if (down()) return t().hereUnknown;
    const names = others()
      .slice(0, 3)
      .map((person) => person.displayName)
      .join(", ");
    return others().length ? t().hereNowLabel({ names, more: Math.max(0, others().length - 3) }) : t().hereNow;
  };
  const doing = (person: ReturnType<typeof others>[number]) =>
    [
      props.knowsPlaces && !down() ? (person.place?.writing ? t().presenceWriting : t().presenceReading) : "",
      person.place?.headingText ?? "",
      person.peerCount > 1 ? t().tabs({ count: person.peerCount }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const jump = (userId: string) => {
    setOpen(false);
    // The panel gives the focus back to its button first; the place comes after it.
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(JUMP_TO_PARTICIPANT_EVENT, { detail: { userId } })));
  };
  return (
    <Show when={others().length > 0 || down() || open()}>
      <button ref={setButton} type="button" class="nb-people" aria-label={label()} title={label()}>
        <Show
          when={others().length > 0 && !down()}
          fallback={<i class={`ti ${down() ? "ti-users-minus" : "ti-users"}`} aria-hidden="true" />}
        >
          <span class="nb-faces" aria-hidden="true">
            <PageFaces people={faces()} />
          </span>
        </Show>
      </button>
      <Show when={button()}>
        {(trigger) => (
          <Popover
            trigger={trigger()}
            label={t().hereNow}
            open={open()}
            onOpenChange={setOpen}
            content={
              <Canvas label={t().hereNow}>
                <div class="nb-panel nb-panel-people">
                  <Show when={down()}>
                    <p>{t().hereUnknownWhy}</p>
                    <Button
                      icon="refresh"
                      busy={props.people.retrying()}
                      onClick={() => window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT))}
                    >
                      {t().reconnect}
                    </Button>
                    <Show when={others().length > 0 && props.people.seenAt()}>
                      {(at) => <h3>{t().hereLastSeen({ time: dates.formatTime(at(), props.dateConfig) })}</h3>}
                    </Show>
                  </Show>
                  <Show when={!down() && others().length === 0}>
                    <p>{t().presenceAlone}</p>
                  </Show>
                  <ul>
                    <For each={others()}>
                      {(person, index) => {
                        const row = () => (
                          <>
                            <Avatar {...faces()[index()]!} decorative />
                            <span class="nb-who">
                              <span class="nb-nm">{person.displayName}</span>
                              <Show when={doing(person)}>{(words) => <small>{words()}</small>}</Show>
                            </span>
                          </>
                        );
                        return (
                          <li>
                            <Show when={person.place?.writing && !down()} fallback={<span class="nb-person">{row()}</span>}>
                              <button
                                type="button"
                                class="nb-person"
                                title={t().jumpTo({ name: person.displayName })}
                                onClick={() => jump(person.userId)}
                              >
                                {row()}
                              </button>
                            </Show>
                          </li>
                        );
                      }}
                    </For>
                  </ul>
                </div>
              </Canvas>
            }
          />
        )}
      </Show>
    </Show>
  );
}
