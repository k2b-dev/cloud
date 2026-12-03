import { Bar, Menu, Pane, Text } from "../src/v2";

// The deeds of an order in one menu, its sections side by side (`Menu columns`), as an order's "…" in a goods app has
// them. The names are invented.

const item = (label: string, icon: string) => ({ label, icon, onClick: () => {} });

export function Demo() {
  return (
    <Pane label="Bestellung 10482">
      <Bar
        start={<Text weight="strong">Bestellung 10482 · Lindqvist</Text>}
        end={
          <>
            <Menu
              label="Mehr zur Bestellung"
              columns={3}
              items={[
                {
                  title: "Bestellung",
                  items: [item("Bearbeiten", "pencil"), item("Kopieren", "copy"), item("Teilen", "share"), item("Stornieren", "x")],
                },
                {
                  title: "Versand und Geld",
                  items: [
                    item("Versand starten", "truck"),
                    item("Etikett nachdrucken", "printer"),
                    item("Rechnung erstellen", "file-invoice"),
                    item("Zahlung erfassen", "cash"),
                  ],
                },
                { title: "Ansehen", items: [item("Kundenakte", "user"), item("Verlauf", "history"), item("Belege", "files")] },
              ]}
            />
            <Menu
              label="Mehr zum Artikel"
              columns={3}
              items={[
                { title: "Artikel", items: [item("Bearbeiten", "pencil"), item("Duplizieren", "copy")] },
                { title: "Lager", items: [item("Umlagern", "arrows-exchange"), item("Inventur", "list-check")] },
                { title: "Preis", items: [item("Preis ändern", "tag"), item("Rabatt", "discount")] },
                { title: "Verkauf", items: [item("Auf eBay stellen", "world"), item("Im Laden zeigen", "building-store")] },
                { title: "Ansehen", items: [item("Verlauf", "history"), item("Fotos", "photo")] },
              ]}
            />
          </>
        }
      />
      <Text>Drei Abschnitte in drei Spalten, und fünf Abschnitte in zwei Zeilen mit einer Linie dazwischen.</Text>
    </Pane>
  );
}
