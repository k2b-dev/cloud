import { render } from "solid-js/web";
import { DateTimeInput, Field, Input, Select } from "../src/v2";

const Fields = (props: { variant?: "subtle" }) => (
  <div>
    <Input
      id={props.variant}
      onCommit={(value) => (document.title = value)}
      variant={props.variant}
      label="Versand"
      value="25,90"
      inputMode="decimal"
      align="end"
      end="€"
    />
    <Input variant={props.variant} label="Telefon" type="tel" placeholder="Nummer ergänzen" />
    <Input variant={props.variant} label="Hinweis" multiline rows={2} value={"Oben\nUnten"} />
    <Input variant={props.variant} label="Name" />
    <Input variant={props.variant} label="Ort" disabled value="Berlin" />
    <Field label="E-Mail" error="Adresse prüfen">
      <Input variant={props.variant} type="email" value="lena@" />
    </Field>
  </div>
);
const root = document.getElementById("root");
if (root)
  render(
    () => (
      <>
        <Fields variant="subtle" />
        <Fields />
        <Select variant="subtle" label="Zustand" options={["Neu", "Gebraucht"]} value="Neu" />
        <Field label="Lager" error="Lager wählen">
          <Select options={["Halle 1", "Halle 2"]} value="Halle 1" />
        </Field>
        <Field label="Abholung" error="Die Abholung liegt vor der Rechnung">
          <DateTimeInput value="2026-12-15T09:30" />
        </Field>
        <Field label="Rückgabe">
          <DateTimeInput value="2026-12-16T10:00" />
        </Field>
      </>
    ),
    root,
  );
