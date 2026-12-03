import { Bar, Button, Menu, Pane, Text } from "../src/v2";

// The deeds of an article and of an order in menus with their sections side by side (`Menu columns`, look A of
// cloud/menu-fancy): a tile in the app's colour names each section, a quiet key stands at the end. The article's menu
// has five sections in two rows, the order's three in one. Each deed lands in `window.__menuDeeds`. The names are
// invented.

declare global {
  interface Window {
    __menuDeeds?: string[];
  }
}

const item = (label: string, icon: string, meta?: string) => ({
  label,
  icon,
  meta,
  onClick: () => {
    window.__menuDeeds = [...(window.__menuDeeds ?? []), label];
  },
});

export function Demo() {
  return (
    <Pane label="Artikel 4711">
      <Bar
        start={<Text weight="strong">Eichenplatte, geölt</Text>}
        end={
          <>
            <Menu
              label="Mehr zur Bestellung"
              columns={3}
              items={[
                {
                  title: "Bestellung",
                  icon: "receipt",
                  items: [item("Bearbeiten", "pencil", "E"), item("Kopieren", "copy"), item("Stornieren", "x")],
                },
                {
                  title: "Versand und Geld",
                  icon: "truck",
                  items: [item("Versand starten", "truck"), item("Etikett nachdrucken", "printer"), item("Zahlung erfassen", "cash")],
                },
                { title: "Ansehen", icon: "eye", items: [item("Kundenakte", "user"), item("Belege", "files")] },
              ]}
            />
            <Menu
              label="Mehr zum Artikel"
              columns={3}
              items={[
                { title: "Artikel", icon: "box", items: [item("Bearbeiten", "pencil", "E"), item("Duplizieren", "copy", "⌘D")] },
                {
                  title: "Lager",
                  icon: "building-warehouse",
                  items: [item("Umlagern", "arrows-exchange", "U"), item("Inventur", "list-check")],
                },
                { title: "Preis", icon: "tag", items: [item("Preis ändern", "tag", "P"), item("Rabatt", "discount")] },
                {
                  title: "Verkauf",
                  icon: "shopping-bag",
                  items: [item("Auf eBay stellen", "world"), item("Im Laden zeigen", "building-store")],
                },
                { title: "Ansehen", icon: "eye", items: [item("Verlauf", "history", "H"), item("Fotos", "photo")] },
              ]}
            />
            <Menu
              label="Mehr in vier Spalten"
              columns={4}
              items={[
                { title: "Artikel", icon: "box", items: [item("Bearbeiten", "pencil")] },
                { title: "Lager", icon: "building-warehouse", items: [item("Umlagern", "arrows-exchange")] },
                { title: "Preis", icon: "tag", items: [item("Preis ändern", "tag")] },
                { title: "Ansehen", icon: "eye", items: [item("Verlauf", "history")] },
              ]}
            />
            <Menu
              label="Mehr mit Sperren"
              columns={3}
              items={[
                { title: "Eins", icon: "box", items: [item("A1", "box"), { ...item("A2", "box"), disabled: true }, item("A3", "box")] },
                { title: "Zwei", icon: "box", items: [{ ...item("B1", "box"), disabled: true }, item("B2", "box"), item("B3", "box")] },
                {
                  title: "Drei",
                  icon: "box",
                  items: [
                    { ...item("C1", "box"), description: "Eine längere Beschreibung, die in der Spalte auf zwei Zeilen umbricht." },
                    item("C2", "box"),
                    { ...item("C3", "box"), disabled: true },
                  ],
                },
              ]}
            />
          </>
        }
      />
      <Text>Bestand 14 Stück · 89,00 €</Text>
      {/* a narrow bar folds its buttons into its "…", which lays its sections in columns */}
      <div style={{ width: "300px" }}>
        <Bar
          start={<Text weight="strong">Kasten</Text>}
          end={
            <>
              <Button icon="pencil" onClick={() => {}}>
                Bearbeiten
              </Button>
              <Button icon="copy" onClick={() => {}}>
                Duplizieren
              </Button>
              <Menu
                label="Mehr im Kasten"
                columns={2}
                items={[
                  { title: "Lager", icon: "building-warehouse", items: [item("Umlagern", "arrows-exchange")] },
                  { title: "Ansehen", icon: "eye", items: [item("Verlauf", "history")] },
                ]}
              />
            </>
          }
        />
      </div>
    </Pane>
  );
}
