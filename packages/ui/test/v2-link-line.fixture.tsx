import { createSignal, type JSX, Show } from "solid-js";
import {
  Avatar,
  Bar,
  Board,
  Button,
  Check,
  Chip,
  Digest,
  Dot,
  Empty,
  Facts,
  Field,
  FilterBar,
  Hit,
  Icon,
  Inline,
  Input,
  List,
  Mark,
  Notice,
  Pane,
  Prose,
  RecordHead,
  Row,
  Section,
  Steps,
  Table,
  Text,
  Workspace,
} from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// Every place a link can stand in, and whether its line shows at rest under a mouse: `alone` (none) or `sentence`. The
// links of a case lead to `#<its id>`, so a test finds them without a word of the page.

export type LinkCase = { id: string; name: string; line: "alone" | "sentence"; view: () => JSX.Element };

const query = defineListQuery({
  key: "orders",
  fields: { overdue: field.bool({ label: "Overdue", labels: { yes: "Yes", no: "No" } }) },
  sort: { fixed: { field: "date", direction: "asc", label: "Date" } },
});
const fact = (value: JSX.Element) => <Facts items={[{ label: "Customer", value }]} />;
const table = (cell: () => JSX.Element, icon?: string) => (
  <Table
    label="Orders"
    rows={["A-1007"]}
    rowKey={(row) => row}
    columns={[
      { title: "Order", width: { min: 80, default: 110 }, cell: (row) => row },
      { title: "Customer", width: { min: 120, default: 240 }, cell, icon: icon ? () => icon : undefined },
    ]}
  />
);
const summed = (head: () => JSX.Element, sum: () => JSX.Element) => (
  <Table
    label="Grouped with sums"
    rows={["A-1007"]}
    rowKey={(row) => row}
    group={() => ({ key: "lea", head, sums: { paid: sum } })}
    columns={[
      { title: "Order", cell: (row) => row },
      { id: "paid", title: "Paid", align: "end", cell: () => "€64.90" },
    ]}
  />
);
const LONG = "Harbour Street Joinery and Restoration Workshop of the Northern District, second building behind the old customs house";

