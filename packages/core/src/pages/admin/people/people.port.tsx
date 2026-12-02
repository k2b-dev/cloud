// MOCKUP PORT: cloud/core-personen-v2 v3 (approved 02.12.), screen "Personen". The mockup's markup nearly 1:1, styled by
// `styles/people.port.css` under `.pl`. This module draws only; the deeds, tabs, search and filters come from
// `PeopleScreen.tsx`, built with @k2b/ui, and the rows stand in its VirtualList.

import type { PeopleEntry } from "@k2b/cloud/contracts";
import { Avatar, Mark, Text } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import type { PeopleMessages } from "./messages";
import { type Clock, seenWords, stateWords } from "./words";

/** What every part needs: the page's words, its numbers and the moment they are written for. */
export type PortContext = { t: PeopleMessages; clock: Clock; number: (value: number) => string };

// a group has no colour of its own: its name picks one of the ten the mockup draws, the same on every screen
const GROUP_COLORS = ["#1d4ed8", "#7c3aed", "#0f766e", "#b45309", "#be185d", "#15803d", "#0e7490", "#9a3412", "#4d7c0f", "#4338ca"];
export const groupColor = (name: string) =>
  GROUP_COLORS[[...name].reduce((sum, sign) => sum + sign.charCodeAt(0), 0) % GROUP_COLORS.length]!;
const AGENT_COLOR = "#7c3aed";

