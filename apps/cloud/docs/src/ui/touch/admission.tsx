import {
  Button,
  Chip,
  Dialog,
  Empty,
  Facts,
  HeadSearch,
  Illustration,
  List,
  Notice,
  QrScanner,
  type QrScannerError,
  Row,
  Section,
  StatusRow,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { matchText, onPreviewHidden, Screen, workflow } from "./screen";

type ScanIssue = QrScannerError | "invalid";
const messages: Record<ScanIssue, { title: string; instruction: string }> = {
  invalid: { title: "Invalid ticket", instruction: "Try another code or find the guest by name." },
  denied: { title: "Camera access was denied", instruction: "Allow access in your browser settings or use the guest list." },
  "no-camera": { title: "No camera found", instruction: "Connect a camera or use the guest list." },
  "in-use": { title: "The camera is busy", instruction: "Close other camera apps or use the guest list." },
  unavailable: { title: "Camera unavailable", instruction: "Try again or use the guest list." },
};
const names = [
  "Ada Kern",
  "Nora Pfeil",
  "Juri Bach",
  "Toni Gruen",
  "Hanna Sommer",
  "Samir Hahn",
  "Lina Vogt",
  "Theo Marx",
  "Vera Berg",
  "Luka Santos",
  "Nina Maurer",
  "Karl Bauer",
];
const tickets = () =>
  names.map((name, id) => ({ name, id, code: "E-" + (1264 + id), inside: [2, 3, 7, 9].includes(id), seat: id % 3 ? "Stalls" : "Balcony" }));
type Ticket = ReturnType<typeof tickets>[number];

export default function Admission() {
  const [list, update] = createStore(tickets());
  const [query, search] = createSignal("");
  const [scan, dialog] = createSignal(false);
  const [camera, start] = createSignal(false);
  const [issue, warn] = createSignal<ScanIssue>();
  const message = () => {
    const key = issue();
    return key && messages[key];
  };
  const [ticket, open] = createSignal<Ticket>();
  const result = createMemo(() => list.filter((t) => matchText(t.name + " " + t.code).includes(matchText(query()))));
  const count = () => list.filter((t) => t.inside).length;
  const toast = useToast();
  let notice: string | undefined;
  onCleanup(() => {
    if (notice) toast.dismiss(notice);
  });
  function reset() {
    start(false);
    open(undefined);
    warn(undefined);
  }
  function close() {
    dialog(false);
    reset();
  }
  onPreviewHidden(close);
  // The chosen sample disappears. Announce the next step without focusing a button that admits someone.
  function focusStep() {
    document.querySelector<HTMLElement>('#view [role="dialog"][aria-modal="true"]')?.focus({ preventScroll: true });
  }
  function begin() {
    reset();
    if (scan()) focusStep();
    else dialog(true);
  }
  function check(text: string) {
    // Compare the entire code to this event's tickets. Never follow, echo or log camera input.
    const found = list.find((t) => t.code === text);
    if (!found) {
      warn("invalid");
      return false;
    }
    start(false);
    warn(undefined);
    open(found);
    focusStep();
    return true;
  }
  function admit(person: Ticket) {
    if (person.inside) return;
    update(person.id, "inside", true);
    close();
    if (notice) toast.dismiss(notice);
    notice = toast(person.name + " is inside.", { undo: () => update(person.id, "inside", false) });
  }
  return (
    <Screen
      title={workflow ? "Admission" : "QrScanner"}
      icon="ticket"
      tools={<HeadSearch label="Name or ticket number" value={query()} onInput={search} />}
      status={<StatusRow lead={count() + " of " + list.length + " inside"} />}
      primary={{ label: "Scan ticket", icon: "qrcode", onClick: begin }}
    >
      <Show
        when={result().length}
        fallback={
          <Empty
            fill
            illustration={<Illustration name="search" />}
            title="No guests found"
            text="Search for a name or ticket number."
            action={{ label: "Clear search", onClick: () => search("") }}
          />
        }
      >
        <List label="Guest list">
          <For each={result()}>
            {(person) => (
              <Row
                avatar={{ name: person.name }}
                lines={[person.name, person.code + " · " + person.seat]}
                strong
                end={
                  <Show when={!person.inside} fallback={<Chip status="ok">Inside</Chip>}>
                    <Button label={"Admit " + person.name} onClick={() => admit(person)}>
                      Admit
                    </Button>
                  </Show>
                }
              />
            )}
          </For>
        </List>
      </Show>
      <Dialog
        open={scan()}
        title={ticket()?.inside ? "Already admitted" : ticket() ? "Ticket valid" : "Scan ticket"}
        mark={
          ticket()?.inside
            ? { icon: "alert-triangle", color: "var(--k2-warn-ink)" }
            : ticket()
              ? { icon: "circle-check", color: "var(--k2-ok)" }
              : undefined
        }
        meta={ticket()?.name}
        onOpenChange={close}
        foot={
          <Show
            when={ticket()}
            keyed
            fallback={
              <>
                <Button icon="users" onClick={close}>
                  Guest list
                </Button>
                <Button
                  icon={camera() ? "camera-off" : "camera"}
                  variant={camera() ? "secondary" : "primary"}
                  onClick={() => {
                    warn(undefined);
                    start(!camera());
                  }}
                >
                  {camera() ? "Stop camera" : issue() && issue() !== "invalid" ? "Retry camera" : "Start camera"}
                </Button>
              </>
            }
          >
            {(person) => (
              <>
                <Button icon="qrcode" onClick={begin}>
                  Scan next
                </Button>
                <Show when={!person.inside}>
                  <Button icon="check" variant="primary" onClick={() => admit(person)}>
                    Admit
                  </Button>
                </Show>
              </>
            )}
          </Show>
        }
      >
        <Show
          when={ticket()}
          keyed
          fallback={
            <>
              <Show when={!camera() && message()}>
                {(error) => (
                  <Notice tone="bad" title={error().title}>
                    {error().instruction}
                  </Notice>
                )}
              </Show>
              <Show
                when={camera()}
                fallback={
                  <Section title="Sample tickets">
                    <List>
                      <Show when={list.find((t) => !t.inside)}>
                        {(person) => <Row icon="ticket" lines={["New guest", person().code]} onOpen={() => check(person().code)} />}
                      </Show>
                      <Show when={list.find((t) => t.inside)}>
                        {(person) => <Row icon="ticket" lines={["Already admitted", person().code]} onOpen={() => check(person().code)} />}
                      </Show>
                      <Row icon="ticket-off" lines={["Invalid ticket", "Not on this list"]} onOpen={() => check("invalid")} />
                    </List>
                  </Section>
                }
              >
                <QrScanner
                  instructions="Point the camera at a ticket."
                  error={issue() === "invalid" ? "Invalid ticket. Scan another." : undefined}
                  onResult={check}
                  onStop={close}
                  onError={(reason) => {
                    start(false);
                    warn(reason);
                  }}
                />
              </Show>
            </>
          }
        >
          {(person) => (
            <>
              <Facts
                inline
                items={[
                  { label: "Ticket", value: person.code },
                  { label: "Section", value: person.seat },
                ]}
              />
              <Show when={person.inside}>
                <Notice tone="warn" icon={false}>
                  This ticket has already been used. Check with the team before letting the guest in.
                </Notice>
              </Show>
            </>
          )}
        </Show>
      </Dialog>
    </Screen>
  );
}
