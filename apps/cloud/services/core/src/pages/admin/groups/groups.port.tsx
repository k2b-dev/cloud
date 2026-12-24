// MOCKUP PORT: cloud/core-personen-v2 v3 (approved 02.12.), screen "Gruppen". The mockup's markup nearly 1:1, styled by
// `styles/people.port.css` under `.pl`, which it shares with Personen. This module draws only.

import type { Administrators, GroupDirectoryEntry } from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { Avatar, Mark } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { groupColor, RowName } from "../people/people.port";
import type { GroupsMessages } from "./messages";

export type GroupsContext = {
  t: GroupsMessages;
  locale: string;
  number: (value: number) => string;
  /** The apps that groups open, by id. */
  apps: Readonly<Record<string, { name: string }>>;
};

export const GroupSign = (props: { name: string }) => <Mark icon="users-group" color={groupColor(props.name)} />;

/** The faces and names of who administers this Cloud; the way to the filtered list of people. */
export const AdministratorFaces = (props: { administrators: Administrators; t: GroupsMessages; href: string }) => {
  const few = () => props.administrators.total <= props.administrators.first.length;
  return (
    <a class="pl-admins" data-port="" href={props.href}>
      <Show when={few()}>
        {/* the names stand beside the faces */}
        <span aria-hidden="true">
          <Avatar.Stack
            people={props.administrators.first.map((person) => ({
              name: person.name,
              image: person.avatarHash
                ? `/api/accounts/users/${encodeURIComponent(person.id)}/avatar?rev=${encodeURIComponent(person.avatarHash)}`
                : undefined,
            }))}
            max={4}
          />
        </span>
        <span class="pl-cut">{props.administrators.first.map((person) => person.name).join(", ")}</span>
      </Show>
      <Show when={!few()}>
        <span>{props.t.showAdministrators}</span>
      </Show>
      <span class="pl-q" aria-hidden="true">
        ›
      </span>
    </a>
  );
};

const State = (props: { text: string }) => (
  <span class="pl-st" data-port="" data-tone="warn">
    {props.text}
  </span>
);

export const GroupColumnHead = (props: { t: GroupsMessages; grouped: boolean; opens: boolean }) => (
  <div class="pl" data-port="">
    <div class="pl-cols pl-gcols" data-grouped={props.grouped ? "" : undefined} aria-hidden="true">
      <span>{props.t.name}</span>
      <span class="pl-about">{props.t.purpose}</span>
      <span>{props.t.members}</span>
      <span>{props.t.inside}</span>
      <span>{props.t.managers}</span>
      <span>{props.opens ? props.t.opens : ""}</span>
    </div>
  </div>
);

/** One group: a line of columns in a wide list, two lines beside an open record and on the phone. */
export const GroupRow = (props: {
  ctx: GroupsContext;
  entry: GroupDirectoryEntry;
  opens: boolean;
  href?: string;
  current?: boolean;
  last?: boolean;
}) => {
  const t = () => props.ctx.t;
  const core = () => props.entry.source === "core";
  const name = () => groupDisplayName(props.entry, props.ctx.locale);
  const inside = () =>
    props.entry.inside.count > 1
      ? t().groupCount({ count: props.entry.inside.count, text: props.ctx.number(props.entry.inside.count) })
      : props.entry.inside.first === null
        ? null
        : groupDisplayName({ name: props.entry.inside.first, label: props.entry.inside.label }, props.ctx.locale);
  const managers = () =>
    props.entry.managers.count > 1
      ? t().peopleCount({ text: props.ctx.number(props.entry.managers.count) })
      : (props.entry.managers.label ?? props.entry.managers.first);
  const apps = () => {
    const [only] = props.entry.apps;
    return props.entry.apps.length > 1
      ? t().appCount({ text: props.ctx.number(props.entry.apps.length) })
      : only
        ? (props.ctx.apps[only]?.name ?? only)
        : null;
  };
  const dash = () => <span class="pl-q">–</span>;
  const elsewhere = () => <span class="pl-q">{t().inFreeIpa}</span>;
  return (
    <div class="pl-row pl-gcols" data-port="" data-current={props.current ? "" : undefined} data-last={props.last ? "" : undefined}>
      <span class="pl-name">
        <GroupSign name={props.entry.name} />
        <RowName name={name()} href={props.href} current={props.current} />
      </span>
      <span class="pl-about pl-cut" title={props.entry.description ?? undefined}>
        {props.entry.description ?? dash()}
      </span>
      <span class="pl-wide">
        <Show when={props.entry.members > 0} fallback={<State text={t().nobody} />}>
          {props.ctx.number(props.entry.members)}
        </Show>
      </span>
      <span class="pl-wide pl-cut">
        <Show when={core()} fallback={elsewhere()}>
          {inside() ?? dash()}
        </Show>
      </span>
      <span class="pl-wide pl-cut">
        <Show when={core()} fallback={elsewhere()}>
          <Show when={managers()} fallback={<State text={t().nobody} />}>
            {managers()}
          </Show>
        </Show>
      </span>
      <span class="pl-wide pl-cut">
        <Show when={props.opens}>{apps() ?? dash()}</Show>
      </span>
      <span class="pl-meta pl-cut">{props.entry.description ?? ""}</span>
      <span class="pl-state pl-narrow">
        <Show
          when={props.entry.members === 0}
          fallback={
            <Show when={core() && props.entry.managers.count === 0}>
              <State text={t().noManager} />
            </Show>
          }
        >
          <State text={t().nobody} />
        </Show>
      </span>
      <span class="pl-when pl-narrow">{props.entry.members > 0 ? props.ctx.number(props.entry.members) : ""}</span>
    </div>
  );
};

export const GroupPlaceholders = (props: { rows: number }) => (
  <div data-port="" aria-hidden="true">
    <For each={Array.from({ length: props.rows })}>
      {() => (
        <div class="pl-row pl-gcols" data-placeholder="">
          <span class="pl-name">
            <span class="pl-ph-sign" />
            <u />
          </span>
          <span class="pl-about">
            <u />
          </span>
          <span class="pl-wide">
            <u />
          </span>
          <span class="pl-wide">
            <u />
          </span>
          <span class="pl-wide">
            <u />
          </span>
          <span class="pl-wide">
            <u />
          </span>
          <span class="pl-meta">
            <u />
          </span>
          <span class="pl-state pl-narrow" />
          <span class="pl-when pl-narrow">
            <u />
          </span>
        </div>
      )}
    </For>
  </div>
);
