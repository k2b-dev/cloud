import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Menu, Pane, Workspace } from "../src/v2";

// A note's text and its toolbar's text style menu (`Menu keepFocus`, test of src/v2/menu-keep-focus.browser.test.ts):
// it holds three styles, a submenu "Liste" and a choice "Abstand". `window.__k2Styles` is every style chosen,
// `window.__k2TextBlurs` every time the text lost the focus.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Styles: string[];
    __k2TextBlurs: number;
  }
}

window.__k2Styles = [];
window.__k2TextBlurs = 0;
const root = document.getElementById("root");
if (!root) throw new Error("menu keep focus: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Notiz">
          <div style={{ display: "flex", gap: "8px", padding: "8px 16px" }}>
            <Menu
              keepFocus
              label="Textstil"
              items={[
                ...["Text", "Überschrift 1", "Überschrift 2"].map((label) => ({
                  label,
                  onClick: () => window.__k2Styles.push(label),
                })),
                {
                  label: "Liste",
                  items: ["Punkte", "Nummern"].map((label) => ({ label, onClick: () => window.__k2Styles.push(label) })),
                },
                {
                  title: "Abstand",
                  choice: "normal",
                  onChoose: (value: string) => window.__k2Styles.push(`Abstand ${value}`),
                  items: [
                    { label: "Eng", value: "eng" },
                    { label: "Normal", value: "normal" },
                  ],
                },
              ]}
            >
              Textstil
            </Menu>
          </div>
          <textarea
            aria-label="Notiz"
            style={{ margin: "0 16px", height: "200px" }}
            onBlur={() => {
              window.__k2TextBlurs += 1;
            }}
          >
            Kühlkette prüfen
          </textarea>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
