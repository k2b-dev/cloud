import { createUniqueId, type JSX, Show } from "solid-js";

/** One topic in the details: its name on the text edge, what it counts under it, and at most one way out at the end. */
export function DetailSection(props: { title: string; meta?: string | null; end?: JSX.Element; children: JSX.Element }) {
  const id = createUniqueId();
  return (
    <section class="filesv2-detail-section" aria-labelledby={id}>
      <div class="filesv2-detail-section__head">
        <h3 id={id}>{props.title}</h3>
        {props.end}
      </div>
      <Show when={props.meta}>
        <p class="filesv2-detail-section__meta">{props.meta}</p>
      </Show>
      {props.children}
    </section>
  );
}
