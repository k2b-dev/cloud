import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { List, Pane, Row, VirtualList, Workspace } from "../src/v2";

// Rows with an amount and a deed, in columns of any width (src/v2/row-deed.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Changes the first row's amount. */
    __k2RowAmount?: (words: string) => void;
    /** Changes the words before the button of the last row's end. */
    __k2RowEnd?: (words: string) => void;
    /** Gives the row after the list's rows a lead, which every row of that list keeps room for. */
    __k2RowLead?: () => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("row deed: #root is missing");

const long = "Angebot Küchenzeile Lindqvist Eiche hell";
const take = { label: "Übernehmen", onClick: () => undefined };
const [amount, setAmount] = createSignal("12.480,00 €");
window.__k2RowAmount = setAmount;
const [words, setWords] = createSignal("Später ansehen bitte");
window.__k2RowEnd = setWords;
const [lead, setLead] = createSignal(false);
window.__k2RowLead = () => setLead(true);

render(
  () => (
    <Workspace>
      <Pane label="Angebote">
        <List label="Kurz und lang">
          <Row lines={[long, "Entwurf vom 28. Dezember"]} time={amount()} action={take} />
          <Row lines={["A", "Entwurf"]} time="7 €" action={take} />
          <Row lines={[long, "Gesendet"]} time="7 €" action={take} />
          <Row avatar={{ name: "Erika Brandl" }} lines={[long, "Gesendet"]} time="1.249,00 €" action={take} />
          <Row icon="package" lines={[long, "Gesendet"]} time="1.249,00 €" marks="★ 3" action={take} />
          <Row lines={[long, "Gesendet", "Lieferung im Januar"]} time="1.249,00 €" action={take} />
          <Row lines={[long, "07:00–11:00 · noch 2 Plätze"]} action={take} actionBeside />
        </List>
        <List label="Mit Ende">
          <Row lines={[long, "Entwurf"]} time="12 €" action={{ ...take, label: "Ok" }} end={<span>{words()}</span>} />
        </List>
        <List label="Mit Zeichen">
          <Row lines={[long, "Gesendet"]} time="7 €" action={take} />
          <Row icon={lead() ? "package" : undefined} lines={["Paket"]} />
        </List>
        <VirtualList label="Viele" lines={2} items={Array.from({ length: 6 }, (_, index) => index)} rowKey={(index) => String(index)}>
          {(index) => (
            <Row lines={[`${long} ${index}`, "Entwurf"]} time={index === 0 ? amount() : index % 2 ? "7 €" : "12.480,00 €"} action={take} />
          )}
        </VirtualList>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
