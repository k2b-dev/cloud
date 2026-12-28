import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Chat, type ChatDecisionState, type ChatOutcomeLine, ReferenceChip, StatusBadge } from "../src/index";

export const fullTitle = `${"Quarterly".repeat(8)}.pdf`;
export const runningSentence = "Sending the mail to Lea.";
export const doneSentence = "Sent the mail to Lea.";
// Long enough to wrap where the running line does not: only a shared cell keeps what follows in place.
export const doneDetail =
  "Mail took it over for sending and delivers it to every recipient listed above, including the copy for Tom, within the next few minutes.";

declare global {
  interface Window {
    __finish: () => void;
    __expire: () => void;
    __check: () => void;
    __fail: () => void;
    __errors: string[];
    __calls: number;
    /** Ends the outcome action that is running. */
    __release?: () => void;
    __request: () => void;
    __reopen: () => void;
    __sendFailed: () => void;
    __expireSlow: () => void;
    __answers: string[];
    __settle: (failed?: boolean) => void;
  }
}

/** An action's server call, which answers only when the test says so. */
const held = () => new Promise<void>((settle) => (window.__release = settle));

function TimelineWidthFixture() {
  return (
    <div style={{ width: document.documentElement.dataset.timelineWidth === "wide" ? "60rem" : "22rem", height: "600px" }}>
      <Chat label="Width test">
        <Chat.Timeline
          scrollFade={false}
          items={[
            {
              kind: "message",
              id: "question",
              role: "assistant",
              content: (
                <Chat.Decision
                  state="open"
                  kind={{ label: "Approval", icon: "ti ti-shield-check" }}
                  source={{ name: "Tasks", icon: "ti ti-checklist" }}
                  sentence="Create these tasks?"
                  reason={{ text: "You asked to review them first." }}
                  confirm={{ label: "Create tasks", onSelect: () => {} }}
                  decline={{ label: "Keep draft", onSelect: () => {} }}
                />
              ),
            },
          ]}
        />
      </Chat>
    </div>
  );
}

/** A short fact next to three answers, with a status chip in the details. */
function FactsFixture() {
  return (
    <main>
      <Chat.Decision
        class="three-answers"
        state="open"
        kind={{ label: "Approval", icon: "ti ti-shield-check" }}
        source={{ name: "Code", icon: "ti ti-code" }}
        sentence="Turn on version 5?"
        reason={{ text: "It may do more than version 4." }}
        details={{ label: "Details from Code", content: <StatusBadge label="New access" tone="warning" variant="chip" /> }}
        meta={[{ text: "Applies to exactly version 3", icon: "ti ti-pin" }]}
        back={{ label: "Change", onSelect: () => {} }}
        decline={{ label: "Keep version 4", onSelect: () => {} }}
        confirm={{ label: "Turn on version 5", onSelect: () => {} }}
      />
    </main>
  );
}

/** Answers whose promises hang until the test settles them, while the host keeps the question open. */
function PendingFixture() {
  window.__answers = [];
  window.__errors = [];
  let settle: ((failed?: boolean) => void) | undefined;
  window.__settle = (failed) => settle?.(failed);
  const hang = (name: string) => () => {
    window.__answers.push(name);
    return new Promise<void>((resolve, reject) => {
      settle = (failed) => (failed ? reject(new Error("offline")) : resolve());
    });
  };
  return (
    <main>
      <Chat.Decision
        state="open"
        kind={{ label: "Approval", icon: "ti ti-shield-check" }}
        source={{ name: "Code", icon: "ti ti-code" }}
        sentence="Turn on version 5?"
        reason={{ text: "It may do more than version 4." }}
        more={[{ label: "Withdraw", onSelect: hang("withdraw") }]}
        decline={{ label: "Keep version 4", onSelect: hang("decline") }}
        confirm={{ label: "Turn on version 5", onSelect: hang("confirm") }}
        onAnswerError={(error) => window.__errors.push(String(error))}
      />
    </main>
  );
}

