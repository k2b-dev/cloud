import { useLocale } from "@k2b/ui";
import { Bar, Button } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { useSpaceMessages } from "../../messages";
import type { SpacesDetailPosition } from "../workspace/workspace-events";

/**
 * The open item's head, ported from the approved mockup v6 (frame "task", `.dbar` and `.dhead`; styles in
 * item.port.css): on the Space's tint its bar – ↑ and ↓ through the rows of the view, where the item stands ("4 of 12"),
 * then its deeds and the close × – and under it the kind's mark, the name, one quiet line and the key facts. The
 * importer renders it inside the open item's Canvas.
 */
// switch to RecordHead bar slot when #4650 + UP's bar land
export default function ItemHead(props: {
  /** The Space's colour as a hex colour, the head's tint; none takes the app's. */
  color: string | undefined;
  /** The kind's symbol: an event's calendar or a task's check. */
  icon: string;
  title: string;
  /** The quiet line under the name: kind · Space · state, and the way to the series. */
  meta: JSX.Element;
  /** The deeds at the bar's end: the claim, Mark complete, the item's menu and the close ×. */
  actions: JSX.Element;
  /** The step through the rows of the view; none where the view does not step (the calendar). */
  step?: { position: SpacesDetailPosition | null; go: (direction: 1 | -1) => void };
  /** The key facts under the name: when, who and the status. */
  children: JSX.Element;
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  return (
    <header class="it-dhead" data-port="" style={{ "--it-c": props.color }}>
      {/* the Bar brings its own edge padding: its row spans the head's width, so its controls stand on the name's edge */}
      <div class="it-barrow">
        {/* a plain v2 Bar on the tint (UP, 29.11.): it sizes its buttons and menus and folds what has no room into "…" */}
        <Bar
          start={
            <Show when={props.step}>
              {(step) => (
                <span class="it-step">
                  {/* the arrow that leads nowhere is off; until the view answered (the server's page) both lead on */}
                  <Button
                    icon="chevron-up"
                    label={t.previousTask}
                    disabled={step().position?.position === 1}
                    onClick={() => step().go(-1)}
                  />
                  <Button
                    icon="chevron-down"
                    label={t.nextTask}
                    disabled={step().position !== null && step().position?.position === step().position?.count}
                    onClick={() => step().go(1)}
                  />
                  {/* always in place, empty while no one knows it yet, so it keeps its width and nothing moves */}
                  <span class="it-pos">
                    <Show when={step().position}>
                      {(position) => t.stepPosition({ position: number(position().position), count: number(position().count) })}
                    </Show>
                  </span>
                </span>
              )}
            </Show>
          }
          end={props.actions}
        />
      </div>
      <div class="it-top">
        <span class="it-mark">
          <i class={`ti ti-${props.icon}`} aria-hidden="true" />
        </span>
        <div>
          <h2 class="it-h1" tabIndex={-1}>
            {props.title}
          </h2>
          <p class="it-ometa">{props.meta}</p>
        </div>
      </div>
      {props.children}
    </header>
  );
}
