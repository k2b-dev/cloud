import { createSignal } from "solid-js";
import { TextInput } from "../src";

export type MarkdownFieldProps = { value?: string; disabled?: boolean; error?: string; abbreviations?: Record<string, string> };

/** What the form's owner heard, as a page would use it. */
export const heard = { changes: [] as string[], commits: [] as string[], submits: [] as string[], sent: [] as (string | null)[] };

/** A form with a Markdown field between a field and a line of text (src/inputs/markdown/markdown-field.browser.test.ts). */
export const Fixture = (props: MarkdownFieldProps) => {
  const [text, setText] = createSignal(props.value ?? "");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        heard.sent.push(String(new FormData(event.currentTarget).get("note")));
      }}
    >
      <TextInput label="Subject" value="Delivery" />
      <TextInput
        markdown
        label={<span>Note</span>}
        name="note"
        description="The driver reads it."
        placeholder="Write a note"
        required
        maxLength={4000}
        lines={6}
        value={text()}
        error={props.error}
        disabled={props.disabled}
        abbreviations={props.abbreviations}
        onValueChange={(next) => {
          heard.changes.push(next);
          setText(next);
        }}
        onValueCommit={(next) => heard.commits.push(next)}
        onSubmit={() => heard.submits.push(text())}
      />
      <p id="after">Below the field</p>
      <button type="submit">Send</button>
    </form>
  );
};
