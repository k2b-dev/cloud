// Recipe: a tile for a button or a choice. The parent chooses three columns when there is room.
import { Bar, Inline, Pane, Section, SectionBody, StatusRow, Text, TileButton, Workspace } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";

const places = [
  { name: "Laden", icon: "building-store", description: "Im Verkaufsraum" },
  { name: "Lager", icon: "building-warehouse", description: "Zur Abholung" },
  { name: "Werkstatt", icon: "tools", description: "Zur Reparatur" },
];

export default function Dispatch() {
  const [place, setPlace] = createSignal("Laden");
  const [receipt, setReceipt] = createSignal(true);
  const [photos, setPhotos] = createSignal(false);
  const [report, setReport] = createSignal(false);
  const [preview, setPreview] = createSignal(false);
  const [result, setResult] = createSignal("Kein Beleg erstellt");
  const summary = (label: string) =>
    [label, place(), receipt() && "Quittung", photos() && "Fotos", place() === "Werkstatt" && report() && "Prüfbericht"]
      .filter(Boolean)
      .join(" · ");
  return (
    <Workspace head={<Bar start={<Text type="body">Abholung vorbereiten</Text>} />}>
      <Pane label="Abholung" status={<StatusRow lead={preview() ? summary("Vorschau") : result()} />}>
        <Section title="Ort">
          <SectionBody>
            <div role="radiogroup" aria-label="Ort">
              <Inline wrap>
                <For each={places}>
                  {(item) => (
                    <TileButton
                      type="radio"
                      name="ort"
                      value={item.name}
                      checked={place() === item.name}
                      onChange={setPlace}
                      icon={item.icon}
                      label={item.name}
                      description={item.description}
                    />
                  )}
                </For>
              </Inline>
            </div>
          </SectionBody>
        </Section>
        <Section title="Mitschicken">
          <Inline wrap>
            <TileButton
              type="checkbox"
              icon="receipt"
              label="Quittung"
              description="Als PDF anhängen"
              checked={receipt()}
              onChange={setReceipt}
            />
            <TileButton
              type="checkbox"
              icon="photo"
              label="Fotos"
              description="Als Bilder anhängen"
              checked={photos()}
              onChange={setPhotos}
            />
            <TileButton
              type="checkbox"
              icon="certificate"
              label="Prüfbericht"
              description="Nur in der Werkstatt"
              disabled={place() !== "Werkstatt"}
              checked={place() === "Werkstatt" && report()}
              onChange={setReport}
            />
          </Inline>
        </Section>
        <Section title="Beleg erstellen">
          <Inline wrap>
            <For
              each={[
                { label: "Rechnung", icon: "file-invoice", description: "Für einen Verkauf" },
                { label: "Lieferschein", icon: "truck-delivery", description: "Für die Übergabe" },
              ]}
            >
              {(kind) => (
                <TileButton
                  icon={kind.icon}
                  label={kind.label}
                  description={kind.description}
                  onClick={() => {
                    setPreview(false);
                    setResult(summary(kind.label));
                  }}
                />
              )}
            </For>
            <TileButton icon="printer" label="Druckvorschau" pressed={preview()} onClick={() => setPreview(!preview())} />
          </Inline>
        </Section>
      </Pane>
    </Workspace>
  );
}
