import { For, type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/core-besucherseiten-v2 v3, motifs 17 to 19 (MOCKUP-PORT STANDARD, 29.11.): an
 * OAuth decision as the mockup's own markup, styled by `styles/authorize.port.css` under `.oauth-visit`. It stands in
 * the Empfang frame (`MinimalLayout reception`); the primary deed comes from @k2b/ui and stands in its slot.
 */

/** The task: what the page is about (the page's `h1`), one sentence, and its parts. */
export const AuthorizeTask = (props: { head?: JSX.Element; title: JSX.Element; lede?: JSX.Element; children?: JSX.Element }) => (
  <section class="oauth-visit" aria-labelledby="oauth-visit-title">
    {props.head}
    <h1 id="oauth-visit-title" class="ov-title">
      {props.title}
    </h1>
    <Show when={props.lede}>
      <p class="ov-lede">{props.lede}</p>
    </Show>
    {props.children}
  </section>
);

/**
 * Who asks whom: the application's sign, dots and an arrow toward the house's logo. An application nobody here
 * checked shows its sign in the tone of a warning.
 */
export const AuthorizePair = (props: { unknown?: boolean; appLabel: string }) => (
  <div class="ov-pair">
    <span class="ov-app-mark" data-unknown={props.unknown ? "" : undefined} role="img" aria-label={props.appLabel}>
      <i class={`ti ti-${props.unknown ? "world-question" : "world"}`} aria-hidden="true" />
    </span>
    <span class="ov-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
    <i class="ti ti-arrow-right ov-arrow" aria-hidden="true" />
    <span class="ov-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
    <img class="ov-house" src="/branding/logo" alt="" width="30" height="30" />
  </div>
);

/** A quiet tag after the heading, such as "Nicht geprüft", with the sign of a warning. */
export const AuthorizeTag = (props: { children: JSX.Element }) => (
  <span class="ov-tag">
    <i class="ti ti-alert-triangle" aria-hidden="true" />
    {props.children}
  </span>
);

/** A warning on its tint, without an edge: its first words strong. */
export const AuthorizeWarning = (props: { title?: string; children: JSX.Element }) => (
  <div class="ov-gap ov-note" role="note">
    <i class="ti ti-alert-triangle" aria-hidden="true" />
    <div>
      <Show when={props.title}>
        <b>{props.title}</b>{" "}
      </Show>
      {props.children}
    </div>
  </div>
);

/** One thing the application may do: its sign and words; `strong` for what changes data. */
export type AuthorizeScope = { icon: string; label: string; strong?: boolean };

/** What the application may do, under its heading, and the reminder that the person's own rights still bound it. */
export const AuthorizeScopes = (props: { title: string; scopes: readonly AuthorizeScope[]; limit: string }) => (
  <>
    <h2 class="ov-sec-head">{props.title}</h2>
    <ul class="ov-scopes">
      <For each={props.scopes}>
        {(scope) => (
          <li class="ov-scope" data-strong={scope.strong ? "" : undefined}>
            <i class={`ti ti-${scope.icon}`} aria-hidden="true" />
            <span>{scope.label}</span>
          </li>
        )}
      </For>
    </ul>
    <p class="ov-limit">{props.limit}</p>
  </>
);

/** The account the decision is for, on a quiet tint: its initials, the name and how it is signed in. */
export const AuthorizeAccount = (props: { name: string; meta: string }) => (
  <div class="ov-gap ov-account">
    <span class="ov-avatar" aria-hidden="true">
      {initials(props.name)}
    </span>
    <span>
      <b>{props.name}</b> · {props.meta}
    </span>
  </div>
);

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

/** The deed of the task over the column's whole width. */
export const AuthorizeAction = (props: { children: JSX.Element }) => <div class="ov-action">{props.children}</div>;

/** The quiet other answer, centred under the deed, such as "Ablehnen": a button of the server's form. */
export const AuthorizeQuietSubmit = (props: { form: string; name: string; value: string; children: JSX.Element }) => (
  <div class="ov-quiet">
    <button type="submit" form={props.form} name={props.name} value={props.value}>
      {props.children}
    </button>
  </div>
);

/** A quiet way on, centred under the deed. */
export const AuthorizeQuietLink = (props: { href: string; children: JSX.Element }) => (
  <div class="ov-quiet">
    <a href={props.href}>{props.children}</a>
  </div>
);

/** The technical facts of a request, folded: a person rarely needs them, an administrator opens them. */
export const AuthorizeTechnical = (props: { title: string; facts: readonly { label: string; value: string }[] }) => (
  <details class="ov-tech">
    <summary>
      <i class="ti ti-chevron-right" aria-hidden="true" />
      {props.title}
    </summary>
    <dl>
      <For each={props.facts}>
        {(fact) => (
          <>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </>
        )}
      </For>
    </dl>
  </details>
);

/** Facts side by side, each a label over its value, such as an error's code. */
export const AuthorizeFacts = (props: { facts: readonly { label: string; value: string; mono?: boolean }[] }) => (
  <dl class="ov-facts">
    <For each={props.facts}>
      {(fact) => (
        <div class="ov-fact">
          <dt>{fact.label}</dt>
          <dd data-mono={fact.mono ? "" : undefined}>{fact.value}</dd>
        </div>
      )}
    </For>
  </dl>
);

/** A host or address in the mono face, inside a sentence. */
export const AuthorizeMono = (props: { children: JSX.Element }) => <span class="ov-mono">{props.children}</span>;
