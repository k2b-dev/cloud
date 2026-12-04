import { For, type JSX, Show } from "solid-js";

/**
 * The head of an account record, ported from the approved mockup (accounts-v2-mockup v4, screen 1; styles in
 * record.port.css): the sign, the name and one meta line, the actions at the end, the facts under the name, the one
 * problem, and the record's tabs as the head's last row. A screen places it inside its `Canvas`; this file draws only
 * markup and takes the v2 parts (face, actions) from the screen.
 */
export type PortFact = { label: string; value: JSX.Element };
export type PortTab = { label: string; icon: string; count?: string; href: string; current: boolean };

export const RecordPortHead = (props: {
  /** The face: a v2 `Avatar` for a person or agent, a v2 `Mark` for a thing. */
  face: JSX.Element;
  name: string;
  meta: JSX.Element;
  actions?: JSX.Element;
  facts: readonly PortFact[];
  problem?: { text: JSX.Element; tone: "warn" | "bad" };
  tabs?: { label: string; items: readonly PortTab[] };
}) => (
  <header class="ar-head">
    <div class="ar-top">
      <span class="ar-face">{props.face}</span>
      <div class="ar-title">
        <h1 title={props.name}>{props.name}</h1>
        <p class="ar-meta">{props.meta}</p>
      </div>
      <Show when={props.actions}>
        <div class="ar-acts">{props.actions}</div>
      </Show>
    </div>
    <Show when={props.facts.length > 0}>
      <dl class="ar-facts">
        <For each={props.facts}>
          {(fact) => (
            <div>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          )}
        </For>
      </dl>
    </Show>
    <Show when={props.problem}>
      {(problem) => (
        <p class="ar-problem" data-tone={problem().tone}>
          <i class={problem().tone === "bad" ? "ti ti-alert-circle" : "ti ti-alert-triangle"} aria-hidden="true" />
          <span>{problem().text}</span>
        </p>
      )}
    </Show>
    <Show when={props.tabs}>
      {(tabs) => (
        <nav class="ar-tabs" aria-label={tabs().label}>
          <For each={tabs().items}>
            {(tab) => (
              <a href={tab.href} aria-current={tab.current ? "page" : undefined}>
                <i class={`ti ti-${tab.icon}`} aria-hidden="true" />
                {tab.label}
                <Show when={tab.count}>
                  <em>{tab.count}</em>
                </Show>
              </a>
            )}
          </For>
        </nav>
      )}
    </Show>
  </header>
);

/**
 * A section of the record's body as the mockup draws it: the title with its deeds at the end, then label-left rows
 * (mono where a value is read sign by sign), then whatever the section adds (notices, an edit form, a link on).
 */
export const RecordPortSection = (props: {
  id: string;
  title: string;
  /** The deeds at the title's end, as v2 buttons from the screen. */
  actions?: JSX.Element;
  rows?: readonly { label: string; value: string; mono?: boolean }[];
  children?: JSX.Element;
}) => (
  <section class="ar-sec" aria-labelledby={props.id}>
    <h3 id={props.id}>
      {props.title}
      <Show when={props.actions}>
        <span class="ar-act">{props.actions}</span>
      </Show>
    </h3>
    <Show when={props.rows?.length}>
      <dl class="ar-kv">
        <For each={props.rows}>
          {(row) => (
            <>
              <dt>{row.label}</dt>
              <dd>
                <span classList={{ "ar-mono": row.mono }}>{row.value}</span>
              </dd>
            </>
          )}
        </For>
      </dl>
    </Show>
    {props.children}
  </section>
);

/** A quiet line in a ported section, such as why a section has nothing to show. */
export const PortQuiet = (props: { children: JSX.Element }) => <p class="ar-empty">{props.children}</p>;

/** A link on at the end of a ported section ("Alle Gruppen ›"). */
export const PortMore = (props: { href: string; children: JSX.Element }) => (
  <a class="ar-all" href={props.href}>
    {props.children} ›
  </a>
);

/** A state as dot and word, as in the mockup's facts. */
export const PortState = (props: { tone: "ok" | "warn" | "bad" | "none"; children: JSX.Element }) => (
  <span class="ar-state" data-tone={props.tone}>
    {props.children}
  </span>
);
