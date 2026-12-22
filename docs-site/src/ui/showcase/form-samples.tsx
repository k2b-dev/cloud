// Every export stands on its own. The reference build extracts its function and the imports it uses.
import {
  Check,
  Choice,
  CodeField,
  CodeInput,
  ColorInput,
  Combobox,
  createDraft,
  DangerZone,
  DateInput,
  DatePicker,
  DateTimeInput,
  Dialog,
  Field,
  IconInput,
  ImageInput,
  Input,
  Pane,
  Rating,
  RowBox,
  SegmentedControl,
  Select,
  Setting,
  Slider,
  TagsInput,
  TimeInput,
  UnsavedBar,
} from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { createStore } from "solid-js/store";

export function TextInput() {
  return <Input label="Project name" placeholder="Project name" />;
}

export function SearchInput() {
  return <Input label="Search files" type="search" icon="search" placeholder="Search files" />;
}

export function PasswordInput() {
  return <Input label="Password" type="password" placeholder="Password" reveal autocomplete="off" />;
}

export function SubtleInput() {
  return <Input label="Project name" variant="subtle" value="Northwind" />;
}

export function DisabledInput() {
  return <Input label="Project name" value="Northwind" disabled />;
}

export function EmailInput() {
  const [email, setEmail] = createSignal("ada@");
  return (
    <Field
      label="Email address"
      hint="We’ll send the invitation here."
      error={email().includes("@") && email().split("@")[1] ? undefined : "Enter an address with a domain."}
    >
      <Input type="email" value={email()} onInput={setEmail} />
    </Field>
  );
}

export function Notes() {
  return <Input multiline label="Notes" placeholder="Add a note…" />;
}

export function ShortNotes() {
  return <Input multiline rows={1} label="Message" placeholder="Write a message…" />;
}

export function Quantity() {
  return <Input label="Quantity" type="number" min={1} max={100} value="12" />;
}

export function Unit() {
  return <Input label="Width" type="number" min={0} value="640" align="end" end="px" />;
}

export function Tags() {
  const [tags, setTags] = createSignal(["Design", "Review"]);
  return (
    <TagsInput
      label="Labels"
      value={tags()}
      onChange={setTags}
      suggestions={["Design", "Review", "Ready", "Draft"]}
      placeholder="Add a label"
    />
  );
}

export function VerificationCode() {
  return <CodeInput label="Verification code" length={6} autocomplete="off" />;
}

export function PairingCode() {
  return <CodeInput label="Pairing code" length={4} characters="alphanumeric" autocomplete="off" />;
}

export function Query() {
  const [text, setText] = createSignal("SELECT name\nFROM projects\nORDER BY name");
  const line = (source: string) =>
    source.split(/\b(SELECT|FROM|ORDER BY)\b/i).map((part, i) => (i % 2 ? <CodeField.Token kind="keyword">{part}</CodeField.Token> : part));
  return <CodeField label="Query" value={text()} onInput={setText} line={line} rows={4} />;
}

export function Checkbox() {
  return <Check label="Send a copy to me" checked />;
}

export function MixedCheckbox() {
  const [all, setAll] = createSignal<boolean | "mixed">("mixed");
  return <Check label="Select all" checked={all()} onChange={setAll} />;
}

export function Toggle() {
  return <Check label="Email notifications" switch checked />;
}

export function LockedToggle() {
  return <Check label="Automatic backups" switch disabled checked description="Managed by your team." />;
}

export function ProjectStatus() {
  return <Select label="Status" options={["Draft", "In review", "Approved"]} value="In review" />;
}

