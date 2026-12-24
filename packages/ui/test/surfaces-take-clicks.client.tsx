import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import {
  AnchoredPopover,
  AutocompleteSelect,
  AvatarStack,
  Button,
  Combobox,
  ContextMenu,
  DatePicker,
  DateTimePicker,
  Dropdown,
  HoverCard,
  LocaleProvider,
  MultiSelectInput,
  PeriodPicker,
  periodPresets,
  prompts,
  RichSelect,
  Select,
} from "../src";

// The surfaces of the first generation that open above the page, one per address (`#dropdown`), on a page that takes no
// clicks itself (`body { pointer-events: none }` in the test). What a press inside the surface did lands in `__did`.

declare global {
  interface Window {
    __surfacesMounted?: boolean;
    __did?: string[];
  }
}

window.__did = [];
const did = (deed: string) => window.__did!.push(deed);
const towns = ["Aalen", "Biberach", "Crailsheim"].map((town) => ({ id: town, value: town, label: town }));
const now = new Date("2026-12-15T09:00:00Z");

const Panel = () => {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  return (
    <>
      <Button onClick={(event) => setAnchor(event.currentTarget)}>Open</Button>
      <AnchoredPopover label="Hint" anchor={anchor()} onClose={() => setAnchor(undefined)}>
        <Button onClick={() => did("remember")}>Remember</Button>
      </AnchoredPopover>
    </>
  );
};

const scenes: Record<string, () => JSX.Element> = {
  dropdown: () => (
    <Dropdown.Root items={[{ label: "Archive", action: () => did("archive") }]}>
      <Dropdown.Trigger>Open</Dropdown.Trigger>
    </Dropdown.Root>
  ),
  context: () => (
    <ContextMenu label="Order" items={[{ label: "Archive", action: () => did("archive") }]}>
      <div data-testid="area">A-1042</div>
    </ContextMenu>
  ),
  panel: Panel,
  dialog: () => (
    <Button onClick={() => void prompts.confirm("Go on?", { confirmText: "Yes" }).then((yes) => did(`answer:${yes}`))}>Open</Button>
  ),
  select: () => <Select label="Town" options={towns} value={null} onValueChange={(value) => did(String(value))} />,
  multiple: () => <MultiSelectInput label="Towns" options={towns} value={[]} onValueChange={(values) => did(values.join())} />,
  rich: () => <RichSelect label="Town" items={towns} value={null} onValueChange={(value) => did(String(value))} />,
  combobox: () => <Combobox label="Town" fetchData={async () => towns} onSelect={(option) => did(option.label)} />,
  autocomplete: () => (
    <AutocompleteSelect label="Town" value={null} search={async () => ({ options: towns })} onValueChange={(value) => did(String(value))} />
  ),
  date: () => <DatePicker label="Due" value="2026-12-15" onValueChange={(value) => did(String(value))} />,
  moment: () => <DateTimePicker label="Due" value="2026-12-15T09:00" onValueChange={(value) => did(String(value).slice(0, 10))} />,
  period: () => (
    <PeriodPicker
      label="Due"
      value={null}
      now={now}
      presets={[periodPresets.thisMonth]}
      onValueChange={(value) => did(value && "preset" in value ? value.preset : "range")}
    />
  ),
  card: () => (
    <HoverCard.Trigger title="Details" content="Facts" actions={<Button onClick={() => did("report")}>Report</Button>}>
      Open
    </HoverCard.Trigger>
  ),
  people: () => <AvatarStack title="Here now" label="Open" people={[{ id: "jana", name: "Jana Berger", onSelect: () => did("jana") }]} />,
};

const root = document.getElementById("root");
if (!root) throw new Error("surfaces: #root is missing");
render(() => <LocaleProvider locale="en">{scenes[location.hash.slice(1)]!()}</LocaleProvider>, root);
window.__surfacesMounted = true;
