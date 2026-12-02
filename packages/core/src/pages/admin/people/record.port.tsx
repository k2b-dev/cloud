// MOCKUP PORT: cloud/core-personen-v2 v3 (approved 02.12.), the open record of a person or a group. The mockup's
// sections and lines nearly 1:1, styled by `styles/people.port.css` under `.pl`; the deeds come in as slots, built with
// @k2b/ui, and the record's head is its `RecordHead`.

import { Icon } from "@k2b/ui/v2";
import { children, type JSX, Show } from "solid-js";

/** One section of a record: its head with a count and a deed, then lines. */
export const Sec = (props: { title: string; count?: string; meta?: string; deed?: JSX.Element; class?: string; children: JSX.Element }) => {
  const deed = children(() => props.deed);
  return (
    <section class="pl-sec" data-port="" data-kind={props.class}>
      <header>
        <div>
          <h2>
            {props.title}
            <Show when={props.count}>{(count) => <em> {count()}</em>}</Show>
          </h2>
          <Show when={props.meta}>{(meta) => <p>{meta()}</p>}</Show>
        </div>
        <Show when={deed()}>
          <span class="pl-sec-end">{deed()}</span>
        </Show>
      </header>
      {props.children}
    </section>
  );
};

/** The lines of a section. */
export const Lines = (props: { children: JSX.Element }) => (
  <ul class="pl-lines" data-port="">
    {props.children}
  </ul>
);

/** What a line says: its sign, its name (the way to it), what it is, and its deed at the end. */
export const LineWords = (props: {
  lead: JSX.Element;
  name: string;
  href?: string;
  meta?: JSX.Element;
  when?: string;
  deed?: JSX.Element;
}) => {
  const deed = children(() => props.deed);
  return (
    <>
      <span class="pl-lead" data-port="">
        {props.lead}
      </span>
      <span class="pl-words" data-port="">
        <Show when={props.href} fallback={<b>{props.name}</b>}>
          {(href) => (
            <b>
              <a class="pl-ref" data-port="" href={href()}>
                {props.name}
              </a>
            </b>
          )}
        </Show>
        <Show when={props.meta}>
          <span>{props.meta}</span>
        </Show>
      </span>
      <span class="pl-line-end" data-port="">
        <Show when={props.when}>{(when) => <span class="pl-seen">{when()}</span>}</Show>
        {deed()}
      </span>
    </>
  );
};

export const Line = (props: Parameters<typeof LineWords>[0]) => (
  <li class="pl-line" data-port="">
    <LineWords {...props} />
  </li>
);

/** What stands first about a record: a problem and what follows from it, or who decides about it; its deed at the end. */
export const RecordNote = (props: { tone: "note" | "warn" | "bad"; icon: string; title: string; text?: string; deed?: JSX.Element }) => {
  const deed = children(() => props.deed);
  return (
    <div class="pl pl-prob" data-port="" data-tone={props.tone}>
      <Icon name={props.icon} />
      <span>
        <b>{props.title}</b>
        <Show when={props.text}>{(text) => <small>{text()}</small>}</Show>
      </span>
      {deed()}
    </div>
  );
};

/** A quiet sentence where a section has no lines. */
export const None = (props: { children: JSX.Element }) => (
  <p class="pl-none" data-port="">
    {props.children}
  </p>
);
