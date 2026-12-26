import { type Accessor, createSignal, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { ContextMenu, Dropdown, SortableList } from "../src/actions";
import { Chat } from "../src/chat";
import { FileTree } from "../src/content";
import Calendar from "../src/content/Calendar";
import { dialogCore } from "../src/feedback";
import {
  AutocompleteEditor,
  type Completion,
  DatePicker,
  EmojiPicker,
  MarkdownEditor,
  NumberInput,
  PeriodPicker,
  periodPresets,
  Select,
  TimeInput,
} from "../src/inputs";
import { AnchoredPopover, Discussion } from "../src/layout";
import { openFloatingWindow } from "../src/layout/FloatingWindow";
import { AvatarStack } from "../src/surfaces";
import { Dialog, Digest, Input, Menu, Pane, Popover, Table, Workspace } from "../src/v2";

// A window, a v2 dialog and a dialog of `dialogCore`, each with a field and one part, for escape-topmost.browser.test.ts.
// The two buttons below the part open the next one from there, so a test can put them above each other in any order.

export type Container = "window" | "dialog" | "classic";

const entries = [
  { label: "Newest first", action: () => {} },
  { label: "Locked", disabled: true, action: () => {} },
];
const trees = [
  { value: "alder", label: "Alder" },
  { value: "locked", label: "Locked", disabled: true },
];
const mention: Completion = { trigger: "@", suggest: () => [{ text: "@ada" }] };

function Held<T>(props: { value: T; children: (value: Accessor<T>, set: (value: T) => void) => JSX.Element }) {
  const [value, setValue] = createSignal(props.value);
  return <>{props.children(value, (next) => setValue(() => next))}</>;
}
const Rows = () => (
  <Held value={["Alder", "Birch", "Cedar"]}>
    {(rows, setRows) => (
      <SortableList
        items={rows()}
        itemKey={(row) => row}
        itemLabel={(row) => row}
        label="Trees"
        onMove={(key, index) => {
          const rest = rows().filter((row) => row !== key);
          rest.splice(index, 0, key);
          setRows(rest);
        }}
      >
        {(row, handle) => (
          <span data-row={row()}>
            {handle}
            {row()}
          </span>
        )}
      </SortableList>
    )}
  </Held>
);
/** A button that opens a surface at itself. */
const At = (props: { children: (anchor: Accessor<HTMLElement | undefined>, close: () => void) => JSX.Element }) => {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  return (
    <>
      <button type="button" onClick={(event) => setAnchor(event.currentTarget)}>
        Open
      </button>
      {props.children(anchor, () => setAnchor())}
    </>
  );
};
const clearing = (value: Accessor<string>, set: (value: string) => void) => (event: KeyboardEvent) => {
  if (event.key !== "Escape" || !value()) return;
  event.preventDefault();
  set("");
};
const questions = [1, 2, 3, 4, 5];

const parts = {
  none: () => <span />,
  panel: () => (
    <At>
      {(anchor, close) => (
        <AnchoredPopover anchor={anchor()} onClose={close} label="Panel">
          <p style={{ padding: "24px" }}>Panel text</p>
        </AnchoredPopover>
      )}
    </At>
  ),
  people: () => (
    <AvatarStack
      title="Here now"
      label="Open"
      people={[
        { id: "1", name: "Ada" },
        { id: "2", name: "Ben" },
      ]}
    />
  ),
  menu: () => (
    <Dropdown.Root items={entries}>
      <Dropdown.Trigger>Open</Dropdown.Trigger>
    </Dropdown.Root>
  ),
  searchMenu: () => (
    <Dropdown.Root search={{ label: "Find" }} items={entries}>
      <Dropdown.Trigger>Open</Dropdown.Trigger>
    </Dropdown.Root>
  ),
  period: () => <PeriodPicker value={null} presets={[periodPresets.today, periodPresets.thisMonth]} aria-label="Period" />,
  emoji: () => <At>{(anchor, close) => <EmojiPicker.Popover anchor={anchor()} onClose={close} onPick={() => {}} />}</At>,
  contextMenu: () => (
    <ContextMenu items={entries}>
      <button type="button">Open</button>
    </ContextMenu>
  ),
  select: () => <Select value={null} options={trees} aria-label="Tree" />,
  date: () => <DatePicker value={null} aria-label="Due" />,
  v2Menu: () => (
    <Menu
      label="Open"
      items={[
        { label: "Newest first", onClick: () => {} },
        { label: "Locked", disabled: true, onClick: () => {} },
      ]}
    />
  ),
  rows: Rows,
  rowsInPopover: () => <Popover label="Open" content={<Rows />} />,

  time: () => (
    <Held value={null as string | null}>{(value, set) => <TimeInput value={value()} onValueChange={set} aria-label="Field" />}</Held>
  ),
  number: () => <NumberInput value={3} appearance="plain" aria-label="Field" />,
  rename: () => <FileTree entries={[{ path: "notes.txt" }]} actions={{ rename: async () => {} }} />,
  search: () => (
    <Held value="">
      {(value, set) => <Input type="search" label="Field" value={value()} onInput={set} onKeyDown={clearing(value, set)} />}
    </Held>
  ),
  text: () => (
    <Held value="">{(value, set) => <Input multiline label="Field" value={value()} onInput={set} onKeyDown={clearing(value, set)} />}</Held>
  ),
  table: () => (
    <Table
      label="Receipts"
      rows={[{ id: "1", name: "Pallets" }]}
      rowKey={(row) => row.id}
      columns={[{ title: "Name", cell: (row) => row.name }]}
      expand={{ content: () => <Select value={null} options={trees} aria-label="Tree" /> }}
    />
  ),
  digest: () => (
    <Digest
      timeline
      activity={[
        {
          id: "1",
          text: "Changed",
          at: "2026-01-05",
          time: "10:00",
          detail: () => <Select value={null} options={trees} aria-label="Tree" />,
        },
      ]}
    />
  ),
  emojiPanel: () => <EmojiPicker onPick={() => {}} />,
  reply: () => <Discussion.Thread label="Thread" placeholder="Reply" submitLabel="Send" onSubmit={async () => {}} />,
  markdown: () => (
    <Held value="">
      {(value, set) => <MarkdownEditor value={value()} onValueChange={set} aria-label="Field" completions={[mention]} noToolbar />}
    </Held>
  ),
  editor: () => (
    <Held value="">
      {(value, set) => <AutocompleteEditor value={value()} onValueChange={set} aria-label="Field" completions={[mention]} />}
    </Held>
  ),
  suggestion: () => (
    <Chat.Composer
      value=""
      onValueChange={() => {}}
      onSubmit={() => {}}
      inputLabel="Field"
      suggestion={{ text: "Send it on Monday", onAccept: () => {}, onDismiss: () => {} }}
    />
  ),
  chapters: () => (
    <div style={{ height: "300px", display: "grid" }}>
      <Chat>
        <Chat.Timeline
          items={questions.map((id) => ({
            kind: "message",
            id: `q${id}`,
            role: "user",
            anchorId: id,
            content: <p style={{ height: "200px" }}>Question {id}</p>,
          }))}
          conversationKey="chapters"
          label="Chat"
          navigation={
            <Chat.Chapters
              chapters={questions.map((id) => ({ anchorId: id, title: `Question ${id}`, kind: "Message" }))}
              scrollToAnchor={() => true}
            />
          }
        />
      </Chat>
    </div>
  ),
  days: () => <Calendar view="month" date="2026-10-06" timeZone="UTC" events={[]} onSlotActivate={() => {}} />,
  hours: () => <Calendar view="day" date="2026-10-06" timeZone="UTC" events={[]} dayHours={[6, 22]} onSlotActivate={() => {}} />,
} satisfies Record<string, () => JSX.Element>;

export type Part = keyof typeof parts;

const [dialogPart, setDialogPart] = createSignal<Part>();

const Body = (props: { of: Container; part: Part }) => (
  <div style={{ padding: "8px", display: "grid", gap: "8px" }}>
    <input aria-label={`Subject of the ${props.of}`} />
    <div class="part">{parts[props.part]()}</div>
    <div>
      <button type="button" onClick={() => window.scene.open("window", window.scene.next)}>
        Next window
      </button>
      <button type="button" onClick={() => window.scene.open("dialog", window.scene.next)}>
        Next dialog
      </button>
    </div>
  </div>
);

declare global {
  interface Window {
    scene: {
      open: (container: Container, part: Part) => void;
      /** The part in what the next button opens. */
      next: Part;
    };
  }
}
window.scene = {
  next: "none",
  open: (container, part) => {
    if (container === "window")
      openFloatingWindow(() => <Body of="window" part={part} />, {
        title: "The window",
        rect: { x: 640, y: 40, width: 640, height: 700 },
      });
    else if (container === "dialog") setDialogPart(part);
    else void dialogCore.open(() => <Body of="classic" part={part} />, { ariaLabel: "The classic" });
  },
};

render(
  () => (
    <Workspace>
      <Pane label="Page">
        <p>Page</p>
        <Dialog title="The dialog" open={dialogPart() !== undefined} onOpenChange={(open) => !open && setDialogPart()} foot={<span />}>
          <Show when={dialogPart()} keyed>
            {(part) => <Body of="dialog" part={part} />}
          </Show>
        </Dialog>
      </Pane>
    </Workspace>
  ),
  document.getElementById("root")!,
);
