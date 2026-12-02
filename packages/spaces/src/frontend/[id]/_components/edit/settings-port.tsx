import { For, type JSX, Show } from "solid-js";

/*
 * MOCKUP PORT (cloud-dev/spaces-v2-mockup v6, frame "settings"): the settings' markup as the mockup draws it, styled
 * by `styles/settings.port.css` (scope `.sp-set`). This module imports nothing from @k2b/ui/v2: it only lays out; the
 * controls, menus and dialogs inside come from the library through the sections that use it. The screen places it
 * inside its `Canvas`. Each root carries `data-port`: the v2 measurement and rows treat what is inside as ported markup.
 */

/** A hex colour for a style, or nothing (a stored colour reaches a style only as a hex colour, #4367). */
const hex = (value: string | null | undefined) => (value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined);

export type PortTab = { id: string; label: string; href: string; current: boolean; onOpen: () => void };

/** The settings' one head row: the Space's mark, the page's name and its tabs as links (the address keeps the tab). */
export function PortHead(props: { title: string; color: string; icon: string; label: string; tabs: PortTab[] }) {
  return (
    <div class="sp-set" data-port="" style={{ "--sp-c": hex(props.color) }}>
      <div class="sp-shead1">
        <span class="sp-ttl">
          <span class="sp-mark sp-m24" aria-hidden="true">
            <i class={`ti ti-${props.icon}`} />
          </span>
          <h1>{props.title}</h1>
        </span>
        <nav class="sp-tabs" aria-label={props.label}>
          <For each={props.tabs}>
            {(tab) => (
              <a
                href={tab.href}
                aria-current={tab.current ? "page" : undefined}
                classList={{ "sp-on": tab.current }}
                onClick={(event) => {
                  // a plain click opens the tab in place; a new tab or window keeps the browser's own way
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  tab.onOpen();
                }}
              >
                {tab.label}
              </a>
            )}
          </For>
        </nav>
      </div>
    </div>
  );
}

/** The settings' body: its sections one under the other, each its name beside its content. */
export function PortBody(props: { color: string; children: JSX.Element }) {
  return (
    <div class="sp-set" data-port="" style={{ "--sp-c": hex(props.color) }}>
      <div class="sp-body">{props.children}</div>
    </div>
  );
}

/**
 * One section: its name (with a count), a sentence and its one deed on the left, its content on the right; on the
 * phone the content goes under them. The `id` is its address (`#tags`).
 */
export function PortSection(props: {
  id?: string;
  title: string;
  count?: number;
  description?: string;
  danger?: boolean;
  action?: JSX.Element;
  children: JSX.Element;
}) {
  const heading = `sp-sec-${props.id ?? props.title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section id={props.id} class="sp-sec" classList={{ "sp-danger": props.danger }} aria-labelledby={heading}>
      <div class="sp-shead">
        <div class="sp-tt">
          <h2 id={heading}>
            {props.title}
            <Show when={props.count !== undefined}>
              <em>{props.count}</em>
            </Show>
          </h2>
          <Show when={props.description}>
            <p class="sp-desc">{props.description}</p>
          </Show>
        </div>
        <Show when={props.action}>
          <span class="sp-act">{props.action}</span>
        </Show>
      </div>
      <div class="sp-content">{props.children}</div>
    </section>
  );
}

/**
 * One setting: its name and a quiet hint on the left, the value in a column of 340 px on the right; on the phone the
 * value goes under them. `note` stands under the value (an error, what it was before a change), `deeds` under both; each
 * starts on the value's column and keeps its own width.
 */
export function PortRow(props: { label: string; hint?: string; note?: JSX.Element; deeds?: JSX.Element; children: JSX.Element }) {
  return (
    <div class="sp-setrow">
      <div class="sp-l">
        <b>{props.label}</b>
        <Show when={props.hint}>
          <span>{props.hint}</span>
        </Show>
      </div>
      <div class="sp-ctl">
        {props.children}
        <div class="sp-under">{props.note}</div>
        <div class="sp-under sp-deeds">{props.deeds}</div>
      </div>
    </div>
  );
}

/** A quiet line under a value, such as the reason it cannot be saved. */
export function PortNote(props: { error?: boolean; children: JSX.Element }) {
  return (
    <span class="sp-note" classList={{ "sp-err": props.error }} role={props.error ? "alert" : undefined}>
      {props.children}
    </span>
  );
}
