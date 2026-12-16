import { render } from "solid-js/web";
import { Bar, Button, Pane, Section, Text, Workspace } from "../src/v2";

// A failed run on a Code page (cloud-dev/code-ueberall v4, `runDetail()`): the head keeps the page's one primary action,
// and the run offers the assistant's deed, "Untersuchen", in plum beside its framed "Erneut ausführen": the plum says
// whose deed it is, so its words are the verb alone.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("button-ai: #root is missing");
render(
  () => (
    <Workspace
      head={
        <Bar
          start={<Text type="body">Rechnungen sortieren</Text>}
          end={
            <Button variant="primary" icon="sparkles">
              Bearbeiten
            </Button>
          }
        />
      }
    >
      <Pane label="Läufe">
        <Section title="Lauf vom 5. Dez., 14:02">
          <Bar
            start={<Text type="meta">Fehlgeschlagen nach 4 s</Text>}
            end={
              <>
                <Button variant="ai" icon="sparkles">
                  Untersuchen
                </Button>
                <Button icon="refresh">Erneut ausführen</Button>
              </>
            }
          />
          <Button icon="download">Herunterladen</Button>
          {/* a toggle of the assistant that is on, and the assistant's deed in an app's own floating toolbar */}
          <Bar
            end={
              <Button variant="ai" icon="sparkles" pressed>
                Vorschläge
              </Button>
            }
          />
          <div class="k2-floatbar">
            <Button variant="ai" icon="sparkles">
              Fragen
            </Button>
          </div>
          {/* words in an element of their own: not read for the description, which the button keeps */}
          <Bar
            end={
              <Button variant="ai" icon="settings">
                <span>Einrichten</span>
              </Button>
            }
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
