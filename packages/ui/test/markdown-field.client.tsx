import { hydrate, render } from "solid-js/web";
import { prompts, TextInput } from "../src";
import { Fixture, heard, type MarkdownFieldProps } from "./markdown-field.fixture";

declare global {
  interface Window {
    markdownField: {
      heard: typeof heard;
      /** Draws the form, over the server's markup when there is some. */
      show: (props: MarkdownFieldProps) => void;
      /** One more Markdown field on the page. */
      another: () => void;
      /** Asks in a dialog whose only field is a Markdown field, which has the focus at once. */
      ask: () => void;
      answers: (string | null)[];
    };
  }
}

const answers: (string | null)[] = [];
window.markdownField = {
  heard,
  answers,
  show: (props) => {
    const root = document.getElementById("root")!;
    (root.hasChildNodes() ? hydrate : render)(() => <Fixture {...props} />, root);
  },
  another: () => {
    const box = document.createElement("div");
    document.body.append(box);
    render(() => <TextInput markdown label="Second note" value="" />, box);
  },
  ask: () => {
    void prompts
      .form({ title: "Edit message", fields: { text: { type: "text", label: "Message", markdown: true, default: "Hello" } } })
      .then((result) => answers.push(result ? String(result.text) : null));
  },
};
