import { Bar, Pane, Section, Text, Workspace } from "../src/v2";

/**
 * A split of three columns, as a converter builds it: the source, its result and a preview of how the result reads.
 * The column that only a wide screen needs has `phone="hidden"`; `kind` says where it stands: at the end, between the
 * other two, or at the start. The outer two have a width of 280 px, so all three fit beside each other at 1024 px.
 */
export type Kind = "end" | "between" | "start";

const column = (label: string, hidden: boolean, side?: boolean) => (
  <Pane label={label} phone={hidden ? "hidden" : undefined} width={side ? { min: 240, default: 280 } : undefined}>
    <Section title={label}>
      <Text>Ein Absatz in der Spalte {label}.</Text>
    </Section>
    <Section title="Mehr">
      <Text>Noch ein Absatz.</Text>
    </Section>
  </Pane>
);

export const Fixture = (props: { kind: Kind }) => (
  <Workspace head={<Bar start={<Text type="lead">Dokument zu Markdown</Text>} />}>
    <Pane.Split>
      {column("Dokument", props.kind === "start", true)}
      {column("Markdown", props.kind === "between")}
      {column("So liest es sich", props.kind === "end", true)}
    </Pane.Split>
  </Workspace>
);
