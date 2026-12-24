import { Link } from "@k2b/ssr/nav";
import { StatusBadge } from "@k2b/ui";
import { For, Match, Show, Switch } from "solid-js";
import type { HistoryEnvironment, MetaPart, Part } from "./history-actions";

/* ------------------------------------------------------------------ shared row parts */

type Navigate = HistoryEnvironment["onNavigate"];

/** A breadcrumb inside a sentence; segments with an address open that folder. */
function PlacePath(props: { segments: readonly string[]; hrefs?: readonly (string | null)[]; onNavigate?: Navigate }) {
  return (
    <span class="filesv2-history-path">
      <For each={props.segments}>
        {(segment, index) => (
          <>
            <Show when={index() > 0}>
              <span class="filesv2-history-path__sep"> › </span>
            </Show>
            <Show when={props.hrefs?.[index()]} fallback={segment}>
              {(href) => (
                <Link class="filesv2-history-target" href={href()} onNavigate={props.onNavigate}>
                  {segment}
                </Link>
              )}
            </Show>
          </>
        )}
      </For>
    </span>
  );
}

/** Names are strong; a current item is a link, a vanished one says so quietly. Compact rows set actors in regular weight. */
export function Sentence(props: { parts: readonly Part[]; compact?: boolean; onNavigate?: Navigate }) {
  return (
    <For each={props.parts}>
      {(part) => (
        <Switch fallback={part.kind === "text" ? part.text : null}>
          <Match when={part.kind === "actor" && part}>
            {(actor) => (props.compact ? <span class="filesv2-history-actor">{actor().text}</span> : <strong>{actor().text}</strong>)}
          </Match>
          <Match when={part.kind === "name" && part}>
            {(item) => (
              <>
                <Show when={item().href} fallback={<strong>{item().text}</strong>}>
                  {(href) => (
                    <Link class="filesv2-history-target filesv2-history-target--name" href={href()} onNavigate={props.onNavigate}>
                      {item().text}
                    </Link>
                  )}
                </Show>
                <Show when={item().hint}>{(hint) => <span class="filesv2-history-hint"> ({hint()})</span>}</Show>
              </>
            )}
          </Match>
          <Match when={part.kind === "place" && part}>
            {(place) => <PlacePath segments={place().segments} hrefs={place().hrefs} onNavigate={props.onNavigate} />}
          </Match>
        </Switch>
      )}
    </For>
  );
}

type StatusPart = Extract<MetaPart, { kind: "status" }>;

const Status = (props: { of: StatusPart }) => (
  <StatusBadge class="filesv2-history-row__status" tone={props.of.tone} icon={props.of.icon} label={props.of.label} />
);

/** How an unfinished change stands, right behind its sentence. */
export const HistoryStatus = (props: { status: StatusPart }) => (
  <>
    {" "}
    <span class="filesv2-history-row__standing">
      <Status of={props.status} />
    </span>
  </>
);

function MetaDot() {
  return (
    <span class="filesv2-history-row__dot" aria-hidden="true">
      {"\u2060·\u2060"}
    </span>
  );
}

/**
 * Quiet facts joined by dots. The line flows as text: a dot touches its neighbours without a break opportunity, so a
 * wrap happens inside a fact and never leaves a dot at the start or end of a line.
 */
export function MetaLine(props: { parts: readonly MetaPart[] }) {
  const followingTime = (index: number) => {
    const next = props.parts[index + 1];
    return next?.kind === "time" ? next : undefined;
  };
  return (
    <p class="filesv2-history-row__meta">
      <For each={props.parts}>
        {(part, index) => (
          <Show when={!(part.kind === "time" && props.parts[index() - 1]?.kind === "status")}>
            <Show when={index() > 0 && props.parts[index() - 1]?.kind !== "status"}>
              <MetaDot />
            </Show>
            <Switch>
              <Match when={part.kind === "status" && part}>
                {(status) => (
                  // A badge is a box; group it with its time so WebKit cannot strand their separator.
                  <span class="filesv2-history-row__lead">
                    <Status of={status()} />
                    <Show when={followingTime(index())}>
                      {(time) => (
                        <>
                          <MetaDot />
                          <time datetime={time().iso}>{time().text}</time>
                        </>
                      )}
                    </Show>
                  </span>
                )}
              </Match>
              <Match when={part.kind === "time" && part}>{(time) => <time datetime={time().iso}>{time().text}</time>}</Match>
              <Match when={part.kind === "link" && part}>
                {(link) => (
                  <a class="filesv2-history-link" href={link().href}>
                    {link().label}
                  </a>
                )}
              </Match>
              <Match when={(part.kind === "text" || part.kind === "via") && part}>{(item) => <span>{item().text}</span>}</Match>
            </Switch>
          </Show>
        )}
      </For>
    </p>
  );
}
