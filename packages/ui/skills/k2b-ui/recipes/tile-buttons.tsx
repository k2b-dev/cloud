// Recipe: a tile for a button or a choice. The parent chooses three columns when there is room.
import { Bar, Inline, Pane, Section, SectionBody, StatusRow, Text, TileButton, Workspace } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";

const places = [
  { name: "Shop", icon: "building-store", description: "In the showroom" },
  { name: "Warehouse", icon: "building-warehouse", description: "For pickup" },
  { name: "Workshop", icon: "tools", description: "For repair" },
];

export default function Dispatch() {
  const [place, setPlace] = createSignal("Shop");
  const [receipt, setReceipt] = createSignal(true);
  const [photos, setPhotos] = createSignal(false);
  const [report, setReport] = createSignal(false);
  const [preview, setPreview] = createSignal(false);
  const [result, setResult] = createSignal("No document created");
  const summary = (label: string) =>
    [label, place(), receipt() && "Receipt", photos() && "Photos", place() === "Workshop" && report() && "Inspection report"]
      .filter(Boolean)
      .join(" · ");
  return (
    <Workspace head={<Bar start={<Text type="body">Prepare pickup</Text>} />}>
      <Pane label="Pickup" status={<StatusRow lead={preview() ? summary("Preview") : result()} />}>
        <Section title="Location">
          <SectionBody>
            <div role="radiogroup" aria-label="Location">
              <Inline wrap>
                <For each={places}>
                  {(item) => (
                    <TileButton
                      type="radio"
                      name="place"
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
        <Section title="Include">
          <Inline wrap>
            <TileButton
              type="checkbox"
              icon="receipt"
              label="Receipt"
              description="Attach as PDF"
              checked={receipt()}
              onChange={setReceipt}
            />
            <TileButton
              type="checkbox"
              icon="photo"
              label="Photos"
              description="Attach as images"
              checked={photos()}
              onChange={setPhotos}
            />
            <TileButton
              type="checkbox"
              icon="certificate"
              label="Inspection report"
              description="Only in the workshop"
              disabled={place() !== "Workshop"}
              checked={place() === "Workshop" && report()}
              onChange={setReport}
            />
          </Inline>
        </Section>
        <Section title="Create document">
          <Inline wrap>
            <For
              each={[
                { label: "Invoice", icon: "file-invoice", description: "For a sale" },
                { label: "Delivery note", icon: "truck-delivery", description: "For the handover" },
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
            <TileButton icon="printer" label="Print preview" pressed={preview()} onClick={() => setPreview(!preview())} />
          </Inline>
        </Section>
      </Pane>
    </Workspace>
  );
}
