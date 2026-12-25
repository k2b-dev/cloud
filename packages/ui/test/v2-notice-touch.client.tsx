import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Dialog, Notice, Pane, Text, Workspace } from "../src/v2";

// The buttons of messages a finger meets (test of src/v2/notice-touch.browser.test.ts): one deed at the end, two, four
// under the words, a sentence that is itself a button, a long text with a link, and a message in a dialog that scrolls.
// "content" shows a button among the words together with deeds, and a framed one.
// `window.__k2Taken` holds every button and link taken, in order.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Taken: string[];
    __k2NoticeTouch?: "page" | "dialog" | "content";
  }
}

window.__k2Taken = [];
const take = (label: string) => ({ label, onClick: () => window.__k2Taken.push(label) });
const link = (label: string) => (
  <a
    href="#details"
    onClick={(event) => {
      event.preventDefault();
      window.__k2Taken.push(label);
    }}
  >
    {label}
  </a>
);
const sentence = (label: string) => (
  <Button variant="text" onClick={() => window.__k2Taken.push(label)}>
    {label}
  </Button>
);
const root = document.getElementById("root");
if (!root) throw new Error("notice touch: #root is missing");
render(
  () => (
    <LocaleProvider locale="en">
      {window.__k2NoticeTouch === "content" ? (
        <Workspace>
          <Pane label="Demo">
            <Notice tone="note" icon="bell" actions={[take("Not now")]}>
              {sentence("Get demo messages here")}
            </Notice>
            <Text>Between the messages.</Text>
            <Notice tone="note" title="Titled" actions={[take("Dismiss")]}>
              {sentence("Turn the demo on")}
            </Notice>
            <Text>Between the messages.</Text>
            <Notice tone="note" actions={[take("Later")]} primary={take("Choose")}>
              {sentence("Pick a demo day")}
            </Notice>
            <Text>Between the messages.</Text>
            <Notice tone="warn" deeds={[take("Try now"), take("Drop")]}>
              {sentence("Open the demo copy")}
            </Notice>
            <Text>Between the messages.</Text>
            <Notice tone="bad" title="Updates stopped">
              <Button onClick={() => window.__k2Taken.push("Retry live")}>Retry live</Button>
            </Notice>
          </Pane>
        </Workspace>
      ) : window.__k2NoticeTouch === "dialog" ? (
        <Dialog title="Demo" open onOpenChange={() => {}} foot={undefined}>
          {Array.from({ length: 12 }, (_, index) => (
            <Text>Line {index + 1} of the demo text before the message.</Text>
          ))}
          <Notice tone="bad" title="Not saved" actions={[take("Try again")]}>
            The demo file could not be written. {link("Read why")}.
          </Notice>
          {Array.from({ length: 12 }, (_, index) => (
            <Text>Line {index + 1} of the demo text after the message.</Text>
          ))}
        </Dialog>
      ) : (
        <Workspace>
          <Pane label="Demo">
            <div data-case="one">
              <Notice tone="bad" title="Not saved" actions={[take("Save smaller")]}>
                There is not enough memory for this size.
              </Notice>
            </div>
            <Text>Between the messages.</Text>
            <div data-case="two">
              <Notice tone="warn" actions={[take("Reload")]} primary={take("Keep mine")}>
                Somebody else changed this.
              </Notice>
            </div>
            <Text>Between the messages.</Text>
            <div data-case="deeds">
              <Notice tone="warn" deeds={[take("Retry save"), take("Edit here"), take("Copy text"), take("Discard")]}>
                This device could not save your changes.
              </Notice>
            </div>
            <Text>Between the messages.</Text>
            <div data-case="sentence">
              <Notice tone="note">
                <Button variant="text" onClick={() => window.__k2Taken.push("Three demo entries wait. Open the list")}>
                  Three demo entries wait. <u>Open the list</u>
                </Button>
              </Notice>
            </div>
            <Text>Between the messages.</Text>
            <div data-case="link">
              <Notice tone="neutral" title="Long text" actions={[take("Dismiss")]}>
                This message goes on for a while so that it wraps to several lines on a narrow screen, and it ends in a link to{" "}
                {link("the demo page with all details")}
              </Notice>
            </div>
            <Text>Between the messages.</Text>
            <div data-case="wrapped">
              <Notice tone="note" actions={[take("Show")]}>
                A sentence without a title that goes on for long enough to wrap onto a second and a third line beside its deed, also on a
                wide screen where the pane is broad, so it takes many words to get there, and here are a few more of them for good measure,
                and then some more until the line is full twice over.
              </Notice>
            </div>
            <Text>Between the messages.</Text>
            <div data-case="bare">
              <Notice tone="neutral" icon={false} actions={[take("Close note")]}>
                A note without a sign whose words go on for long enough to wrap onto a second and a third line beside its deed, also on a
                wide screen where the pane is broad, so it takes many words to get there, and here are a few more of them for good measure,
                and then some more until the line is full twice over.
              </Notice>
            </div>
          </Pane>
        </Workspace>
      )}
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
