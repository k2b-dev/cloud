import { createSignal } from "solid-js";
import { Button } from "../src/actions/Button";
import MarkdownView from "../src/content/MarkdownView";
import { MessageRow } from "../src/content/MessageRow";
import { LocaleProvider } from "../src/intl/locale";
import { Prose } from "../src/v2/content";

export type AsWrittenScene = { text: string; short: string };

/** Every view of a person's text on one page, with a control beside them. */
export function AsWrittenFixture(props: AsWrittenScene) {
  const [pressed, setPressed] = createSignal(0);
  return (
    <LocaleProvider locale="en">
      <section id="view">
        <MarkdownView markdown={props.text} />
      </section>
      <section id="prose" class="k2-ui">
        <Prose markdown={props.text} />
      </section>
      <section id="long">
        <MessageRow author={{ name: "Nora Brandt" }} text={props.text} time="09:31" edited />
      </section>
      <section id="short">
        <MessageRow author={{ name: "Robin Example" }} own text={props.short} time="09:32" edited />
      </section>
      <Button onClick={() => setPressed((count) => count + 1)}>{`Pressed ${pressed()}`}</Button>
    </LocaleProvider>
  );
}