function Fixture() {
  const [state, setState] = createSignal<ChatDecisionState>("open");
  const [current, setCurrent] = createSignal("running");
  window.__finish = () => {
    setCurrent("done");
    setState("decided");
  };
  window.__errors = [];
  window.__calls = 0;
  window.__check = () => setCurrent("checkfail");
  window.__request = () => {
    setCurrent("requested");
    setState("decided");
  };
  window.__reopen = () => setState("open");
  window.__sendFailed = () => {
    setCurrent("sendfail");
    setState("decided");
  };
  window.__fail = () => {
    setCurrent("failed");
    setState("decided");
  };
  window.__expireSlow = () => {
    setCurrent("expiredSlow");
    setState("expired");
  };
  window.__expire = () => {
    setCurrent("expired");
    setState("expired");
  };
  const lines: Record<string, ChatOutcomeLine> = {
    running: { tone: "running", text: runningSentence },
    done: { tone: "done", text: doneSentence, detail: doneDetail, time: "09:41" },
    declined: { tone: "off", text: "Kept the mail as a draft.", detail: "You declined." },
    checkfail: {
      tone: "warning",
      text: "Still checking whether the mail went out.",
      actions: (
        <>
          <Button size="sm" variant="subtle">
            Open the draft
          </Button>
          <Button size="sm" variant="subtle">
            Check again
          </Button>
        </>
      ),
    },
    requested: {
      tone: "waiting",
      text: "Asked the managers.",
      // Leaves the question decided, as an action that opens something elsewhere does.
      action: { label: "Open the request", onSelect: () => {} },
    },
    failed: {
      tone: "error",
      text: "The mail was not sent.",
      action: {
        label: "Send again",
        onSelect: async () => {
          window.__calls++;
          await held();
          throw new Error("offline");
        },
      },
    },
    // A recovery that switches lines inside the outcome, as "Send again" does.
    sendfail: {
      tone: "error",
      text: "The request was not sent.",
      action: {
        label: "Retry sending",
        onSelect: async () => {
          setCurrent("retrying");
          await held();
          setCurrent("retried");
        },
      },
    },
    retrying: { tone: "running", text: "Sending the request again." },
    retried: { tone: "waiting", text: "Asked the managers again." },
    // A reopen that loads first passes through `sending` before the question opens again.
    expiredSlow: {
      tone: "off",
      text: "This question expired.",
      icon: "ti ti-clock-x",
      action: {
        label: "Load and ask again",
        onSelect: async () => {
          setCurrent("running");
          setState("sending");
          await held();
          setState("open");
        },
      },
    },
    expired: {
      tone: "off",
      text: "This question expired.",
      icon: "ti ti-clock-x",
      action: {
        label: "Ask again",
        onSelect: () => {
          setState("open");
        },
      },
    },
  };
  return (
    <main>
      <Chat.Decision
        state={state()}
        kind={{ label: "Approval", icon: "ti ti-shield-check" }}
        source={{ name: "Mail", icon: "ti ti-mail" }}
        status={{ label: current() === "declined" ? "Declined" : "Running", icon: "ti ti-circle", tone: "running" }}
        sentence={
          <>
            Send <ReferenceChip kind="object" title={fullTitle} icon="ti ti-file-type-pdf" href="#file" accent="var(--k2b-reference-pdf)" />{" "}
            to <ReferenceChip kind="person" name="Lea Berg" href="#lea" />?
          </>
        }
        reason={{ text: "You asked to check the draft before sending.", icon: "ti ti-info-circle" }}
        details={{
          label: "Details from Mail",
          content: (
            <p style={{ "overflow-wrap": "anywhere" }}>
              Workshop delivery to Lea Berg ({`${"long.recipient.".repeat(9)}@example.test`}), from Robin Example (
              {`${"long.sender.".repeat(9)}@example.test`}). Sends immediately after your answer.
            </p>
          ),
        }}
        confirm={{
          label: "Send to Lea",
          icon: "ti ti-send",
          onSelect: () => {
            setCurrent("running");
            setState("sending");
          },
        }}
        decline={{
          label: "Keep draft",
          onSelect: () => {
            setCurrent("declined");
            setState("decided");
          },
        }}
        outcome={<Chat.Outcome lines={lines} current={current()} onActionError={(error) => window.__errors.push(String(error))} />}
      />
      <Chat.Decision
        state="open"
        kind={{ label: "Approval", icon: "ti ti-shield-check" }}
        source={{ name: "Files", icon: "ti ti-folder" }}
        sentence={
          <>
            Share <ReferenceChip kind="object" title="四半期報告書の最終版と全ての添付資料" icon="ti ti-folder" href="#cjk" /> and{" "}
            <ReferenceChip kind="object" title={"W".repeat(30)} icon="ti ti-file" href="#wide" />?
          </>
        }
        reason={{ text: "A long answer still fits a phone." }}
        confirm={{ label: "An Lea Berg und das gesamte Betriebsteam von Nordwind senden", onSelect: () => {} }}
        decline={{ label: "Nicht senden", onSelect: () => {} }}
      />
      <p id="sentinel">The next conversation paragraph stays in place.</p>
      <Chat.Activity label="Checked the draft" icon="ti ti-alert-triangle" tone="warning" />
    </main>
  );
}
render(
  () =>
    document.documentElement.hasAttribute("data-timeline-width") ? (
      <TimelineWidthFixture />
    ) : document.documentElement.hasAttribute("data-facts") ? (
      <FactsFixture />
    ) : document.documentElement.hasAttribute("data-pending") ? (
      <PendingFixture />
    ) : (
      <Fixture />
    ),
  document.getElementById("root")!,
);
