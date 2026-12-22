import { createSignal } from "solid-js";
import { Bar, Button, Canvas, Field, Input, Pane, Popover, Table, Text, Workspace } from "../src/v2";

export const QueryPane = (props: { sideButton?: boolean }) => {
  const [mode, setMode] = createSignal("SELECT 1");
  return (
    <Pane
      label="SQL"
      head={props.sideButton ? <Bar end={<Button opensSide>Schema</Button>} /> : undefined}
      footFixed={mode() === "fixed"}
      foot={
        mode() === "SELECT 2" ? (
          <Button>Speichern</Button>
        ) : (
          <Bar
            start={mode() === "end only" ? undefined : <Text type="meta">Nur lesend</Text>}
            end={
              mode() === "start only" ? undefined : (
                <Popover variant="text" content={<Text>Die Ausgabe ist begrenzt.</Text>}>
                  Bis zu 10.000 Zeilen
                </Popover>
              )
            }
          />
        )
      }
    >
      <Field label="Abfrage">
        <Input value={mode()} onInput={setMode} />
      </Field>
      {mode().startsWith("table") ? (
        <Table
          label="Ergebnis"
          rows={Array.from({ length: mode() === "table long" ? 30 : 1 }, (_, index) => String(index + 1))}
          columns={[{ title: "Zeile", cell: (row) => row }]}
        />
      ) : (
        <Canvas label="Ergebnis" height={360}>
          <pre>1</pre>
        </Canvas>
      )}
    </Pane>
  );
};

export const Demo = () => (
  <Workspace>
    <QueryPane />
  </Workspace>
);
