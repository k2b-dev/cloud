import { DocCode } from "@k2b/ui";
import { Bar, Button, Check, Chip, Facts, Input, List, Notice, Pane, Pending, Row, Section, Tabs, typeRoles } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { UiArticle, uiHome } from "./showcase/UiArticle";

type Rule = {
  id: string;
  title: string;
  text: JSX.Element;
  /** Real parts of `@k2b/ui/v2`, drawn by the server; they are a picture of the rule, not something to use. */
  example?: { label: string; view: () => JSX.Element };
  code?: { title: string; language: "ts" | "tsx"; source: string };
  /** The check that reports a break of the rule, and what it cannot see. */
  check: JSX.Element;
};

const roleUses = {
  lead: "the main statement or name",
  body: "titles and reading text",
  row: "rows and controls",
  meta: "labels, times and counts",
} as const;

const rules: readonly Rule[] = [
  {
    id: "layout",
    title: "Leave spacing and type to the components",
    text: (
      <>
        <p>
          Put a component in the place meant for it and pass it the data. It knows its own padding, height and font size there. Two screens
          built from the same parts then line up without extra work.
        </p>
        <p>
          For the same reason, no v2 component accepts <code>class</code>, <code>style</code>, <code>size</code> or <code>gap</code>. If a
          component looks wrong in its place, fix it in <code>@k2b/ui</code>, so every screen gets the fix.
        </p>
      </>
    ),
    code: {
      title: "Props of a component",
      language: "tsx",
      source: [
        "// Say what it means; the component decides how that looks.",
        'type RowProps = { title: string; tone?: "ok" | "bad" };',
        "",
        "// v2-primitive-props reports this one:",
        "type RowProps = { title: string; class?: string };",
      ].join("\n"),
    },
    check: (
      <>
        <code>v2-primitive-props</code> reads the props of every component that <code>@k2b/ui/v2</code> exports.
      </>
    ),
  },
  {
    id: "type",
    title: "Use the four text sizes",
    text: (
      <p>
        Components pick the size for you; only <code>Text</code> lets you choose one with <code>type</code>. To stress something, make it
        heavier (500 or 600), not bigger. A row uses at most two text styles. Only a table row may have three: its name, a quiet second line
        and the other cells. <code>Figures</code>, <code>ErrorScreen</code> and message lists have a size of their own that other parts
        don't use.
      </p>
    ),
    example: {
      label: "The four text sizes",
      view: () => (
        <div class="ui-v2-rule__roles">
          <For each={["lead", "body", "row", "meta"] as const}>
            {(role) => (
              <span class={`k2-t-${role}`}>
                {role}, {typeRoles[role].size} px: {roleUses[role]}
              </span>
            )}
          </For>
        </div>
      ),
    },
    check: (
      <>
        <code>measureV2Layout</code> reports text in any other size or weight.
      </>
    ),
  },
  {
    id: "edge",
    title: "Start all text on the same edge",
    text: (
      <p>
        Text starts 20 px from the edge of its column, or 44 px when an icon comes first. In a window narrower than 1024 px it is 16 and 40
        px. Lines and coloured bands run across the whole column. Don't put padding around a component: its text would no longer line up
        with the text above and below.
      </p>
    ),
    example: {
      label: "A title, two rows with icons and a notice that share their text edges",
      view: () => (
        <Pane label="Example">
          <Section title="Service requests">
            <List label="Service requests">
              <Row icon="tool" lines={["Circular saw, replace bearing", "Aaltonen Joinery"]} time="today" />
              <Row icon="tool" lines={["Backup power, test", "Harbour Clinic"]} time="2 Dec" />
            </List>
          </Section>
          <Notice tone="warn" title="Two parts are missing">
            The bearing arrives on Thursday.
          </Notice>
        </Pane>
      ),
    },
    check: (
      <>
        <code>measureV2Layout</code> reports lines and bands that stop before the edge of their column.
      </>
    ),
  },
  {
    id: "groups",
    title: "Let the components draw the lines",
    text: (
      <p>
        There are two lines, both 1 px. The clear one separates parts of a page, such as a list from the open entry or one section from the
        next. The quiet one separates rows and cells. The components place both, so a screen never adds a border of its own.
      </p>
    ),
    example: {
      label: "Two sections with a clear line between them",
      view: () => (
        <Pane label="Example">
          <Section title="Contact">
            <Facts
              items={[
                { label: "Name", value: "Lea Brandt" },
                { label: "Email", value: "lea.brandt@example.org" },
              ]}
            />
          </Section>
          <Section title="Contract">
            <Facts
              items={[
                { label: "Plan", value: "Maintenance" },
                { label: "Ends", value: "31 Dec 2027" },
              ]}
            />
          </Section>
        </Pane>
      ),
    },
    check: (
      <>
        <code>measureV2Layout</code> reports double lines and lines less than 16 px apart. It measures the page as it is on screen, so open
        the states you want checked first.
      </>
    ),
  },
  {
    id: "numbers",
    title: "Put no large number above a list",
    text: (
      <>
        <p>
          On a page that people open for its entries, a large number above a list, a table or the content of a tab repeats what the tab
          already says and pushes the list down. Put the count on the tab or on the entry in the sidebar. A value that reports work or sets
          a filter is an item in <a href={`${uiHome}/v2/lists-and-tables/pending`}>Pending</a>. Leave out any other value. No line stands
          between <code>Pending</code>, the filter bar and the table.
        </p>
        <p>
          <a href={`${uiHome}/v2/record-and-detail/figures`}>Figures</a> stands at the top of a page that people open to read this number,
          such as the balance of an account or the result of a report. What the number is made of, such as the bookings, may follow below
          it. A count of the entries below, or of those that wait, are new or are wrong, is never such a number.
        </p>
      </>
    ),
    example: {
      label: "The count stands on the tab, the overdue invoices stand in Pending",
      view: () => (
        <Pane
          label="Example"
          head={
            <Bar
              start={
                <Tabs
                  label="Invoices"
                  items={[
                    { label: "Open", count: 40, current: true },
                    { label: "Paid", href: "#paid" },
                  ]}
                />
              }
            />
          }
        >
          <Pending
            label="Work that is due"
            items={[
              { mark: { icon: "bell" }, label: "Send reminders", count: 3, due: { label: "2 days late", tone: "bad" }, href: "#overdue" },
            ]}
          />
          <List label="Invoices">
            <Row icon="receipt" lines={["Falk & Sons", "IN-1840 · due 12 Dec"]} time="€1,240.00" />
            <Row icon="receipt" lines={["Galerie Spree", "IN-1839 · due 14 Dec"]} time="€389.50" />
          </List>
        </Pane>
      ),
    },
    check: <>No check covers this.</>,
  },
  {
    id: "round",
    title: "Round what people press, keep the rest square",
    text: (
      <p>
        Buttons, fields, chips, tiles and menu entries have round corners. Panes, bars, rows, tables and sections are square. Dialogs and
        menus have a radius of 8 px, like buttons and fields.
      </p>
    ),
    example: {
      label: "A field, two buttons, a chip and a switch with round corners",
      view: () => (
        <div class="ui-v2-rule__controls">
          <Input label="Search customers" type="search" placeholder="Search customers" />
          <Button variant="primary" icon="plus">
            New order
          </Button>
          <Button>Cancel</Button>
          <Chip status="ok">Paid</Chip>
          <Check switch label="Reminders" checked />
        </div>
      ),
    },
    check: (
      <>
        No check covers corners. <code>v2-app-layout-css</code> keeps screens from setting their own.
      </>
    ),
  },
  {
    id: "grip",
    title: "Keep the resize handle on its line",
    text: (
      <p>
        The handle that resizes a column sits in the middle of the line it moves. It shows on hover, on keyboard focus and while someone
        drags it; on touch screens it is always there. Showing it changes only its opacity, so nothing beside it moves. <code>Pane</code>,{" "}
        <code>Workspace</code> and <code>Seam</code> bring the handle with them.
      </p>
    ),
    check: (
      <>
        <code>measureV2Layout</code> compares the centre of each handle with its line, in the page and in a screenshot. More than 0.25 px
        apart is reported.
      </>
    ),
  },
  {
    id: "app-css",
    title: "Write app CSS only inside Canvas",
    text: (
      <p>
        A screen that imports <code>@k2b/ui/v2</code> has no <code>class</code>, <code>style</code>, <code>innerHTML</code> or stylesheet of
        its own. When no component can draw what you need, such as a map or a floor plan, put it in a <code>Canvas</code> and style it
        there. A <code>Canvas</code> stands inside another component; it never holds a whole screen.
      </p>
    ),
    code: {
      title: "A screen",
      language: "tsx",
      source: [
        'import { Canvas, Pane, Section } from "@k2b/ui/v2";',
        "",
        "// v2-app-layout-css reports the class on this <div>:",
        '<Pane head={<div class="flex gap-2">Inbox</div>} />',
        "",
        "// A drawing of your own is fine inside Canvas:",
        '<Section title="Floor plan">',
        '  <Canvas label="Floor plan" height={320}>',
        '    <svg class="floor-plan">…</svg>',
        "  </Canvas>",
        "</Section>",
      ].join("\n"),
    },
    check: (
      <>
        <code>v2-app-layout-css</code> reads the screen and the local modules it imports directly. It does not see CSS further down, or the
        CSS a v1 component brings along.
      </>
    ),
  },
  {
    id: "ui-sdk",
    title: "Import ui-sdk only in @k2b/ui",
    text: (
      <p>
        <code>@ui-sdk/*</code> handles keyboard, focus and dragging underneath the components. Apps use the component instead: import{" "}
        <code>Board</code> from <code>@k2b/ui/v2</code>, not <code>createReorder</code> from <code>@ui-sdk/core</code>. Dragging then works
        the same in every app, and a bug is fixed once.
      </p>
    ),
    check: (
      <>
        <code>v2-no-ui-sdk-outside-ui</code> reports imports and dependencies outside <code>packages/ui</code>.
      </>
    ),
  },
];

const measureCode = [
  'import { measureV2Layout } from "@k2b/ui/v2/testing";',
  "",
  "for (const width of [390, 1440])",
  "  test(`the orders page keeps the design rules at ${width} px`, async () => {",
  "    await page.setViewportSize({ width, height: 900 });",
  "    expect((await measureV2Layout(page)).problems).toEqual([]);",
  "  });",
].join("\n");

export function V2RulesPage(props: { title: string; description: string }) {
  return (
    <UiArticle
      crumbs={[{ label: "UI", href: uiHome }, { label: "Design rules" }]}
      title={props.title}
      lead={props.description}
      outline={[...rules.map(({ id, title }) => ({ id, title })), { id: "check", title: "Check your screen" }]}
    >
      <div class="ui-v2-rules">
        <For each={rules}>
          {(rule) => (
            <section class="ui-v2-rule" aria-labelledby={rule.id}>
              <div class="ui-topic__heading fibel-prose">
                <h2 id={rule.id}>{rule.title}</h2>
              </div>
              <div class="ui-topic__prose fibel-prose">{rule.text}</div>
              <Show when={rule.example}>
                {(example) => (
                  <div class="k2-ui ui-v2-rule__example" role="img" aria-label={example().label} inert>
                    {example().view()}
                  </div>
                )}
              </Show>
              <Show when={rule.code}>
                {(code) => (
                  <div class="k2b-ui">
                    <DocCode title={code().title} code={code().source} language={code().language} copy />
                  </div>
                )}
              </Show>
              <p class="ui-v2-rule__check">{rule.check}</p>
            </section>
          )}
        </For>
        <section class="ui-v2-rule" aria-labelledby="check">
          <div class="ui-topic__heading fibel-prose">
            <h2 id="check">Check your screen</h2>
          </div>
          <div class="ui-topic__prose fibel-prose">
            <p>
              The rules whose names start with <code>v2-</code> run with <code>bun run check</code>. Call <code>measureV2Layout</code> in a
              browser test, once for the phone and once for the desktop.{" "}
              <a href={`${uiHome}/getting-started#check-what-you-built`}>Getting started</a> shows how to check a single screen from the
              terminal.
            </p>
          </div>
          <div class="k2b-ui">
            <DocCode title="A browser test" code={measureCode} language="ts" copy />
          </div>
        </section>
      </div>
    </UiArticle>
  );
}