/** The picture of an account: a person's face, or an agent's robot with its own picture over it. */
export const Sign = (props: { entry: Pick<PeopleEntry, "id" | "kind" | "name" | "avatarHash"> }) => {
  const image = () =>
    props.entry.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(props.entry.id)}/avatar?rev=${encodeURIComponent(props.entry.avatarHash)}`
      : undefined;
  return (
    <Show when={props.entry.kind === "agent"} fallback={<Avatar name={props.entry.name} image={image()} decorative />}>
      <Mark icon="robot" color={AGENT_COLOR} image={image()} />
    </Show>
  );
};

export const kindWord = (entry: PeopleEntry, t: PeopleMessages) => ({ person: t.person, guest: t.guest, agent: t.agent })[entry.kind];
const extraWords = (entry: PeopleEntry, t: PeopleMessages) =>
  [entry.admin ? t.admin : "", entry.source === "freeipa" ? "FreeIPA" : ""].filter(Boolean);
const groupWords = (entry: PeopleEntry, ctx: PortContext) =>
  entry.groupCount > 1 ? ctx.t.groupCount({ count: ctx.number(entry.groupCount) }) : (entry.group?.name ?? "");

/** The hero: how many accounts need an administrator, and the accounts that end in the next weeks. */
export const Hero = (props: {
  ctx: PortContext;
  /** Null when the figures could not be read. */
  needs: number | null;
  word: string;
  meta: string | null;
  ends: readonly number[] | null;
  endLabel: string;
  action?: JSX.Element;
  /** The phone's own place: under the tabs, scrolling away with the rows. */
  phone?: boolean;
  /** A group's head follows, with its own line. */
  grouped?: boolean;
}) => (
  <div class="pl pl-hero" data-port="" data-phone={props.phone ? "" : undefined} data-grouped={props.grouped ? "" : undefined}>
    <span class="pl-fig">{props.needs === null ? "–" : props.ctx.number(props.needs)}</span>
    <div class="pl-what">
      <b>{props.word}</b>
      <Show when={props.meta}>{(meta) => <small>{meta()}</small>}</Show>
    </div>
    <span class="pl-end" data-bare={props.ends ? undefined : ""}>
      <Show when={props.ends}>
        {(ends) => (
          <span class="pl-strip" role="img" aria-label={`${props.ctx.t.endStrip}: ${ends().reduce((sum, value) => sum + value, 0)}`}>
            <span class="pl-bars">
              <For each={ends()}>
                {(value, day) => <i class={value ? (day() < 14 ? "pl-soon" : "pl-later") : undefined} data-count={Math.min(4, value)} />}
              </For>
            </span>
            <small>
              <span>{props.ctx.t.today}</span>
              <span>
                {props.ctx.t.endSoon({
                  count: ends().reduce((sum, value) => sum + value, 0),
                  text: props.ctx.number(ends().reduce((sum, value) => sum + value, 0)),
                })}
              </span>
              <span>{props.endLabel}</span>
            </small>
          </span>
        )}
      </Show>
      <Show when={props.action}>
        <span class="pl-action">{props.action}</span>
      </Show>
    </span>
  </div>
);

/** The names of the columns; the rows say what they hold in their own words, so the line is only seen. */
export const ColumnHead = (props: { t: PeopleMessages; grouped: boolean }) => (
  <div class="pl" data-port="">
    <div class="pl-cols" data-grouped={props.grouped ? "" : undefined} aria-hidden="true">
      <span>{props.t.name}</span>
      <span class="pl-mail">{props.t.email}</span>
      <span>{props.t.kind}</span>
      <span class="pl-handle">{props.t.handle}</span>
      <span>{props.t.groups}</span>
      <span>{props.t.state}</span>
      <span class="pl-when">{props.t.lastSeen}</span>
    </div>
  </div>
);

/** One account: a line of columns in a wide list, two lines beside an open record and on the phone. */
export const PersonRow = (props: { ctx: PortContext; entry: PeopleEntry; href: string; current?: boolean; last?: boolean }) => {
  const t = () => props.ctx.t;
  const state = () => stateWords(props.entry, t(), props.ctx.clock);
  const groups = () => groupWords(props.entry, props.ctx);
  const single = () => (props.entry.groupCount === 1 ? props.entry.group : null);
  const extra = () => extraWords(props.entry, t());
  return (
    <div class="pl-row" data-port="" data-current={props.current ? "" : undefined} data-last={props.last ? "" : undefined}>
      <span class="pl-name">
        <Sign entry={props.entry} />
        <a class="pl-t" href={props.href} title={props.entry.name} aria-current={props.current ? "page" : undefined}>
          {props.entry.name}
        </a>
      </span>
      <span class="pl-mail pl-cut" title={props.entry.mail ?? undefined}>
        {props.entry.mail ?? <span class="pl-q">–</span>}
      </span>
      <span class="pl-kind pl-cut">
        {kindWord(props.entry, t())}
        <For each={extra()}>{(word) => <span class="pl-q"> · {word}</span>}</For>
      </span>
      <span class="pl-handle pl-cut">{props.entry.handle ?? <span class="pl-q">–</span>}</span>
      <span class="pl-groups pl-cut">
        <Show when={groups()} fallback={<span class="pl-q">–</span>}>
          {/* in the words of a sentence a mark is 20 px, as the mockup draws a group's */}
          <Show when={single()}>
            {(group) => (
              <Text>
                <Mark icon="users-group" color={groupColor(group().name)} />
              </Text>
            )}
          </Show>
          <span class="pl-cut">{groups()}</span>
        </Show>
      </span>
      <span class="pl-meta pl-cut">
        {[kindWord(props.entry, t()), ...extra(), props.entry.need ? "" : groups()].filter(Boolean).join(" · ")}
      </span>
      <span class="pl-state pl-cut">
        <Show when={state()}>
          {(words) => (
            <span class={words().tone === undefined ? "pl-q pl-until" : "pl-st"} data-tone={words().tone}>
              {words().text}
            </span>
          )}
        </Show>
      </span>
      <span class="pl-when">{seenWords(props.entry.lastSeen, t(), props.ctx.clock)}</span>
    </div>
  );
};

/** A place for rows of a result that is on its way, in their exact shape. */
export const RowPlaceholders = (props: { rows: number }) => (
  <div data-port="" aria-hidden="true">
    <For each={Array.from({ length: props.rows })}>
      {() => (
        <div class="pl-row" data-placeholder="">
          <span class="pl-name">
            <span class="pl-ph-sign" />
            <u />
          </span>
          <span class="pl-mail">
            <u />
          </span>
          <span class="pl-kind">
            <u />
          </span>
          <span class="pl-handle">
            <u />
          </span>
          <span class="pl-groups">
            <u />
          </span>
          <span class="pl-meta">
            <u />
          </span>
          <span class="pl-state">
            <u />
          </span>
          <span class="pl-when">
            <u />
          </span>
        </div>
      )}
    </For>
  </div>
);
