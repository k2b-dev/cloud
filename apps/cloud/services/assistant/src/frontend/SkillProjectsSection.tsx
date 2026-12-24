import { Row, Section } from "@k2b/ui/v2";
import { For } from "solid-js";

/**
 * The projects that pass a Skill on, read-only, as a section of the shared v2 access dialog. A v2 module of its own,
 * so the v1 Skills screen that opens the dialog keeps its classes.
 */
export const SkillProjectsSection = (props: {
  projects: readonly { name?: string | null }[];
  title: string;
  summary: string;
  unnamed: string;
}) => (
  <Section title={props.title} count={props.projects.length} summary={props.summary}>
    <For each={props.projects}>{(project) => <Row icon="folder" lines={[project.name ?? props.unnamed]} />}</For>
  </Section>
);