export const linkCases: readonly LinkCase[] = [
  // a value alone
  { id: "fact", name: "A fact", line: "alone", view: () => fact(<Text href="#fact">Lea Sommer</Text>) },
  {
    id: "fact-copy",
    name: "A fact with a copy button and a hint",
    line: "alone",
    view: () => (
      <Facts items={[{ label: "Email", value: <Text href="#fact-copy">lea@example.org</Text>, hint: "Work", copy: "lea@example.org" }]} />
    ),
  },
  {
    id: "fact-list",
    name: "Several links with commas",
    line: "alone",
    view: () =>
      fact(
        <>
          <Text href="#fact-list">Lea Sommer</Text>, <Text href="#fact-list">Jon Falk</Text> &amp; <Text href="#fact-list">Ada Holm</Text>
        </>,
      ),
  },
  {
    id: "fact-person",
    name: "A person before the name",
    line: "alone",
    view: () =>
      fact(
        <Inline>
          <Avatar name="Lea Sommer" decorative />
          <Text href="#fact-person">Lea Sommer</Text>
        </Inline>,
      ),
  },
  {
    id: "fact-end",
    name: "The end of a fact",
    line: "alone",
    view: () => <Facts items={[{ label: "Paid", value: "Transfer", end: <Text href="#fact-end">€64.90</Text> }]} />,
  },
  { id: "fact-long", name: "A long name over two lines", line: "alone", view: () => fact(<Text href="#fact-long">{LONG}</Text>) },
  {
    id: "fact-hit",
    name: "A hit of the search in it",
    line: "alone",
    view: () =>
      fact(
        <Text href="#fact-hit">
          Harbour <Hit>Street</Hit> Joinery
        </Text>,
      ),
  },
  {
    id: "fact-icon",
    name: "A symbol before the words",
    line: "alone",
    view: () =>
      fact(
        <Text href="#fact-icon" icon="map-pin">
          3 Harbour Street
        </Text>,
      ),
  },
  {
    id: "head-meta",
    name: "The line under a name",
    line: "alone",
    view: () => <RecordHead name="Order A-1007" meta={<Text href="#head-meta">Lea Sommer</Text>} />,
  },
  {
    id: "head-fact",
    name: "A fact of a head",
    line: "alone",
    view: () => (
      <RecordHead name="Order A-1008" facts={[{ label: "Contract", value: <Text href="#head-fact">CT-12</Text>, hint: "2026" }]} />
    ),
  },
  {
    id: "head-id",
    name: "An identifier in a head's bar",
    line: "alone",
    view: () => <Bar start={<RecordHead name="Order" ids={[{ label: "Customer", value: "4711", href: "#head-id" }]} />} />,
  },
  { id: "cell", name: "A cell", line: "alone", view: () => table(() => <Text href="#cell">Lea Sommer</Text>) },
  {
    id: "cell-sign",
    name: "A cell that leads with a sign",
    line: "alone",
    view: () => table(() => <Text href="#cell-sign">Lea Sommer</Text>, "user"),
  },
  {
    id: "group-head",
    name: "The head of a group of rows",
    line: "alone",
    view: () => (
      <Table
        label="Grouped"
        rows={["A-1007"]}
        rowKey={(row) => row}
        group={() => ({ key: "lea", head: () => <Text href="#group-head">Lea Sommer</Text> })}
        columns={[{ title: "Order", cell: (row) => row }]}
      />
    ),
  },
  {
    id: "group-sums",
    name: "The name and a sum of a group",
    line: "alone",
    view: () =>
      summed(
        () => <Text href="#group-sums">Lea Sommer</Text>,
        () => <Text href="#group-sums">€64.90</Text>,
      ),
  },
  {
    id: "row-line",
    name: "A line of a list that opens nothing",
    line: "alone",
    view: () => (
      <List label="Members">
        <Row lines={[<Text href="#row-line">Lea Sommer</Text>, "Purchasing"]} time="Today" />
      </List>
    ),
  },
  { id: "bar", name: "A bar", line: "alone", view: () => <Bar start={<Text href="#bar">All orders</Text>} /> },
  {
    id: "filter",
    name: "The shortcut of a filter bar",
    line: "alone",
    view: () => (
      <FilterBar
        query={query}
        state={query.parse("").state}
        history="manual"
        onChange={() => {}}
        quick={<Text href="#filter">3 overdue</Text>}
      />
    ),
  },
  {
    id: "mark",
    name: "A link that leads with its mark, anywhere",
    line: "alone",
    view: () => (
      <Text href="#mark">
        <Mark icon="star" /> Favourites
      </Text>
    ),
  },
  {
    id: "steps",
    name: "The quiet line of a step",
    line: "alone",
    view: () => (
      <Steps
        label="Delivery"
        items={[
          { label: "Paid", state: "done", meta: "Receipt 12", href: "#steps" },
          { label: "Sent", state: "next" },
        ]}
      />
    ),
  },
  {
    id: "fact-strong",
    name: "A fact in medium weight",
    line: "alone",
    view: () =>
      fact(
        <Text weight="medium">
          <Text href="#fact-strong">Lea Sommer</Text>
        </Text>,
      ),
  },
  {
    id: "fact-deep",
    name: "A person and a name in medium weight",
    line: "alone",
    view: () =>
      fact(
        <Inline>
          <Avatar name="Lea Sommer" decorative />
          <Text weight="medium">
            <Text href="#fact-deep">Lea Sommer</Text>
          </Text>
        </Inline>,
      ),
  },
  {
    id: "inline",
    name: "Things side by side in a cell",
    line: "alone",
    view: () =>
      table(() => (
        <Inline>
          <Text href="#inline">Lea Sommer</Text>
          <Chip>Admin</Chip>
          <Button variant="ghost" icon="copy" label="Copy" />
        </Inline>
      )),
  },
  {
    id: "row-end",
    name: "The end of a row",
    line: "alone",
    view: () => (
      <List label="Payments">
        <Row
          lines={["Transfer"]}
          end={
            <>
              <Dot status="ok" />
              <Text href="#row-end">Receipt 12</Text>
            </>
          }
        />
      </List>
    ),
  },
  {
    id: "foot",
    name: "The foot of a board",
    line: "alone",
    view: () => (
      <Board
        label="Empty"
        tiles={[]}
        foot={
          <Inline>
            <Text href="#foot">Imprint</Text>
            <Button variant="text">Arrange</Button>
          </Inline>
        }
      >
        {() => null}
      </Board>
    ),
  },
  {
    id: "text",
    name: "A text that holds only links",
    line: "alone",
    view: () =>
      fact(
        <Text>
          <Text href="#text">Orders</Text>, <Text href="#text">Archive</Text>
        </Text>,
      ),
  },
  {
    id: "own-alone",
    name: "An element of the application whose whole value is a link",
    line: "alone",
    view: () => (
      <div style={{ padding: "0 16px" }}>
        <Icon name="link" />{" "}
        <span data-link-alone="">
          <Text href="#own-alone">Project page</Text>
        </span>
      </div>
    ),
  },
  // in a sentence, or where nobody can tell
  {
    id: "words",
    name: "A text with words around the link",
    line: "sentence",
    view: () => (
      <Text>
        See the <Text href="#words">terms</Text> first.
      </Text>
    ),
  },
  {
    id: "last-word",
    name: "The link as the last word",
    line: "sentence",
    view: () => (
      <Text type="meta" muted>
        This key works for one app. <Text href="#last-word">Read the guide</Text>
      </Text>
    ),
  },
  {
    id: "fact-words",
    name: "A fact with words after the value",
    line: "sentence",
    view: () =>
      fact(
        <>
          <Text href="#fact-words">Felix Thal</Text> · today, 09:42
        </>,
      ),
  },
  {
    id: "fact-quiet",
    name: "A fact with quiet words before the value",
    line: "sentence",
    view: () =>
      fact(
        <>
          <Text muted>Order by</Text> <Text href="#fact-quiet">Lea Sommer</Text>
        </>,
      ),
  },
  {
    id: "fact-shown",
    name: "A fact whose words come from a condition",
    line: "sentence",
    view: () =>
      fact(
        <>
          <Show when={LONG.length > 0}>together with</Show> <Text href="#fact-shown">Jon Falk</Text>
        </>,
      ),
  },
  {
    id: "head-words",
    name: "A sentence under a name",
    line: "sentence",
    view: () => (
      <RecordHead
        name="Order A-1009"
        meta={
          <>
            Order by <Text href="#head-words">Lea Sommer</Text>
          </>
        }
      />
    ),
  },
  {
    id: "head-problem",
    name: "The problem of a record",
    line: "sentence",
    view: () => (
      <RecordHead
        name="Order A-1010"
        problem={
          <>
            One price is missing. <Text href="#head-problem">Check it</Text>
          </>
        }
      />
    ),
  },
  {
    id: "cell-sign-words",
    name: "A cell with a sign and a sentence",
    line: "sentence",
    view: () =>
      table(
        () => (
          <>
            Sent to <Text href="#cell-sign-words">Lea Sommer</Text>
          </>
        ),
        "send",
      ),
  },
  {
    id: "cell-words",
    name: "A cell with a sentence",
    line: "sentence",
    view: () =>
      table(() => (
        <>
          Sent to <Text href="#cell-words">Lea Sommer</Text>
        </>
      )),
  },
  {
    id: "row-words",
    name: "A line of a list with words",
    line: "sentence",
    view: () => (
      <List label="Mails">
        <Row
          lines={[
            "Timber sales",
            <>
              to <Text href="#row-words">Purchasing</Text> · today, 09:42
            </>,
          ]}
        />
      </List>
    ),
  },
  {
    id: "inline-words",
    name: "Bare words between things",
    line: "sentence",
    view: () => (
      <Inline>
        Paid by <Text href="#inline-words">Jon Falk</Text>
      </Inline>
    ),
  },
  {
    id: "notice",
    name: "A notice",
    line: "sentence",
    view: () => (
      <Notice tone="warn">
        Two orders wait for a price. <Text href="#notice">Open them</Text>
      </Notice>
    ),
  },
  {
    id: "event",
    name: "An event",
    line: "sentence",
    view: () => (
      <Digest.Event
        entry={{
          person: { name: "Jon Falk" },
          time: "09:42",
          text: (
            <>
              Pictures added to <Text href="#event">Harbour</Text>
            </>
          ),
        }}
      />
    ),
  },
  {
    id: "markdown",
    name: "Markdown, a note or a comment",
    line: "sentence",
    view: () => <Prose markdown="Read the [project brief](https://example.org/#markdown)." />,
  },
  {
    id: "check",
    name: "The words of a box to tick",
    line: "sentence",
    view: () => (
      <Check
        checked={false}
        onChange={() => {}}
        label={
          <>
            I accept the <Text href="#check">terms of service</Text>.
          </>
        }
      />
    ),
  },
  {
    id: "hint",
    name: "A hint below a field",
    line: "sentence",
    view: () => (
      <>
        <Field label="Key">
          <Input value="" onInput={() => {}} />
        </Field>
        <Text type="meta" muted>
          You find it in your <Text href="#hint">profile</Text>.
        </Text>
      </>
    ),
  },
  {
    id: "group-sums-words",
    name: "The name and a sum of a group with words",
    line: "sentence",
    view: () =>
      summed(
        () => (
          <>
            Orders by <Text href="#group-sums-words">Lea Sommer</Text>
          </>
        ),
        () => (
          <>
            about <Text href="#group-sums-words">€65</Text>
          </>
        ),
      ),
  },
  {
    id: "bar-dots",
    name: "A dot in an element between two links",
    line: "sentence",
    view: () => (
      <Bar
        start={
          <Inline>
            <Text href="#bar-dots">Orders</Text>
            <span aria-hidden="true">·</span>
            <Text href="#bar-dots">Archive</Text>
          </Inline>
        }
      />
    ),
  },
  {
    id: "two-parts",
    name: "Two links, each in a text of its own",
    line: "sentence",
    view: () =>
      fact(
        <>
          <Text weight="medium">
            <Text href="#two-parts">Lea Sommer</Text>
          </Text>
          ,{" "}
          <Text weight="medium">
            <Text href="#two-parts">Jon Falk</Text>
          </Text>
        </>,
      ),
  },
  {
    id: "strong",
    name: "A link in strong words of a sentence",
    line: "sentence",
    view: () => (
      <Text>
        Please read the{" "}
        <Text weight="strong">
          <Text href="#strong">terms</Text>
        </Text>{" "}
        first.
      </Text>
    ),
  },
  {
    id: "notice-strong",
    name: "A notice with a strong link",
    line: "sentence",
    view: () => (
      <Notice tone="warn">
        Two orders wait for a price.{" "}
        <Text weight="strong">
          <Text href="#notice-strong">Open them</Text>
        </Text>
      </Notice>
    ),
  },
  {
    id: "notice-inline",
    name: "A notice with a link in a line of its own",
    line: "sentence",
    view: () => (
      <Notice tone="warn">
        Two orders wait for a price.{" "}
        <Inline>
          <Text href="#notice-inline">Open them</Text>
        </Inline>
      </Notice>
    ),
  },
  {
    id: "notice-mark",
    name: "A notice that names a table with its mark",
    line: "sentence",
    view: () => (
      <Notice tone="warn">
        This view reads from{" "}
        <Inline>
          <Mark icon="table" />
          <Text href="#notice-mark">Orders</Text>
        </Inline>{" "}
        only.
      </Notice>
    ),
  },
  {
    id: "check-strong",
    name: "A box to tick with a link in medium weight",
    line: "sentence",
    view: () => (
      <Check
        checked={false}
        onChange={() => {}}
        label={
          <>
            I accept the{" "}
            <Text weight="medium">
              <Text href="#check-strong">terms</Text>
            </Text>
            .
          </>
        }
      />
    ),
  },
  {
    id: "own-strong",
    name: "A paragraph of the application",
    line: "sentence",
    view: () => (
      <div style={{ padding: "0 16px" }}>
        <p>
          The order of{" "}
          <Text weight="strong">
            <Text href="#own-strong">Lea Sommer</Text>
          </Text>{" "}
          is late.
        </p>
      </div>
    ),
  },
  {
    id: "inline-before",
    name: "Quiet words before the link, as things",
    line: "sentence",
    view: () => (
      <Inline>
        <Text muted>Order by</Text>
        <Text href="#inline-before">Lea Sommer</Text>
      </Inline>
    ),
  },
  {
    id: "inline-after",
    name: "Quiet words after the link, as things",
    line: "sentence",
    view: () => (
      <Inline>
        <Text href="#inline-after">Lea Sommer</Text>
        <Text muted>wrote this note yesterday</Text>
      </Inline>
    ),
  },
  {
    id: "inline-span",
    name: "Words in an element of the application",
    line: "sentence",
    view: () =>
      fact(
        <Inline>
          <span>Paid by</span>
          <Text href="#inline-span">Jon Falk</Text>
        </Inline>,
      ),
  },
  {
    id: "fact-person-words",
    name: "A person, words and a name",
    line: "sentence",
    view: () =>
      fact(
        <Inline>
          <Avatar name="Lea Sommer" decorative />
          <Text muted>Order by</Text>
          <Text href="#fact-person-words">Lea Sommer</Text>
        </Inline>,
      ),
  },
  {
    id: "cell-inline-words",
    name: "A cell with words as things",
    line: "sentence",
    view: () =>
      table(() => (
        <Inline>
          <Text muted>Sent to</Text>
          <Text href="#cell-inline-words">Lea Sommer</Text>
        </Inline>
      )),
  },
  {
    id: "bar-words",
    name: "A bar with words",
    line: "sentence",
    view: () => (
      <Bar
        start={
          <>
            <Text>3 orders by</Text>
            <Text href="#bar-words">Lea Sommer</Text>
          </>
        }
      />
    ),
  },
  {
    id: "bar-end-words",
    name: "The end of a bar with words",
    line: "sentence",
    view: () => (
      <Bar
        start={<Text>Orders</Text>}
        end={
          <>
            <Text muted>checked by</Text>
            <Text href="#bar-end-words">Lea Sommer</Text>
          </>
        }
      />
    ),
  },
  {
    id: "row-end-words",
    name: "The end of a row with words",
    line: "sentence",
    view: () => (
      <List label="Notes">
        <Row
          lines={["Harbour"]}
          end={
            <>
              <Text muted>written by</Text>
              <Text href="#row-end-words">Lea Sommer</Text>
            </>
          }
        />
      </List>
    ),
  },
  {
    id: "filter-words",
    name: "The shortcut of a filter bar with words",
    line: "sentence",
    view: () => (
      <FilterBar
        query={query}
        state={query.parse("").state}
        history="manual"
        onChange={() => {}}
        quick={
          <>
            <Text muted>3 orders by</Text>
            <Text href="#filter-words">Lea Sommer</Text>
          </>
        }
      />
    ),
  },
  {
    id: "column-strong",
    name: "A text or a line in a column, where nobody can tell",
    line: "sentence",
    view: () => (
      <>
        <Text>
          <Text href="#column-strong">Orders</Text>, <Text href="#column-strong">Archive</Text>
        </Text>
        <Inline>
          <Text href="#column-strong">Lea Sommer</Text>
          <Chip>Admin</Chip>
        </Inline>
      </>
    ),
  },
  { id: "column", name: "A text of its own in a column", line: "sentence", view: () => <Text href="#column">More about this place</Text> },
  {
    id: "own",
    name: "An element of the application",
    line: "sentence",
    view: () => (
      <div style={{ padding: "0 16px" }}>
        <span>
          <Icon name="link" /> <Text href="#own">Project page</Text>
        </span>
      </div>
    ),
  },
];

