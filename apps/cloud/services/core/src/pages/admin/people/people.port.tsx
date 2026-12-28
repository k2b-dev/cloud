// MOCKUP PORT: cloud/core-personen-v2 v3 (approved 02.12.), screen "Personen". The mockup's markup nearly 1:1, styled by
// `styles/people.port.css` under `.pl`. This module draws only; the deeds, tabs, search and filters come from
// `PeopleScreen.tsx`, built with @k2b/ui, and the rows stand in its VirtualList.

import type { PeopleEntry } from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { Avatar, Mark, Text } from "@k2b/ui/v2";
import { children, For, type JSX, Show } from "solid-js";
import type { PeopleMessages } from "./messages";
import { type Clock, seenWords, stateWords } from "./words";

/** What every part needs: the page's words, its numbers and the moment they are written for. */
export type PortContext = { t: PeopleMessages; clock: Clock; number: (value: number) => string };

// a group has no colour of its own: its name picks one of the ten the mockup draws, the same on every screen
const GROUP_COLORS = ["#1d4ed8", "#7c3aed", "#0f766e", "#b45309", "#be185d", "#15803d", "#0e7490", "#9a3412", "#4d7c0f", "#4338ca"];
export const groupColor = (name: string) =>
  GROUP_COLORS[[...name].reduce((sum, sign) => sum + sign.charCodeAt(0), 0) % GROUP_COLORS.length]!;
export const SERVICE_ACCOUNT_COLOR = "#7c3aed";

/** An account's own picture, where it has one. */
export const avatarOf = (entry: Pick<PeopleEntry, "id" | "avatarHash">) =>
  entry.avatarHash ? `/api/accounts/users/${encodeURIComponent(entry.id)}/avatar?rev=${encodeURIComponent(entry.avatarHash)}` : undefined;

/** The picture of an account: a person's face, or a service account's robot with its own picture over it. */
export const Sign = (props: { entry: Pick<PeopleEntry, "id" | "kind" | "name" | "avatarHash"> }) => {
  return (
    <Show
      when={props.entry.kind === "service_account"}
      fallback={<Avatar name={props.entry.name} image={avatarOf(props.entry)} decorative />}
    >
      <Mark icon="robot" color={SERVICE_ACCOUNT_COLOR} image={avatarOf(props.entry)} />
    </Show>
  );
};

export const kindWord = (entry: Pick<PeopleEntry, "kind">, t: PeopleMessages) =>
  ({ person: t.person, guest: t.guest, service_account: t.serviceAccount })[entry.kind];
const extraWords = (entry: PeopleEntry, t: PeopleMessages) =>
  [entry.admin ? t.admin : "", entry.source === "freeipa" ? "FreeIPA" : ""].filter(Boolean);
const groupWords = (entry: PeopleEntry, ctx: PortContext) =>
  entry.groupCount > 1
    ? ctx.t.groupCount({ count: ctx.number(entry.groupCount) })
    : entry.group
      ? groupDisplayName(entry.group, ctx.clock.locale)
      : "";

/** The hero: the one figure that matters, what it counts, and what stands beside it. */
export const Hero = (props: {
  /** Null when it could not be read. */
  figure: string | null;
  word: string;
  meta: string | null;
  /** Beside the figure, such as the strip of ending accounts. */
  beside?: JSX.Element;
  action?: JSX.Element;
  /** The phone's own place: under the tabs, scrolling away with the rows. */
  phone?: boolean;
  /** A group's head follows, with its own line. */
  grouped?: boolean;
}) => {
  // resolved once: a slot is an element, and asking for it twice would make it twice
  const beside = children(() => props.beside);
  const action = children(() => props.action);
  return (
    <div class="pl pl-hero" data-port="" data-phone={props.phone ? "" : undefined} data-grouped={props.grouped ? "" : undefined}>
      <span class="pl-fig">{props.figure ?? "–"}</span>
      <div class="pl-what">
        <b>{props.word}</b>
        <Show when={props.meta}>{(meta) => <small>{meta()}</small>}</Show>
      </div>
      <Show when={beside() || action()}>
        <span class="pl-end" data-bare={beside() ? undefined : ""}>
          {beside()}
          <Show when={action()}>
            <span class="pl-action">{action()}</span>
          </Show>
        </span>
      </Show>
    </div>
  );
};

/** The accounts that end on each of the next days. */
export const EndStrip = (props: { ctx: PortContext; ends: readonly number[]; endLabel: string }) => {
  const sum = () => props.ends.reduce((total, value) => total + value, 0);
  return (
    <span class="pl-strip" data-port="" role="img" aria-label={`${props.ctx.t.endStrip}: ${sum()}`}>
      <span class="pl-bars">
        <For each={props.ends}>
          {(value, day) => <i class={value ? (day() < 14 ? "pl-soon" : "pl-later") : undefined} data-count={Math.min(4, value)} />}
        </For>
      </span>
      <small>
        <span>{props.ctx.t.today}</span>
        <span>{props.ctx.t.endSoon({ count: sum(), text: props.ctx.number(sum()) })}</span>
        <span>{props.endLabel}</span>
      </small>
    </span>
  );
};

/** The names of the columns; the rows say what they hold in their own words, so the line is only seen. */
export const ColumnHead = (props: { t: PeopleMessages; grouped: boolean }) => (
  <div class="pl" data-port="">
    <div class="pl-cols" data-grouped={props.grouped ? "" : undefined} aria-hidden="true">
      <span>{props.t.name}</span>
      <span class="pl-mail">{props.t.email}</span>
      <span>{props.t.kind}</span>
      <span class="pl-handle">{props.t.handle}</span>
      <span class="pl-groups">{props.t.groups}</span>
      <span>{props.t.state}</span>
      <span class="pl-when">{props.t.lastSeen}</span>
    </div>
  </div>
);

/** The name a row leads with; it opens the thing from anywhere on its row. */
export const RowName = (props: { name: string; href?: string; current?: boolean }) => (
  <Show
    when={props.href}
    fallback={
      <span class="pl-t" data-port="" title={props.name}>
        {props.name}
      </span>
    }
  >
    {(href) => (
      <a class="pl-t" data-port="" href={href()} title={props.name} aria-current={props.current ? "page" : undefined}>
        {props.name}
      </a>
    )}
  </Show>
);

/** One account: a line of columns in a wide list, two lines beside an open record and on the phone. */
export const PersonRow = (props: { ctx: PortContext; entry: PeopleEntry; href?: string; current?: boolean; last?: boolean }) => {
  const t = () => props.ctx.t;
  const state = () => stateWords(props.entry, t(), props.ctx.clock);
  const groups = () => groupWords(props.entry, props.ctx);
  const single = () => (props.entry.groupCount === 1 ? props.entry.group : null);
  const extra = () => extraWords(props.entry, t());
  return (
    <div class="pl-row" data-port="" data-current={props.current ? "" : undefined} data-last={props.last ? "" : undefined}>
      <span class="pl-name">
        <Sign entry={props.entry} />
        <RowName name={props.entry.name} href={props.href} current={props.current} />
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
