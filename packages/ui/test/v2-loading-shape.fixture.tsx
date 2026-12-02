import { For } from "solid-js";
import { Chip, List, ListGroup, Loading, Menu, Row, Section, Text } from "../src/v2";

export const loadingCases = ["core", "venue", "groups", "sections", "logs", "grid"] as const;
export type LoadingCase = (typeof loadingCases)[number];

export const LoadingShapeFixture = (props: { example: LoadingCase }) => {
  const core = () => props.example === "core";
  const venue = () => props.example === "venue" || props.example === "sections";
  const grouped = () => props.example === "groups";
  const rows = () => (core() ? 3 : grouped() || props.example === "sections" ? 4 : 1);
  const loadedRow = () => (
    <Row
      lines={
        core()
          ? ["workshop.example.org", "Primary domain", "Checked"]
          : venue()
            ? ["Evening reception", "18:00–22:00 · 3 of 5 people registered · Registration desk and visitor services"]
            : props.example === "logs"
              ? ["The background job completed successfully and saved the report", "Worker · request-42 · 125 ms"]
              : ["Workshop"]
      }
      icon={core() ? "world" : undefined}
      mark={venue() ? { icon: "calendar-event", color: "#0f766e" } : undefined}
      time={props.example === "logs" ? "18:20:00" : undefined}
      marks={core() ? <Text>● Reachable</Text> : props.example === "logs" ? <Chip status="ok">Info</Chip> : undefined}
      action={core() ? { label: "Check", icon: "refresh" } : venue() ? { label: "Join", icon: "user-plus" } : undefined}
      end={core() ? <Menu label="Actions" items={[]} /> : venue() ? <Text type="meta">Joined</Text> : undefined}
    />
  );
  return (
    <main data-example={props.example}>
      <section data-state="loading">
        <h2>Loading</h2>
        <div class={props.example === "grid" ? "grid-parent" : undefined}>
          <Loading
            rows={rows()}
            lines={
              core() ? 3 : venue() ? { wide: [1, 1], narrow: [1, 2] } : props.example === "logs" ? { wide: [1, 1], narrow: [2, 1] } : 1
            }
            lead={core() ? "icon" : venue() ? "mark" : undefined}
            action={core() || venue() ? "icon" : undefined}
            end={core() ? "button" : venue() ? "text" : undefined}
            time={props.example === "logs"}
            marks={core() || props.example === "logs"}
            groups={
              grouped()
                ? [2, 2]
                : props.example === "sections"
                  ? [
                      { rows: 2, head: "section" },
                      { rows: 2, head: "section" },
                    ]
                  : undefined
            }
          />
        </div>
      </section>
      <section data-state="loaded">
        <h2>Result</h2>
        <div class={props.example === "grid" ? "grid-parent" : undefined}>
          <List label="Result">
            {props.example === "sections" ? (
              <For each={["Wednesday, 2 December", "Thursday, 3 December"]}>
                {(title) => (
                  <Section title={title} count={2}>
                    <List label={title}>
                      {loadedRow()}
                      {loadedRow()}
                    </List>
                  </Section>
                )}
              </For>
            ) : (
              <For each={Array.from({ length: rows() })}>
                {(_, index) => (
                  <>
                    {grouped() && index() % 2 === 0 ? <ListGroup label={index() === 0 ? "Today" : "Tomorrow"} /> : null}
                    {loadedRow()}
                  </>
                )}
              </For>
            )}
          </List>
        </div>
      </section>
    </main>
  );
};