/** What a page says at first and later, such as a count that has loaded. */
const [loaded, setLoaded] = createSignal(false);
export const loadLate = setLoaded;
const late = (first: string) => () => (loaded() ? "12 orders by" : first);

/**
 * Words that come while the page is open, beside a link that stays. `first` is the line under a mouse before they come;
 * afterwards every link of a case has its line. `nothing`: the link comes with the words, and the place is empty before.
 */
export type LateCase = { id: string; first: "none" | "underline" | "nothing"; view: (words: () => string) => JSX.Element };
const ask = (id: string) => <Text href={`#late-${id}`}>Lea Sommer</Text>;
const beside = (id: string, words: () => string) => (
  <>
    <Text>{words()}</Text> {ask(id)}
  </>
);
const within = (id: string, words: () => string) => (
  <Text>
    {words()} {ask(id)}
  </Text>
);
const lateViews: readonly LateCase[] = [
  // in a part or an element beside the link, which counts as words from the start
  { id: "fact", first: "underline", view: (words) => fact(beside("fact", words)) },
  { id: "head", first: "underline", view: (words) => <RecordHead name="Order A-1011" meta={beside("head", words)} /> },
  {
    id: "row",
    first: "underline",
    view: (words) => (
      <List label="Notes">
        <Row lines={["Harbour", beside("row", words)]} />
      </List>
    ),
  },
  { id: "cell", first: "underline", view: (words) => table(() => beside("cell", words)) },
  { id: "bar", first: "underline", view: (words) => <Bar start={beside("bar", words)} /> },
  { id: "inline", first: "underline", view: (words) => fact(<Inline>{beside("inline", words)}</Inline>) },
  {
    id: "span",
    first: "underline",
    view: (words) =>
      fact(
        <>
          <span>{words()}</span> {ask("span")}
        </>,
      ),
  },
  {
    id: "show",
    first: "underline",
    view: (words) =>
      fact(
        <>
          <Text>
            <Show when={words()}>{(text) => <span>{text()}</span>}</Show>
          </Text>{" "}
          {ask("show")}
        </>,
      ),
  },
  // an empty `Inline` draws nothing, so the link stands alone until the words come as a new part
  {
    id: "new-inline",
    first: "none",
    view: (words) =>
      fact(
        <>
          <Inline>
            <Show when={loaded()}>
              <span>{words()}</span>
            </Show>
          </Inline>{" "}
          {ask("new-inline")}
        </>,
      ),
  },
  // one level deeper: a part that held only a link, in a place that said "alone"
  { id: "in-fact", first: "none", view: (words) => fact(within("in-fact", words)) },
  { id: "in-head", first: "none", view: (words) => <RecordHead name="Order A-1012" meta={within("in-head", words)} /> },
  { id: "in-cell", first: "none", view: (words) => table(() => within("in-cell", words)) },
  {
    id: "in-inline",
    first: "none",
    view: (words) =>
      fact(
        <Inline>
          <Avatar name="Lea Sommer" decorative />
          {words()}
          {ask("in-inline")}
        </Inline>,
      ),
  },
  { id: "in-both", first: "none", view: (words) => fact(<Inline>{within("in-both", words)}</Inline>) },
  {
    id: "in-show",
    first: "none",
    view: (words) =>
      fact(
        <Text>
          <Show when={loaded()}>
            <span>{words()}</span>
          </Show>{" "}
          {ask("in-show")}
        </Text>,
      ),
  },
  // the link beside such a part belongs to the same sentence
  {
    id: "in-beside",
    first: "underline",
    view: (words) =>
      fact(
        <>
          {ask("in-beside")}, {within("in-beside", words)}
        </>,
      ),
  },
];
/**
 * The places with nothing in them as the page opens. A closed `Show`, and an `Inline` without content, is "" on the
 * server and a function in the browser, so a part that asks the slot itself draws more there than the server sent.
 */
