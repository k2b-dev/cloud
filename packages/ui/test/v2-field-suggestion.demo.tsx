import { createSignal } from "solid-js";
import { DateInput, Field, type FieldSuggestion, Input, Pane, Section, Select, SuggestionGroup, TimeInput, Workspace } from "../src/v2";

// A receipt AI is reading: four certain values for empty fields (the amount's owner applies a change a moment later),
// one unsure, one beside the person's own long note, one beside a value the owner keeps fixed, one still being read,
// one taken over before, and a field without a suggestion. "Übernehmen" writes through each control's own change; the
// owner only marks what was taken over. `data-writes` and `data-reports` count what reached the owner.
const read: Record<string, { value: string; low?: string }> = {
  amount: { value: "128,40" },
  date: { value: "2026-11-26" },
  supplier: { value: "nord" },
  time: { value: "09:30" },
  number: { value: "2026-4471", low: "Die vorletzte Ziffer ist schwer zu lesen: 7 oder 1." },
  note: { value: "Büromaterial für das Lager in der Hafenstraße, Lieferung vom 26. November in zwei Kartons" },
  cost: { value: "4700" },
  method: { value: "Überweisung" },
};

export function Demo() {
  const [values, setValues] = createSignal<Record<string, string>>({ note: "Für das Lager", method: "Überweisung" });
  const [taken, setTaken] = createSignal<ReadonlySet<string>>(new Set(["method"]));
  const [writes, setWrites] = createSignal<readonly string[]>([]);
  const [reports, setReports] = createSignal<readonly string[]>([]);
  const take = (ids: readonly string[]) => {
    setReports((now) => [...now, ids.join("+")]);
    setTaken((now) => new Set([...now, ...ids]));
  };
  const offer = (id: string): FieldSuggestion => {
    const found = read[id]!;
    return found.low
      ? { id, state: "ready", value: found.value, confidence: "low", reason: found.low, accepted: taken().has(id) }
      : { id, state: "ready", value: found.value, confidence: "high", accepted: taken().has(id) };
  };
  const value = (id: string) => values()[id] ?? "";
  const set = (id: string) => (next: string) => {
    setWrites((now) => [...now, id]);
    setValues((now) => ({ ...now, [id]: next }));
  };
  // this owner answers a moment later, as one that asks a server first
  const later = (id: string) => (next: string) => {
    setWrites((now) => [...now, id]);
    setTimeout(() => setValues((now) => ({ ...now, [id]: next })), 150);
  };
  return (
    <Workspace>
      <Pane label="Beleg">
        <span hidden data-writes={writes().join(" ")} data-reports={reports().join(" ")} />
        <SuggestionGroup title="KI hat 8 Felder aus Beleg 2026-4471.pdf gelesen" source="KI" onAcceptAll={take}>
          <Section title="Beleg">
            <Field label="Betrag" optional="EUR" suggestion={offer("amount")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("amount")} onInput={later("amount")} placeholder="0,00" />
            </Field>
            <Field.Row>
              <Field label="Rechnungsdatum" suggestion={offer("date")} onSuggestionAccept={(id) => take([id])}>
                <DateInput value={value("date")} onInput={set("date")} placeholder="TT.MM.JJJJ" />
              </Field>
              <Field label="Uhrzeit" suggestion={offer("time")} onSuggestionAccept={(id) => take([id])}>
                <TimeInput value={value("time")} onInput={set("time")} placeholder="HH:MM" />
              </Field>
            </Field.Row>
            <Field label="Lieferant" suggestion={offer("supplier")} onSuggestionAccept={(id) => take([id])}>
              <Select
                options={[
                  { value: "nord", label: "Bürobedarf Nord" },
                  { value: "sued", label: "Druckerei Süd" },
                ]}
                value={value("supplier") || undefined}
                onChange={set("supplier")}
                placeholder="Lieferant wählen"
              />
            </Field>
            <Field label="Belegnummer" suggestion={offer("number")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("number")} onInput={set("number")} />
            </Field>
            <Field.Row>
              <Field label="Notiz" suggestion={offer("note")} onSuggestionAccept={(id) => take([id])}>
                <Input value={value("note")} onInput={set("note")} />
              </Field>
              <Field label="Kostenstelle" suggestion={offer("cost")} onSuggestionAccept={(id) => take([id])}>
                <Input value="4711" />
              </Field>
            </Field.Row>
            <Field label="Fällig am" suggestion={{ id: "due", state: "loading" }}>
              <DateInput value={value("due")} onInput={set("due")} placeholder="TT.MM.JJJJ" />
            </Field>
            <Field label="Zahlungsart" suggestion={offer("method")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("method")} onInput={set("method")} />
            </Field>
            <Field label="Verwendungszweck" optional="optional">
              <Input value={value("purpose")} onInput={set("purpose")} />
            </Field>
          </Section>
        </SuggestionGroup>
      </Pane>
    </Workspace>
  );
}
