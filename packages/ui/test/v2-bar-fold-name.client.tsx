import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Pane, Text, Workspace } from "../src/v2";

// A head whose buttons fold into "…" in a narrow column, each named in another way of the accessible name computation:
// by the nodes of `aria-labelledby` (a hidden one too, in their order), by `aria-label` over its words, by its words
// without what is hidden, and by `title` alone. "Zuerst" only stands before them, the one button a narrow head may keep.
// Images say their `alt`, a drawing its own `title` (not its `desc`); one shown only for the look says nothing, unless
// a label of its own overrules that role. `window.__k2Uncover` lifts `aria-hidden` from the drawn word of "Archivieren",
// `window.__k2Reveal` shows its hidden word, `window.__k2Rename` gives the last button another title, and
// `window.__k2Retitle` gives the image another `alt`, `window.__k2Redraw` the drawing another `title`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Rename?: (title: string) => void;
    __k2Reveal?: () => void;
    __k2Uncover?: () => void;
    __k2Retitle?: (words: string) => void;
    __k2Redraw?: (words: string) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("bar fold name: #root is missing");
const [title, setTitle] = createSignal("Speichern");
const [hidden, setHidden] = createSignal(true);
window.__k2Rename = setTitle;
const [drawn, setDrawn] = createSignal(true);
window.__k2Reveal = () => setHidden(false);
window.__k2Uncover = () => setDrawn(false);
const [figure, setFigure] = createSignal("PDF");
const [drawing, setDrawing] = createSignal("PDF");
window.__k2Retitle = setFigure;
window.__k2Redraw = setDrawing;
const picture = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/%3E";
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
                    <span aria-hidden={drawn() ? "true" : undefined}> gezeichnet</span>
                    <span class="unseen"> alle</span>
                  </span>
                </button>
                <button type="button" class="k2-btn">
                  <img src={picture} alt={figure()} width="16" height="16" />
                  <img src={picture} alt="Zierde" role="presentation" width="16" height="16" />
                  <span class="k2-btn-label">öffnen</span>
                </button>
                <button type="button" class="k2-btn">
                  <svg width="16" height="16" viewBox="0 0 16 16">
                    <title>{drawing()}</title>
                    <desc>Dokument</desc>
                  </svg>
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                    <title>Zierde</title>
                  </svg>
                  <span class="k2-btn-label">laden</span>
                </button>
                <button type="button" class="k2-btn">
                  <svg width="16" height="16" viewBox="0 0 16 16" role="presentation" aria-label="PDF" />
                  <span class="k2-btn-label">drucken</span>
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