const emptyPlaces: Record<string, (content: () => JSX.Element) => JSX.Element> = {
  fact: (content) => fact(content()),
  "fact-end": (content) => <Facts items={[{ label: "Paid", value: "Transfer", end: content() }]} />,
  head: (content) => <RecordHead name="Order A-1013" meta={content()} />,
  "head-fact": (content) => <RecordHead name="Order A-1014" facts={[{ label: "Contract", value: content() }]} />,
  "head-bar": (content) => <Bar start={<RecordHead name="Order A-1015" meta={content()} />} />,
  row: (content) => (
    <List label="Notes">
      <Row lines={["Harbour", content()]} />
    </List>
  ),
  "row-meta": (content) => (
    <List label="Notes">
      <Row lines={["Harbour"]} meta={content()} />
    </List>
  ),
  "row-time": (content) => (
    <List label="Notes">
      <Row lines={["Harbour"]} time={content()} />
    </List>
  ),
  "row-end": (content) => (
    <List label="Notes">
      <Row lines={["Harbour"]} end={content()} />
    </List>
  ),
  cell: (content) => table(content),
  bar: (content) => <Bar start={content()} />,
  "bar-end": (content) => <Bar start="Orders" end={content()} />,
  filter: (content) => <FilterBar query={query} state={query.parse("").state} history="manual" onChange={() => {}} quick={content()} />,
  foot: (content) => (
    <Board label="Empty" tiles={[]} foot={content()}>
      {() => null}
    </Board>
  ),
  "group-name": (content) => summed(content, () => "€64.90"),
  "group-sum": (content) => summed(() => "Lea Sommer", content),
};
const emptyCases = Object.entries(emptyPlaces).flatMap(([place, view]) => [
  {
    id: `late-nothing-${place}-inline`,
    first: "nothing" as const,
    view: () =>
      view(() => (
        <Inline>
          {loaded() && <span>Order by</span>}
          {loaded() && ask(`nothing-${place}`)}
        </Inline>
      )),
  },
  {
    id: `late-nothing-${place}-show`,
    first: "nothing" as const,
    view: () =>
      view(() => (
        <Show when={loaded()}>
          <Text>Order by {ask(`nothing-${place}`)}</Text>
        </Show>
      )),
  },
]);
export const lateCases = [
  ...lateViews.flatMap(({ id, first, view }) => [
    { id: `late-${id}-dash`, first, view: () => view(late("–")) },
    { id: `late-${id}-empty`, first, view: () => view(late("")) },
  ]),
  ...emptyCases,
];

