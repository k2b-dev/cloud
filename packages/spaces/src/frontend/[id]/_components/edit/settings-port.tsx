import { type Action, Canvas, Field, Inline, Section, Setting } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";

export function PortSection(props: {
  id?: string;
  title: string;
  count?: number;
  description?: string;
  action?: Action;
  children: JSX.Element;
}) {
  return (
    <Section
      id={props.id}
      title={props.title}
      count={props.count}
      summary={props.description}
      actions={props.action ? [props.action] : undefined}
    >
      {props.children}
    </Section>
  );
}

/** Puts content without an edge of its own on the section's text edge (`styles/settings.port.css`). */
export function PortEdge(props: { label: string; children: JSX.Element }) {
  return (
    <Canvas label={props.label}>
      <div class="sp-edge" data-port="">
        {props.children}
      </div>
    </Canvas>
  );
}

export function PortRow(props: {
  label: string;
  hint?: string;
  was?: string;
  error?: string;
  note?: JSX.Element;
  deeds?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <Setting label={props.label} hint={props.hint} was={props.was} error={props.error}>
      <Field.Beside>
        {props.children}
        <Show when={props.note}>{(note) => <Inline>{note()}</Inline>}</Show>
        <Show when={props.deeds}>{(deeds) => <Inline wrap>{deeds()}</Inline>}</Show>
      </Field.Beside>
    </Setting>
  );
}
