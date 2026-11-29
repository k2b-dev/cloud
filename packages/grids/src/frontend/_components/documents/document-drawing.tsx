/**
 * The drawn parts of the documents screen (mockup `cloud-dev/w4-grids-rest` v3, section `p-docs`), styled by
 * `styles/documents.port.css`: the line under the head, a row of the list, a document's state and the drawn page.
 * They bring no v2 part of their own; the screen places them inside its Canvases and hands in the v2 controls
 * (the filter bar, the order) as slots.
 */
import { Link, type LinkNavigateEvent } from "@k2b/ssr/nav";
import type { Status } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";

/** A document's state as the mockup draws it: a dot in its tone and its word. */
export function DocumentState(props: { status?: Status; label: string }) {
  return (
    <span class="gd-state" data-tone={props.status === "ok" || props.status === "warn" ? props.status : undefined}>
      <span class="gd-dot" aria-hidden="true" />
      {props.label}
    </span>
  );
}

/**
 * The line under the head, over both columns: where the template comes from, the search and the filter's statements,
 * how many, the order. On the phone it gives way while a document is the page; there the filter bar brings its own
 * order, so the line's order gives way to it (a fixed order stays).
 */
export function ToolLine(props: {
  open: boolean;
  filtered: boolean;
  fixedOrder: boolean;
  template?: JSX.Element;
  search?: JSX.Element;
  filters?: JSX.Element;
  count: JSX.Element;
  order: JSX.Element;
}) {
  return (
    <div class="gd-docs gd-tool" data-open={props.open ? "" : undefined}>
      {props.template}
      <span class="gd-sp" />
      {props.search}
      <Show when={props.filters}>
        <div class="gd-fbar">{props.filters}</div>
      </Show>
      <span class="gd-count" aria-live="polite">
        {props.count}
      </span>
      <span class="gd-order" data-fixed={props.fixedOrder ? "" : undefined} data-filtered={props.filtered ? "" : undefined}>
        {props.order}
      </span>
    </div>
  );
}

/** "Aus Aufträge · nächste Nr. RE-2026-0183 · zuletzt geändert von Mira Solberg"; its whole words are its title. */
export function TemplateLine(props: {
  title: string;
  from: string;
  table: string;
  next?: string;
  number?: string | null;
  changed?: string;
}) {
  return (
    <span class="gd-tpl" title={props.title}>
      {props.from} <b>{props.table}</b>
      <Show when={props.number}>
        {(number) => (
          <>
            {" · "}
            {props.next} <span class="gd-mono">{number()}</span>
          </>
        )}
      </Show>
      <Show when={props.changed}>{(changed) => ` · ${changed()}`}</Show>
    </span>
  );
}

/** The words the list is searched for, as a statement of the mockup's look with its ×. */
export function SearchStatement(props: { label: string; q: string; remove: string; onRemove: () => void }) {
  return (
    <span class="gd-stmt">
      <span>{props.label}</span>
      <b>„{props.q}“</b>
      <button type="button" class="gd-x" aria-label={props.remove} title={props.remove} onClick={() => props.onRemove()}>
        <i class="ti ti-x" aria-hidden="true" />
      </button>
    </span>
  );
}

/** "1.000 Dokumente", or "48 von 182" with a search or filter: the number strong, then its words. */
export function DocumentCount(props: { shown: string; words: string }) {
  return (
    <>
      <b>{props.shown}</b> {props.words}
    </>
  );
}

/** A row of the list: the type's sign · number and name · where from, who, when · state; the name opens the document. */
export function DocumentRow(props: {
  number: string;
  title: string;
  meta: string;
  when: string;
  icon: string;
  color: string;
  current: boolean;
  href: string;
  onNavigate: (event: LinkNavigateEvent) => void;
  state: { status?: Status; label: string };
  /** An e-invoice's amount ("412,80 €"); a document without one shows none. */
  amount?: string;
}) {
  return (
    <li class="gd-r" aria-current={props.current ? "true" : undefined}>
      <span class="gd-mark" style={{ "--c": props.color }} aria-hidden="true">
        <i class={props.icon} />
      </span>
      <div class="gd-main">
        <Link class="gd-nm" href={props.href} onNavigate={props.onNavigate}>
          <span class="gd-nm-w">
            <span class="gd-mono">{props.number}</span> · {props.title}
          </span>
          <span class="gd-nm-p">{props.title}</span>
        </Link>
        <span class="gd-meta">
          <span class="gd-meta-w">{props.meta}</span>
          <span class="gd-meta-p">
            <span class="gd-mono">{props.number}</span> · {props.when}
          </span>
        </span>
      </div>
      <div class="gd-end">
        <DocumentState {...props.state} />
        <Show when={props.amount}>{(amount) => <span class="gd-amt">{amount()}</span>}</Show>
      </div>
    </li>
  );
}

/** The mockup's page of lines (a title, the addresses, a paragraph, three positions, the sum) until the picture comes. */
export function DrawnPage() {
  return (
    <>
      <div class="gd-l" data-k="t" />
      <div class="gd-l" data-k="s" />
      <div class="gd-l" data-k="s" style={{ width: "38%" }} />
      <div class="gd-gap" />
      <div class="gd-l" />
      <div class="gd-l" />
      <div class="gd-l" style={{ width: "72%" }} />
      <div class="gd-gap" />
      <div class="gd-lrow">
        <span />
        <span />
        <span />
      </div>
      <div class="gd-lrow">
        <span />
        <span />
        <span />
      </div>
      <div class="gd-lrow">
        <span />
        <span />
        <span />
      </div>
      <div class="gd-gap" />
      <div class="gd-l" data-k="r" />
    </>
  );
}
