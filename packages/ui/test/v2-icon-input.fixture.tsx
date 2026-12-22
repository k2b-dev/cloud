import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Dialog, Field, IconInput, Input, Setting } from "../src/v2";

// As in Grids, the glyph comes as a Tabler class while the application saves its short name.
const baseIcons = [
  { value: "database", icon: "ti ti-database", label: "Database", keywords: ["storage"] },
  { value: "currency-euro", icon: "ti ti-currency-euro", label: "Euro", keywords: ["money", "€"] },
];

export const IconForm = (props: { locale: string }) => {
  const [icon, setIcon] = createSignal<string | null>("ti ti-book");
  const [base, setBase] = createSignal<string | null>("database");
  const [dialog, setDialog] = createSignal(false);
  return (
    <LocaleProvider locale={props.locale}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.currentTarget.dataset.submitted = "";
        }}
      >
        <Setting label="Notebook" hint="In the sidebar" name="notebook" required>
          <IconInput value={icon()} onChange={setIcon} placeholder="Choose a symbol" />
        </Setting>
        <Field label="Base" name="base" error="Review the icon">
          <IconInput value={base()} options={baseIcons} onChange={setBase} clearable={false} />
        </Field>
        <Field label="Rail link" name="link" required>
          <IconInput value="ti ti-link" clearable={false} />
        </Field>
        <IconInput name="locked" label="Locked" value="ti ti-star" disabled />
        <Button onClick={() => setDialog(true)}>Edit chat</Button>
        <Button type="submit">Save</Button>
        <div id="change">{JSON.stringify(icon())}</div>
      </form>
      <Dialog title="Chat" open={dialog()} onOpenChange={setDialog} foot={<Button onClick={() => setDialog(false)}>Done</Button>}>
        <Field label="Name">
          <Input value="Team" />
        </Field>
        <Field label="Chat icon">
          <IconInput value="" />
        </Field>
      </Dialog>
    </LocaleProvider>
  );
};
