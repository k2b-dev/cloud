import { createSignal } from "solid-js";
import { Bar, Button, closeSide, Dialog, HeadSearch, Input, Pane, Row, Tabs, Text, Workspace } from "../src/v2";

export const SideForm = () => {
  const [paid, setPaid] = createSignal(false);
  const [preview, setPreview] = createSignal(false);
  let note!: HTMLInputElement | HTMLTextAreaElement;
  return (
    <Workspace>
      <Pane>
        <Pane.Split>
          <Pane head={<Bar end={<Button opensSide>Details</Button>} />} />
          <Pane
            side={{ from: 1340 }}
            label="Details"
            width={{ fixed: 360 }}
            head={
              <Bar
                start={
                  <Tabs
                    label="Ansichten"
                    items={[
                      { label: "Offen", current: !paid(), onClick: () => setPaid(false) },
                      { label: "Bezahlt", current: paid(), onClick: () => setPaid(true) },
                    ]}
                  />
                }
                end={<HeadSearch label="Belege suchen" />}
              />
            }
            status={<Bar start={<Text>{paid() ? "Bezahlt im Dezember" : "Offene Belege"}</Text>} />}
            foot={<Button onClick={(event) => closeSide(event.currentTarget)}>Übernehmen</Button>}
            footFixed
          >
            <Input label="Notiz" ref={note} />
            <Bar
              start={<Button onClick={() => setPreview(true)}>Vorschau</Button>}
              end={<Button onClick={() => closeSide(note)}>Fertig</Button>}
            />
            <Dialog
              title="Vorschau"
              open={preview()}
              onOpenChange={setPreview}
              foot={<Button onClick={() => setPreview(false)}>OK</Button>}
            >
              <Text>Beleg</Text>
            </Dialog>
            {Array.from({ length: 40 }, (_, i) => (
              <Row lines={[`Beleg ${i + 1}`]} />
            ))}
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
};