/** The rows that open as a whole, and the table's names. */
const Rows = () => (
  <>
    <Section title="Rows">
      <List label="Orders">
        <Row lines={["Order in a list", "Lea Sommer"]} href="#row-list" />
        <Row lines={["Pressed in a list"]} onOpen={() => {}} />
        <Row lines={["Opens nothing"]} />
        <Row lines={["Done task"]} href="#row-done" tick={{ done: true, onChange: () => {} }} />
      </List>
    </Section>
    <Section title="Tree">
      <List label="Folders" onExpandedChange={() => {}}>
        <Row value="a" level={1} expanded lines={["Folder in a tree"]} href="#row-tree" />
        <Row value="b" level={2} lines={["Folder below it"]} href="#row-below" />
      </List>
    </Section>
    <Section title="Names">
      <Table
        label="Names"
        rows={["Name in a table"]}
        rowKey={(row) => row}
        open={() => ({ href: "#row-table" })}
        columns={[
          { title: "Name", cell: (row) => row },
          { title: "State", cell: () => "Draft" },
        ]}
      />
    </Section>
    <Board label="Widgets" tiles={[{ id: "today", title: "Today", icon: "sun", size: "medium" }]}>
      {() => (
        <List label="Tasks">
          <Row lines={["Task on a board"]} href="#row-board" />
        </List>
      )}
    </Board>
  </>
);

export const LinkLineFixture = () => (
  <Workspace>
    <Pane label="Links">
      {linkCases.map((each) => (
        <Section title={each.name} id={`case-${each.id}`}>
          {each.view()}
        </Section>
      ))}
      <Rows />
      {lateCases.map((each) => (
        <Section title={each.id} id={each.id}>
          {each.view()}
        </Section>
      ))}
      <Section title="Nothing here">
        <Empty text="No order matches. You can {action}." inlineAction={{ label: "clear the search", onClick: () => {} }} />
      </Section>
    </Pane>
  </Workspace>
);
