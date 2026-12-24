import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Chip, Facts, Inline, Menu, Pane, Popover, Text, Workspace } from "../src/v2";

// Ghost and text buttons with words that start a value (`flush`), as Cloud's people picker, Grids' record and Core's model
// choice draw them: a value column with a line of text, a picker whose "Hinzufügen" wraps to the next line under its
// chips, one that follows a chip on the same line, a "Datei hinzufügen" alone, a picker in a line inside a line (no
// padding on either), a model menu as the value of `Facts`, the same right to left, and a button directly in the
// pane's column. The test measures where their words stand.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

/** The search a picker opens, made inside the render for each picker. */
const search = () => <Text>Suche</Text>;
const root = document.getElementById("root");
if (!root) throw new Error("ghost flush: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Datensatz">
          {/* the column stands inside the pane's edge, as a record's values do */}
          <div id="column" style={{ width: "260px", display: "grid", gap: "12px", margin: "16px 24px" }}>
            <Text>Anna Berg</Text>
            <div id="wrapped">
              <Inline wrap>
                <Chip remove={{ name: "Ada Lovelace entfernen", onClick: () => {} }}>Ada Lovelace</Chip>
                <Chip remove={{ name: "Grace Hopper entfernen", onClick: () => {} }}>Grace Hopper</Chip>
                <Popover title="Personen" variant="ghost" flush icon="plus" content={search()}>
                  Hinzufügen
                </Popover>
              </Inline>
            </div>
            <div id="beside">
              <Inline wrap>
                <Chip>Ada</Chip>
                <Popover title="Personen" variant="ghost" flush icon="plus" content={search()}>
                  Hinzufügen
                </Popover>
              </Inline>
            </div>
            <div id="text">
              <Button variant="text" flush>
                Kontakt ändern
              </Button>
            </div>
            <div id="alone">
              <Button variant="ghost" flush icon="upload">
                Datei hinzufügen
              </Button>
            </div>
            {/* a picker in a line inside a line, neither with padding: both let its surface and ring through */}
            <div id="nested">
              <Inline>
                <Inline>
                  <Popover title="Personen" variant="ghost" flush icon="plus" content={search()}>
                    Hinzufügen
                  </Popover>
                </Inline>
                <Button>Freigeben</Button>
              </Inline>
            </div>
            {/* a model menu as a fact's value: a small button, with the same 7 px inset */}
            <div id="facts">
              <Facts
                items={[
                  { label: "Anbieter", value: "Mistral" },
                  {
                    label: "Modell",
                    value: (
                      <Menu label="Anderes Modell" variant="ghost" flush items={[{ label: "Mistral Large" }, { label: "Mistral Small" }]}>
                        Mistral Medium
                      </Menu>
                    ),
                  },
                  {
                    label: "Ansprechperson",
                    value: (
                      <Button variant="text" flush>
                        Person wählen
                      </Button>
                    ),
                  },
                ]}
              />
            </div>
          </div>
          <div id="rtl" dir="rtl" style={{ width: "260px", display: "grid", gap: "12px", margin: "16px 24px" }}>
            <Text>آنا برگ</Text>
            <div id="rtl-text">
              <Button variant="text" flush>
                تغییر نام
              </Button>
            </div>
            <div id="rtl-alone">
              <Inline wrap>
                <Button variant="ghost" flush icon="upload">
                  افزودن پرونده
                </Button>
              </Inline>
            </div>
            <div id="rtl-nested">
              <Inline>
                <Inline>
                  <Popover title="افراد" variant="ghost" flush icon="plus" content={search()}>
                    افزودن
                  </Popover>
                </Inline>
                <Button>اشتراک</Button>
              </Inline>
            </div>
          </div>
          {/* directly in the pane's column: on its text edge, as the sentence above it */}
          <Text>Noch keine Datei.</Text>
          <Button variant="ghost" flush icon="upload">
            Datei wählen
          </Button>
          <Button variant="text" flush>
            Ordner öffnen
          </Button>
          {(
            [
              ["ghost", "Selbstabholung"],
              ["ghost", "DHL Paket International"],
              ["text", "DHL Paket International"],
            ] as const
          ).map(([variant, label]) => (
            <div class="shipping" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;width:280px">
              <span>Versandart</span>
              <span>
                <Menu variant={variant} flush items={[{ title: "", choice: "x", onChoose: () => {}, items: [{ value: "x", label }] }]}>
                  {label}
                </Menu>
              </span>
            </div>
          ))}
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
