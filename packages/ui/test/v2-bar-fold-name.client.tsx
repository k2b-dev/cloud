import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Pane, Text, Workspace } from "../src/v2";

// A head whose buttons fold into "…" in a narrow column, each named in another way of the accessible name computation:
// by the nodes of `aria-labelledby` (a hidden one too, in their order), by `aria-label` over its words, by its words
// without what is hidden, and by `title` alone. "Zuerst" only stands before them, the one button a narrow head may keep.
// `window.__k2Rename` gives the last one another title, `window.__k2Reveal` shows the hidden words of "Archivieren".

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Rename?: (title: string) => void;
    __k2Reveal?: () => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("bar fold name: #root is missing");
const [title, setTitle] = createSignal("Speichern");
const [hidden, setHidden] = createSignal(true);
window.__k2Rename = setTitle;
window.__k2Reveal = () => setHidden(false);
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        head={
          <Bar
            start={
              <Text type="row" weight="strong">
                Rechnungen
              </Text>
            }
            end={
              <>
                <button type="button" class="k2-btn">
                  <span class="k2-btn-label">Zuerst</span>
                </button>
                <button type="button" class="k2-btn" id="open" aria-labelledby="open invoice">
                  <span class="k2-btn-label">Öffnen</span>
                </button>
                <button type="button" class="k2-btn" aria-labelledby="client invoice">
                  <span class="k2-btn-label">Eigene Wörter</span>
                </button>
                <button type="button" class="k2-btn" aria-label="Rechnung öffnen">
                  <span class="k2-btn-label">Öffnen</span>
                </button>
                <button type="button" class="k2-btn">
                  <span class="k2-icon" aria-hidden="true">
                    ×
                  </span>
                  <span class="k2-btn-label">
                    Archivieren
                    <span hidden={hidden()}> verborgen</span>
                    <span style={{ display: "none" }}> weg</span>
                    <span aria-hidden="true"> gezeichnet</span>
                    <span class="unseen"> alle</span>
                  </span>
                </button>
                <button type="button" class="k2-btn" title={title()}>
                  <span class="k2-icon" aria-hidden="true">
                    ✓
                  </span>
                </button>
              </>
            }
          />
        }
      >
        <Pane label="Rechnungen">
          <Text>
            <span id="invoice" aria-hidden="true">
              Rechnung 42
            </span>
            <span id="client" hidden>
              Lackfabrik
            </span>
          </Text>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
