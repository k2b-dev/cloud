import type { DateContext } from "@k2b/stdlib";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Avatar, Button, Canvas, type Person, Popover } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { notebookWorkspaceMessages } from "../messages";
import { JUMP_TO_PARTICIPANT_EVENT, PRESENCE_RETRY_EVENT } from "./detail/events";
import type { NotePeople } from "./NotePeople";

/** The list behind the faces in the bar (NotePeople.tsx): who is here and where they write, or that nobody knows right now. */
export function PeoplePanel(props: {
  trigger: HTMLButtonElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: NotePeople;
  /** The others as the bar draws them, in their order. */
  faces: readonly Person[];
  knowsPlaces: boolean;
  dateConfig: DateContext;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const others = () => props.people.others();
  const down = () => props.people.status() === "down";
  const doing = (person: ReturnType<typeof others>[number]) =>
    [
      props.knowsPlaces && !down() ? (person.place?.writing ? t().presenceWriting : t().presenceReading) : "",
      person.place?.headingText ?? "",
      person.peerCount > 1 ? t().tabs({ count: person.peerCount }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const jump = (userId: string) => {
    props.onOpenChange(false);
    // The panel gives the focus back to its button first; the place comes after it.
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(JUMP_TO_PARTICIPANT_EVENT, { detail: { userId } })));
  };
  return (
    <Popover
      trigger={props.trigger}
      label={t().hereNow}
      open={props.open}
      onOpenChange={props.onOpenChange}
      content={
        <Canvas label={t().hereNow}>
          <div class="nb-panel nb-panel-people">
            <Show when={down()}>
              <p>{t().hereUnknownWhy}</p>
              <div class="nb-retry">
                <Button
                  icon="refresh"
                  busy={props.people.retrying()}
                  onClick={() => window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT))}
                >
                  {t().reconnect}
                </Button>
              </div>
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
                      <Avatar {...props.faces[index()]!} decorative />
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
  );
}
