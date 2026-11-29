import { For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { linkOr } from "./link";
import { Dot } from "./marks";
import type { OnNavigate, Status } from "./types";

/** One thing that needs a look, such as "1 App offline · Pulse seit 10:40". */
export type AttentionItem = {
  /** Its state: `bad` for what is wrong, `warn` for what waits. */
  status: Status;
  /** A few words, such as "1 App offline": in the colour of its state. */
  label: string;
  /** A quiet detail after them, such as "Pulse seit 10:40". */
  detail?: string;
  /** The page where it is dealt with. */
  href?: string;
  /** With `href`: opens the page in place on a plain click (see `OnNavigate`). */
  onNavigate?: OnNavigate;
};

export type AttentionProps = {
  /** What the list is, for assistive technology, such as "Braucht einen Blick". */
  label: string;
  /** The things, the most pressing first. Leave the list out while nothing needs a look. */
  items: readonly AttentionItem[];
};

/**
 * What needs a look right now on an overview, such as under its figures: each thing a dot, a few words in the colour
 * of its state, a quiet detail and a way to it ("›"). On a wide screen they flow side by side, on the phone one per
 * line, cut with "…" at its end. Only for what asks for something; what is fine is not listed. A module of its own.
 */
export const Attention = (props: AttentionProps) => (
  <ul class="k2-attn" data-k2-part="Attention" aria-label={props.label}>
    <For each={props.items}>
      {(item) => (
        <li>
          <Dynamic
            component={linkOr(item.href, "span")}
            class="k2-attn-item"
            href={item.href}
            onNavigate={item.href !== undefined ? item.onNavigate : undefined}
            data-status={item.status}
          >
            <Dot status={item.status} />
            <span class="k2-attn-label">{item.label}</span>
            <Show when={item.detail}>
              <span class="k2-attn-detail">{item.detail}</span>
            </Show>
            <Show when={item.href !== undefined}>
              <span class="k2-attn-go" aria-hidden="true">
                ›
              </span>
            </Show>
          </Dynamic>
        </li>
      )}
    </For>
  </ul>
);
