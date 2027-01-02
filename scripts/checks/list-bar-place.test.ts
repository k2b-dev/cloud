import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { ruleWith } from "./list-bar-place";

const UI = `import { Bar, Button, Canvas, Cells, Empty, FilterBar, Notice, Pane, Section, StatusRow, Table, Text } from "@k2b/ui/v2";`;

/** `searchInHead`: the pages of the demo application that may keep their search in the head. */
const check = async (files: Record<string, string>, searchInHead: string[] = []) => {
  const rule = ruleWith(searchInHead.map((name) => `apps/cloud/services/demo/src/${name}`));
  const root = await mkdtemp(join(tmpdir(), "cloud-list-bar-place-"));
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => void lines.push(line);
  try {
    for (const [name, content] of Object.entries(files)) {
      const path = join(root, "apps/cloud/services/demo/src", name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return {
      findings: findings.map(
        (finding) =>
          `${relative(join(root, "apps/cloud/services/demo/src"), finding.file ?? "")}:${finding.line} ${/`[^`]+`/.exec(finding.message)?.[0]}`,
      ),
      messages: findings.map((finding) => finding.message),
      counted: lines.join("\n"),
    };
  } finally {
    console.log = log;
    await rm(root, { recursive: true, force: true });
  }
};

test("the wrong page is named with its line and the right place, the right page passes", async () => {
  const wrong = await check({
    "Wrong.tsx": [
      UI,
      "export const Wrong = () => (",
      "  <Pane",
      '    label="Runs"',
      "    status={",
      "      <>",
      "        <FilterBar query={query} state={state()} onChange={change} />",
      '        <StatusRow lead="12 runs" />',
      "      </>",
      "    }",
      "  >",
      "    <Cells />",
      '    <Table label="Runs" rows={rows()} />',
      "  </Pane>",
      ");",
    ].join("\n"),
  });
  expect(wrong.findings).toEqual(["Wrong.tsx:5 `Pane status`"]);
  expect(wrong.messages[0]).toContain("hand it to `Pane controls`");

  const right = await check({
    "Right.tsx": [
      UI,
      "export const Right = () => (",
      '  <Pane label="Runs" status={<StatusRow lead="12 runs" />} above={<Cells />} controls={<FilterBar query={query} />}>',
      '    <Show when={!failed()} fallback={<Empty text="Nothing" />}>',
      '      <Table label="Runs" rows={rows()} />',
      "    </Show>",
      "    <Bar start={<Text>Page 1</Text>} />",
      "  </Pane>",
      ");",
    ].join("\n"),
  });
  expect(right).toEqual({ findings: [], messages: [], counted: "" });
});

test("nothing stands between the bar and the list, also not in a component, a function, a wrapper or the bar's own place", async () => {
  const { findings } = await check({
    "Between.tsx": [
      UI,
      'import Note from "./Note";',
      "const count = () => <Text>12 runs</Text>;",
      "const bar = () => <FilterBar query={query} />;",
      "export const Notices = () => (",
      '  <Pane label="A" controls={bar()}>',
      "    <Show when={late()}>",
      "      <Notice>Late</Notice>",
      "    </Show>",
      '    <Table label="A" />',
      "  </Pane>",
      ");",
      'export const Called = () => <Pane label="B" controls={bar()}>{count()}<Table label="B" /></Pane>;',
      'export const Own = () => <Pane label="C" controls={bar()}><Note /><Table label="C" /></Pane>;',
      'export const Drawn = () => <Pane label="D" controls={bar()}><Canvas label="D"><div><b>{total()}</b> runs</div><table /></Canvas></Pane>;',
      'export const Heading = () => <Pane label="E" controls={bar()}><Section title="Runs"><Table label="E" /></Section></Pane>;',
      "export const Beside = () => (",
      '  <Pane label="F" controls={<>',
      "    {bar()}",
      '    <StatusRow lead="12 runs" />',
      "  </>}>",
      '    <Table label="F" />',
      "  </Pane>",
      ");",
    ].join("\n"),
    "Note.tsx": "export default function Note() {\n  return <p>12 runs</p>;\n}\n",
  });
  expect(findings.sort()).toEqual([
    "Between.tsx:14 `<Note>`",
    "Between.tsx:15 `<div>`",
    "Between.tsx:16 `Section`",
    "Between.tsx:20 `<StatusRow>`",
    "Between.tsx:3 `Text`",
    "Between.tsx:8 `Notice`",
  ]);
});

test("the bar is followed through the frames and the parts of an application", async () => {
  const frame = [
    UI,
    "export default function Frame(props) {",
    "  return <Pane label={props.title} status={props.status} controls={props.controls}>{props.children}</Pane>;",
    "}",
  ].join("\n");
  const { findings } = await check({
    "Frame.tsx": frame,
    "Filters.tsx": `${UI}\nexport const Filters = () => <FilterBar query={query} />;\n`,
    "Good.tsx": `${UI}\nimport Frame from "./Frame";\nimport { Filters } from "./Filters";\nexport const Good = () => <Frame title="A" controls={<Filters />}><Table label="A" /></Frame>;\n`,
    "Bad.tsx": [
      UI,
      'import Frame from "./Frame";',
      'import { Filters } from "./Filters";',
      'export const Late = () => <Frame title="B" controls={<Filters />}>',
      "  <Notice>Late</Notice>",
      '  <Table label="B" />',
      "</Frame>;",
    ].join("\n"),
    "Top.tsx": `${UI}\nimport { Filters } from "./Filters";\nexport const Top = () => <Pane label="C"><Filters /><Table label="C" /></Pane>;\n`,
  });
  expect(findings.sort()).toEqual(["Bad.tsx:5 `Notice`", "Top.tsx:3 `Pane`"]);
});

test("the bar is found behind another name, a result taken apart and a plain property; where the trail ends, the rule says so", async () => {
  const page = (bar: string, lines: string[] = [], more = "") =>
    [UI, ...lines, `export const Page = () => {`, more, `  return <Pane label="A" ${bar}><Cells /><Table label="A" /></Pane>;`, "};"].join(
      "\n",
    );
  const { findings, messages } = await check({
    "Taken.tsx": page("status={bar}", [], "const tools = () => ({ bar: <FilterBar query={query} /> }); const { bar } = tools();"),
    "Renamed.tsx": page("status={own}", [], "const tools = () => ({ bar: <FilterBar query={query} /> }); const { bar: own } = tools();"),
    "Called.tsx": page(
      "status={bar()}",
      ["function tools() { return { bar: () => <FilterBar query={query} /> }; }"],
      "const { bar } = tools();",
    ),
    "Plain.tsx": page("above={parts.bar}", [], "const parts = { bar: <FilterBar query={query} /> };"),
    "Alias.tsx": page("status={<Filters query={query} />}", ['import { FilterBar as Filters } from "@k2b/ui/v2";']),
    "Constant.tsx": page("status={<Filters query={query} />}", ["const Filters = FilterBar;"]),
    "Lost.tsx": page("", [], "keep(<FilterBar query={query} />);"),
  });
  expect(findings.sort()).toEqual([
    "Alias.tsx:5 `Pane status`",
    "Called.tsx:5 `Pane status`",
    "Constant.tsx:5 `Pane status`",
    "Lost.tsx:3 `Pane controls`",
    "Plain.tsx:4 `Pane above`",
    "Renamed.tsx:4 `Pane status`",
    "Taken.tsx:4 `Pane status`",
  ]);
  expect(messages.find((message) => message.startsWith("This rule cannot read"))).toContain("write it into `Pane controls` itself");
});

test("nothing stands beside the bar or before the list, whatever draws it", async () => {
  const more = `import { Chart, Disclosure, Input, Row } from "@k2b/ui/v2";\nconst bar = () => <FilterBar query={query} />;`;
  const between = (part: string) =>
    `${UI}\n${more}\nexport const Page = () => <Pane label="A" controls={bar()}>${part}<Table label="A" /></Pane>;`;
  const beside = (part: string) =>
    `${UI}\n${more}\nexport const Page = () => <Pane label="A" controls={<>{bar()}${part}</>}><Table label="A" /></Pane>;`;
  const late = "const late = () => <Notice>Late</Notice>;\nconst Late = () => <Notice>Late</Notice>;\n";
  const wrong = {
    "Chart.tsx": between('<Canvas label="Days"><Chart kind="line" /></Canvas>'),
    "OwnChart.tsx": `${between("<Days />")}\nconst Days = () => <Section><Canvas label="Days"><div class="days"><Chart kind="line" /></div></Canvas></Section>;`,
    "Disclosure.tsx": between('<Disclosure title="More"><Text>12 runs</Text></Disclosure>'),
    "Row.tsx": between('<Row lines={["12 runs"]} />'),
    "Input.tsx": between('<Input label="Year" />'),
    "Map.tsx": between("{notes().map((note) => <Notice>{note}</Notice>)}"),
    "BesideShow.tsx": beside("<Show when={late()}><Notice>Late</Notice></Show>"),
    "BesideCall.tsx": late + beside("{late()}"),
    "BesideOwn.tsx": late + beside("<Late />"),
  };
  const { findings } = await check(wrong);
  expect([...new Set(findings.map((finding) => finding.split(":")[0]))].sort()).toEqual(Object.keys(wrong).sort());
  // rows and groups that repeat are the list
  const right = await check({
    "Rows.tsx": `${UI}\n${more}\nexport const Page = () => <Pane label="A" controls={bar()}>{rows().map((row) => <Row lines={[row.name]} />)}</Pane>;`,
    "Groups.tsx": `${UI}\n${more}\nexport const Page = () => <Pane label="A" controls={bar()}><For each={days()}>{(day) => <Disclosure title={day}><Table label="A" /></Disclosure>}</For></Pane>;`,
  });
  expect(right.findings).toEqual([]);
});

test("a search in the head has its list right below it; only a page that is named may still keep something permanent between them", async () => {
  const more = `import { Figures, HeadSearch, Input, VirtualList, Workspace } from "@k2b/ui/v2";\nimport { Hero, Late } from "./parts";`;
  const page = (between: string, head = '<HeadSearch label="Search" />') =>
    `${UI}\n${more}\nexport const Page = () => <Pane label="A" head={<Bar end={${head}} />}>${between}<Table label="A" /></Pane>;`;
  const parts = `${UI}\nexport const Hero = () => <Canvas label="A"><p>{total()}</p></Canvas>;\nexport const Late = () => <Show when={late()}><Notice>Late</Notice></Show>;\n`;
  const wrong = {
    "Books.tsx": page("<Figures />"),
    "Mailboxes.tsx": page('<Section title="Overview"><Text>12</Text></Section>'),
    "Own.tsx": page("<Show when={admin()}><Hero /></Show>"),
    "Field.tsx": page("<Cells />", '<Input type="search" label="Search" />'),
    "Shell.tsx": `${UI}\n${more}\nconst head = () => <Bar end={<HeadSearch label="Search" />} />;\nexport const Page = () => <Workspace head={head()}><Pane label="A"><Cells /><VirtualList label="A" /></Pane></Workspace>;`,
  };
  const { findings, messages } = await check({ ...wrong, "parts.tsx": parts });
  expect(findings.map((finding) => finding.split(":")[0]).sort()).toEqual(Object.keys(wrong).sort());
  expect(messages[0]).toContain("put the search into a `FilterBar` in `Pane controls`");

  // what passes may stand there, and so may anything on a page without a list
  const right = await check({
    "parts.tsx": parts,
    "Right.tsx": page(""),
    "Passing.tsx": page(
      '<Late /><Notice>Late</Notice><Show when={offset() > 0}><Bar start={<Button href="/">From the start</Button>} /></Show>',
    ),
    "NoList.tsx": page("<Cells />").replace('<Table label="A" />', '<Empty text="Nothing" />'),
  });
  expect(right.findings).toEqual([]);

  // one page is named: it passes, the next one does not, and a name that is no longer needed does not either
  const files = { "Books.tsx": wrong["Books.tsx"], "parts.tsx": parts };
  expect((await check(files, ["Books.tsx"])).findings).toEqual([]);
  expect((await check({ ...files, "Seventh.tsx": wrong["Own.tsx"] }, ["Books.tsx"])).findings).toEqual(["Seventh.tsx:4 `<Hero>`"]);
  const changed = await check({ "Books.tsx": page("") }, ["Books.tsx", "Gone.tsx"]);
  expect(changed.messages).toHaveLength(2);
  expect(changed.messages[0]).toContain("remove this page from `SEARCH_IN_HEAD`");
});

test("a search field of its own is refused in the status, in `above` and before the figures, also through a component", async () => {
  const more = `import { Input } from "@k2b/ui/v2";\nimport { KeyCells, ListSearch, OpsChart } from "./parts";`;
  const parts = `${UI}\nimport { Chart, Input } from "@k2b/ui/v2";\nexport const ListSearch = (props) => <Input type="search" label={props.label} />;\nexport const KeyCells = () => <Cells />;\nexport const OpsChart = () => <Section title="Keys"><Chart kind="bar" /></Section>;\n`;
  const field = '<Input type="search" label="Search" />';
  const own = '<ListSearch label="Search" />';
  const pane = (attributes: string, children = "") => `<Pane label="A" ${attributes}>${children}<Table label="A" /></Pane>`;
  const page = (drawn: string) => `${UI}\n${more}\nexport const Page = () => (\n  ${drawn}\n);`;
  const wrong = {
    "Above.tsx": page(pane(`above={<>${field}<Cells /></>}`)),
    "Beside.tsx": page(`<Workspace>${field}${pane("above={<Cells />}")}</Workspace>`),
    "First.tsx": page(pane("", `${field}<Cells />`)),
    "Row.tsx": page(pane(`status={<StatusRow lead="12" filters={${field}} />} above={<Cells />}`)),
    "Status.tsx": page(pane(`status={${field}}`)),
    // the page of the Valkey prefixes, with its search before the figures
    "ValkeyAbove.tsx": page(pane(`above={<>${own}<KeyCells /><Show when={rows().length > 0}><OpsChart /></Show></>}`)),
    "ValkeyStatus.tsx": page(
      pane(`status={<>${own}<StatusRow lead="12" /></>} above={<><KeyCells /><Show when={rows().length > 0}><OpsChart /></Show></>}`),
    ),
  };
  const { findings, messages } = await check({ ...wrong, "parts.tsx": parts });
  expect(findings.sort()).toEqual([
    "Above.tsx:4 `Pane above`",
    "Beside.tsx:4 `Pane`",
    "First.tsx:4 `Pane`",
    "Row.tsx:4 `Pane status`",
    "Status.tsx:4 `Pane status`",
    "ValkeyAbove.tsx:4 `Pane above`",
    "ValkeyStatus.tsx:4 `Pane status`",
  ]);
  expect(messages[0]).toContain("put it into a `FilterBar` in `Pane controls`");

  const right = await check({
    "parts.tsx": parts,
    "Bar.tsx": page(pane(`above={<KeyCells />} controls={<FilterBar search={${own}} />}`)),
    "Row.tsx": page(pane(`status={<StatusRow lead="12" filters={${field}} />}`)),
    "Layer.tsx": page(pane(`status={<Popover panel={${field}}>Add</Popover>} above={<Cells />}`)),
  });
  expect(right.findings).toEqual([]);
});

test("every tab of a page is looked at, whatever the order of the branches", async () => {
  const page = (branches: string) =>
    [
      UI,
      'import { Input, Workspace } from "@k2b/ui/v2";',
      "export const Clients = (props) => {",
      '  const list = () => <Pane.Split><Pane label="Clients"><Cells /><Table label="Clients" /></Pane><Pane detail label="One"><Cells /><Table label="Uses" /></Pane></Pane.Split>;',
      '  const setup = () => <Pane label="Setup"><Section title="Setup"><Text>Steps</Text></Section></Pane>;',
      `  return <Workspace head={<Bar end={<Input type="search" label="Search" />} />}>{${branches}}</Workspace>;`,
      "};",
    ].join("\n");
  const { findings } = await check({
    "ListFirst.tsx": page('props.tab === "clients" ? list() : setup()'),
    "SetupFirst.tsx": page('props.tab === "setup" ? setup() : list()'),
  });
  expect(findings.sort()).toEqual(["ListFirst.tsx:4 `Cells`", "SetupFirst.tsx:4 `Cells`"]);
});

test("a view with several lists or none says so at its place, and is counted", async () => {
  const page = (comment: string, place = "status") =>
    [
      UI,
      "export const View = () => (",
      "  <Pane",
      '    label="Sync"',
      `    ${comment}`,
      `    ${place}={<FilterBar query={query} />}`,
      "  >",
      '    <Table label="One" />',
      '    <Table label="Two" />',
      "  </Pane>",
      ");",
    ].join("\n");
  const said = await check({ "View.tsx": page("// list-bar: several lists – the applications and the schedules") });
  expect(said.findings).toEqual([]);
  expect(said.counted).toContain("1 view(s) keep the bar above all");
  expect(said.counted).toContain("View.tsx:6 list-bar: several lists – the applications and the schedules");

  // without the reason, or where the bar stands right anyway, the comment does not hold
  expect((await check({ "View.tsx": page("// list-bar: several lists") })).findings).toEqual(["View.tsx:6 `Pane status`"]);
  expect((await check({ "View.tsx": page("// list-bar: no list – only charts", "controls") })).findings).toEqual([
    "View.tsx:6 `Pane controls`",
  ]);
});