export function MultipleSelection() {
  const [days, setDays] = createSignal(["Monday", "Friday"]);
  return (
    <Select label="Days" multiple options={["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]} value={days()} onChange={setDays} />
  );
}

export function SearchCities() {
  const [city, setCity] = createSignal("");
  const cities = ["Berlin", "Bristol", "Copenhagen", "London", "Lisbon", "Oslo", "Tokyo"];
  return (
    <Combobox
      label="City"
      placeholder="Find a city"
      value={city()}
      onChange={setCity}
      load={async (query) => ({
        items: cities.filter((name) => name.toLowerCase().includes(query.toLowerCase())).map((name) => ({ value: name, label: name })),
      })}
    />
  );
}

export function DeliveryOptions() {
  return <Choice label="Delivery" name="delivery" options={["Pickup", "Shipping"]} value="Pickup" />;
}

export function WorkingDays() {
  return <Choice label="Days" name="days" multiple inline options={["Mo", "Tu", "We", "Th", "Fr"]} value={["Mo", "Fr"]} />;
}

export function Format() {
  return <SegmentedControl label="Image format" value="PNG" options={["JPEG", "PNG", "WebP"].map((value) => ({ value, label: value }))} />;
}

export function Day() {
  return <DateInput label="Due date" value="2026-09-16" />;
}

export function Hour() {
  return <TimeInput label="Start time" value="09:30" />;
}

export function Appointment() {
  return <DateTimeInput label="Appointment" value="2026-09-16T09:30" />;
}

export function Calendar() {
  const [day, setDay] = createSignal("2026-09-16");
  return <DatePicker label="Due date" value={day()} onPick={setDay} timeZone="UTC" autoFocus={false} />;
}

export function Zoom() {
  const [zoom, setZoom] = createSignal(75);
  return <Slider label="Zoom" min={25} max={150} step={5} value={zoom()} onChange={setZoom} resetValue={100} unit="%" />;
}

export function Stars() {
  return <Rating label="Rate this article" value={4} />;
}

export function ReadonlyRating() {
  return <Rating readOnly value={3} />;
}

export function Swatches() {
  const [color, setColor] = createSignal("#2465ed");
  return (
    <ColorInput
      label="Accent"
      value={color()}
      onChange={setColor}
      compact
      swatches={["#2465ed", "#7c3aed", "#d5456e", "#d97706", "#109c77"]}
    />
  );
}

export function HexColor() {
  const [color, setColor] = createSignal("#109c77");
  return <ColorInput label="Accent" value={color()} onChange={setColor} />;
}

export function PickIcon() {
  return <IconInput label="Icon" value="ti ti-sun" clearable />;
}

export function ChooseImage() {
  const [image, setImage] = createSignal<string | null>(null);
  return <ImageInput label="Profile picture" round value={image()} onChange={setImage} />;
}

export function LabelAndHint() {
  return (
    <Field label="Display name" hint="Shown next to your comments." required>
      <Input placeholder="Your name" />
    </Field>
  );
}

export function Preference() {
  return (
    <Pane label="Notifications">
      <Setting label="Weekly summary" hint="Every Monday morning.">
        <Check label="Weekly summary" labelHidden switch checked />
      </Setting>
    </Pane>
  );
}

export function EditableRows() {
  const [rows, setRows] = createStore([{ name: "Paper" }, { name: "Ink" }]);
  return (
    <RowBox
      label="Supplies"
      rows={rows}
      rowName="Item"
      empty="No items yet."
      columns={[{ label: "Item", cell: (row, index) => <Input value={row.name} onInput={(value) => setRows(index(), "name", value)} /> }]}
      onAdd={() => setRows(rows.length, { name: "" })}
      onRemove={(index) => setRows(rows.filter((_, i) => i !== index))}
    />
  );
}

export function Draft() {
  const draft = createDraft({ name: "Northwind" });
  return (
    <Pane label="Project settings">
      <Field label="Project" hint="Edit the name to reveal the save bar.">
        <Input value={draft.value().name} onInput={(name) => draft.set("name", name)} />
      </Field>
      <UnsavedBar draft={draft} onSave={(value) => value} />
    </Pane>
  );
}

export function RemoveProject() {
  const [removed, setRemoved] = createSignal(false);
  async function remove() {
    if (
      await Dialog.confirm({
        title: "Remove the sample?",
        description: "This only affects this preview.",
        confirm: "Remove",
        cancel: "Cancel",
      })
    )
      setRemoved(true);
  }
  return (
    <Show when={!removed()} fallback={<span role="status">Sample removed. Reset the preview to restore it.</span>}>
      <DangerZone
        label="Project actions"
        items={[{ title: "Remove project", text: "Remove this sample from the preview.", action: { label: "Remove", onClick: remove } }]}
      />
    </Show>
  );
}
