import { Bar, Canvas, Inline, Mark, Pane, Workspace } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import type { PublicFact } from "./public-facts";

/** The installation that shares the link: its configured name from the request's settings snapshot, "Cloud" without one. */
export const installationName = (settings: unknown): string => {
  const app = settings && typeof settings === "object" && "app" in settings ? settings.app : undefined;
  const name = app && typeof app === "object" && "name" in app && typeof app.name === "string" ? app.name.trim() : "";
  return name || "Cloud";
};

/**
 * The frame of a share's visitor page (ported from the visitor frame of cloud-dev/w4-grids-home v3, `p-pubdoc`, in
 * `styles/public.port.css`): the installation's sign and name at the top, no app bar and no navigation, then the
 * page's one column. It stands in `MinimalLayout measure="task"`.
 */
export function PublicFrame(props: { org: string; via: string; label: string; children: JSX.Element }) {
  return (
    <Workspace
      head={
        <Bar
          start={
            <Inline>
              <Mark icon="cloud" image="/branding/logo" />
              <span class="fp-pub-org">{props.org}</span>
              <span class="fp-pub-via">{props.via}</span>
            </Inline>
          }
        />
      }
    >
      <Pane label={props.label}>
        <Canvas label={props.label}>
          <div class="fp-pub">
            <div class="fp-pub-col">{props.children}</div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}

/** The head of a share: its sign in the app's colour, its title and one sentence, and the page's one action. */
export function PublicHead(props: { icon: string; title: string; sentence: string; action?: JSX.Element }) {
  return (
    <header class="fp-pub-head">
      <span class="fp-pub-mark" aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <div>
        <h1>{props.title}</h1>
        <p>{props.sentence}</p>
      </div>
      {props.action}
    </header>
  );
}

/** The facts of a share under its head, label above value; a link on its last day shows its time left in amber. */
export function PublicFacts(props: { facts: readonly PublicFact[] }) {
  return (
    <dl class="fp-pub-facts">
      <For each={props.facts}>
        {(fact) => (
          <div data-wide-only={fact.wideOnly ? "" : undefined}>
            <dt>{fact.label}</dt>
            <dd>
              {fact.value}
              <Show when={fact.left}>{(left) => <span data-ends-today={fact.endsToday ? "" : undefined}>{` · ${left()}`}</span>}</Show>
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
}

/** A link that no longer opens its share: what happened and what the visitor can do, without a button into nothing. */
export function PublicGone(props: { title: string; text: string }) {
  return (
    <div class="fp-pub-gone">
      <span class="fp-pub-mark" data-tone="quiet" aria-hidden="true">
        <i class="ti ti-link-off" />
      </span>
      <h1>{props.title}</h1>
      <p>{props.text}</p>
    </div>
  );
}
