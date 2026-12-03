import { isServer } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { FileDrop, FileDropTarget, Pane, Row, Section, Text, Workspace } from "../src/v2";

// A note's page that takes files anywhere (`FileDropTarget`) and, as an attach dialog holds it, a place to drop or pick files
// (`FileDrop`, test of src/v2/file-drop.browser.test.ts). `window.__k2Files` holds what each one received, the
// dialog's as "drop:<names>", the page's as "page:<names>", and the rejected as "reject:<names>".

declare global {
  interface Window {
    __k2Files: string[];
  }
}

const note = (what: string) => (files: File[]) => {
  if (!isServer) window.__k2Files.push(`${what}:${files.map((file) => file.name).join(",")}`);
};

export const Fixture = () => (
  <LocaleProvider locale="de">
    <Workspace>
      <Pane label="Notiz">
        <Text>Kühlkette prüfen: Die Lieferung aus Hamburg kommt am Donnerstag.</Text>
        <FileDropTarget label="Zum Einfügen an der Cursorstelle loslassen" onFiles={note("page")} />
        <FileDrop onFiles={note("drop")} onReject={note("reject")} accept=".pdf,image/*" hint="bis 50 MB je Datei" />
        <Section title="Anhänge" count={1}>
          <Row lines={["Angebot-0412.pdf", "PDF · 412 KB"]} />
        </Section>
      </Pane>
    </Workspace>
  </LocaleProvider>
);
