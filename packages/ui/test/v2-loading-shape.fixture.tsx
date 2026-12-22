import { For, Show } from "solid-js";
import { Chip, List, ListGroup, Loading, Menu, Pane, Row, Section, Table, Text } from "../src/v2";

export const loadingCases = ["core", "venue", "groups", "sections", "logs", "logs-time", "logs-marks", "grid"] as const;
export const phoneLoadingCases = [
  "table-chip",
  "table-mark",
  "table-avatar",
  "table-select",
  "table-select-avatar",
  "table-select-plain",
  "table-select-empty",
  "table-select-grouped",
  "table-mixed",
  "table-many",
  "table-grouped",
  "table-empty",
  "table-text",
  "table-plain-chip",
  "table-slots",
  "table-interactive",
] as const;
export type LoadingCase = (typeof loadingCases)[number];

export const PhoneLoadingFixture = (props: { example: (typeof phoneLoadingCases)[number] }) => {
  const rows = Array.from({ length: props.example === "table-many" ? 100 : 3 }, (_, index) => ({ index, name: `Run ${index + 1}` }));
  const firstPage = props.example.endsWith("-empty");
  const marks = (row: (typeof rows)[number]) => !firstPage && !(props.example === "table-mixed" && row.index === 0);
  const table = (loading: boolean) => (
    <Table
      label="Runs"
      rows={loading && firstPage ? [] : loading && props.example === "table-mixed" ? rows.slice(0, 2) : rows}
      rowKey={(row) => String(row.index)}
      loading={loading ? { rows: rows.length } : false}
      columns={[{ title: "Run", cell: (row) => row.name }]}
      group={props.example.endsWith("-grouped") ? () => ({ key: "today", head: () => "Today" }) : undefined}
      select={
        props.example.startsWith("table-select") ? { all: "Select", row: (row) => row.name, selected: [], onChange: () => {} } : undefined
      }
      phone={(row) => ({
        lines: [row.name, "Worker · request-42"],
        mark:
          props.example === "table-mark" || props.example === "table-select" || (props.example === "table-mixed" && row.index === 0)
            ? { icon: "calendar-event" }
            : undefined,
        avatar:
          props.example === "table-avatar" || props.example === "table-select-avatar" || (props.example === "table-mixed" && row.index > 0)
            ? { name: "Alex Example" }
            : undefined,
        time:
          props.example === "table-slots" ? (row.index === 0 ? 0 : row.index === 1 ? "" : undefined) : marks(row) ? "18:20:00" : undefined,
        marks: !marks(row) ? undefined : props.example === "table-slots" ? (
          row.index === 0 ? null : row.index === 1 ? (
            false
          ) : (
            <Show when={false}>
              <Chip>Info</Chip>
            </Show>
          )
        ) : props.example === "table-interactive" ? (
          <Chip onClick={() => {}}>Details</Chip>
        ) : props.example === "table-text" ? (
          <Text muted>—</Text>
        ) : props.example === "table-plain-chip" ? (
          <Chip>Info</Chip>
        ) : (
          <Chip status="ok">Info</Chip>
        ),
      })}
    />
  );
  return (
    <main data-example={props.example}>
      <section data-state="loading">
        <h2>Loading</h2>
        <div>
          <Pane label="Loading runs">{table(true)}</Pane>
        </div>
      </section>
      <section data-state="loaded">
        <h2>Result</h2>
        <div>
          <Pane label="Loaded runs">{table(false)}</Pane>
        </div>
      </section>
    </main>
  );
};

export const LoadingShapeFixture = (props: { example: LoadingCase }) => {
  const core = () => props.example === "core";
  const venue = () => props.example === "venue" || props.example === "sections";
  const grouped = () => props.example === "groups";
  const logs = () => props.example.startsWith("logs");
  const rows = () => (core() ? 3 : grouped() || props.example === "sections" ? 4 : 1);
  const loadedRow = () => (
    <Row
      lines={
        core()
          ? ["workshop.example.org", "Primary domain", "Checked"]
          : venue()
            ? ["Evening reception", "18:00–22:00 · 3 of 5 people registered · Registration desk and visitor services"]
            : logs()
              ? ["The background job completed successfully and saved the report", "Worker · request-42 · 125 ms"]
              : ["Workshop"]
      }
      icon={core() ? "world" : undefined}
      mark={venue() ? { icon: "calendar-event", color: "#0f766e" } : undefined}
      time={logs() && props.example !== "logs-marks" ? "18:20:00" : undefined}
      marks={core() ? <Text>● Reachable</Text> : logs() && props.example !== "logs-time" ? <Chip status="ok">Info</Chip> : undefined}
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
            lines={core() ? 3 : venue() ? { wide: [1, 1], narrow: [1, 2] } : logs() ? { wide: [1, 1], narrow: [2, 1] } : 1}
            lead={core() ? "icon" : venue() ? "mark" : undefined}
            action={core() || venue() ? "icon" : undefined}
            end={core() ? "button" : venue() ? "text" : undefined}
            time={logs() && props.example !== "logs-marks"}
            marks={core() ? true : logs() && props.example !== "logs-time" ? "chip" : false}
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
