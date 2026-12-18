import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Chip, Inline, menuKeys, Pane, Section, Text, Tools, Workspace } from "../src/v2";

declare global {
  interface Window {
    __setHintsKeys?: (enabled: boolean) => void;
    __setHintsBusy?: (busy: boolean) => void;
  }
}
export const ActionHintsFixture = () => {
  const [keys, setKeys] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  if (typeof window !== "undefined") {
    window.__setHintsBusy = setBusy;
    window.__setHintsKeys = setKeys;
  }
  return (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane
          label="Aurora"
          head={
            <Bar
              start="Aurora"
              end={
                <Button label="Projekt speichern" busy={busy()} icon="device-floppy" keys={menuKeys("mod+s")}>
                  Speichern
                </Button>
              }
            />
          }
        >
          <Section title="Projektstatus">
            <Inline>
              <Chip status="ok" title="Bereit">
                Bereit
              </Chip>
              <Chip tag color="#0f766e" title="Aurora">
                <span>Aurora</span>
              </Chip>
              <Chip title="Projekt" href="#project">
                Projekt
              </Chip>
              <Chip title="Offen" onClick={() => {}}>
                Offen
              </Chip>
            </Inline>
            <Text>Kurze Wörter bleiben lesbar. Ihr Titel wiederholt den sichtbaren Wortlaut.</Text>
          </Section>
          <Section title="Werkzeuge">
            <Tools>
              <Button variant="text" keys={menuKeys("mod+k")}>
                Suchen
              </Button>
              <Button variant="text" disabled keys={menuKeys("mod+e")}>
                Exportieren
              </Button>
              <Button variant="ghost" icon="copy" label="Kopieren" keys={menuKeys("mod+c")} />
            </Tools>
          </Section>
          <Section title="Dynamic hints">
            <Tools>
              <Button variant="text" keys={keys() ? menuKeys("mod+s") : undefined}>
                Apply
              </Button>
              <Button variant="text" label="Apply changes" keys={keys() ? menuKeys("mod+s") : undefined}>
                Apply now
              </Button>
            </Tools>
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
