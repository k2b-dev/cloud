import { Link, type LinkProps } from "@k2b/ssr/nav";
import { Show } from "solid-js";

/** One way out of a state. Links keep their real address, buttons keep focus while busy. */
export type InlineStateAction = { label: string } & (
  | { onClick: () => void; busy?: boolean; href?: never; onNavigate?: never; replace?: never; scroll?: never }
  | (Pick<LinkProps, "href" | "onNavigate" | "replace" | "scroll"> & { onClick?: never; busy?: never })
);

// Bind to the button itself. Importing the shared error boundary must work before a window exists.
export const StateAction = (props: { action: InlineStateAction }) => (
  <Show
    when={props.action.href}
    fallback={
      <button
        type="button"
        class="k2-state-inline"
        aria-busy={props.action.busy ? "true" : undefined}
        aria-disabled={props.action.busy ? "true" : undefined}
        on:click={() => {
          if (!props.action.busy) props.action.onClick?.();
        }}
      >
        {props.action.label}
      </button>
    }
  >
    {(href) => (
      <Link
        class="k2-state-inline"
        href={href()}
        onNavigate={props.action.onNavigate}
        replace={props.action.replace}
        scroll={props.action.scroll}
        data-nav-replace={props.action.replace ? "" : undefined}
      >
        {props.action.label}
      </Link>
    )}
  </Show>
);
