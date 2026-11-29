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

/** A state as dot and word, as in the mockup's facts. */
export const PortState = (props: { tone: "ok" | "warn" | "bad" | "none"; children: JSX.Element }) => (
  <span class="ar-state" data-tone={props.tone}>
    {props.children}
  </span>
);
