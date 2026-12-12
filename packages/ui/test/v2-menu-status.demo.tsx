import { Bar, Menu, Pane, Text, Workspace } from "../src/v2";

// A choice of versions in the bar of a pane, as the Code page's file view has it: each entry with the state of its
// version as a dot (the running one, one that waits, earlier ones), quiet words after its name that say when it ran,
// and a second line with who switched it on. The names are invented.

export function Demo() {
  return (
    <Workspace head={<Bar start={<Text type="lead">Dateien</Text>} />}>
      <Pane label="Dateien">
        <Bar
          start={<Text type="lead">Dateien</Text>}
          end={
            <Menu
              label="Version wählen"
              items={[
                {
                  title: "Versionen",
                  choice: "v6",
                  onChoose: () => {},
                  items: [
                    { label: "Version 7", value: "v7", status: "warn", aside: "bereit, noch aus", description: "Von Gustav, 25.11." },
                    {
                      label: "Version 6",
                      value: "v6",
                      status: "ok",
                      aside: "aktiv seit 24.11.",
                      description: "Eingeschaltet von Mara Lindqvist-Oberhausen",
                    },
                    {
                      label: "Version 5",
                      value: "v5",
                      status: "neutral",
                      aside: "18.11. bis 24.11.",
                      description: "Eingeschaltet von Ben",
                    },
                    { label: "Version 4", value: "v4", status: "neutral", aside: "nie aktiv" },
                  ],
                },
              ]}
            >
              Version 6 · aktiv
            </Menu>
          }
        />
        <Text>Die Dateien der Version.</Text>
      </Pane>
    </Workspace>
  );
}
