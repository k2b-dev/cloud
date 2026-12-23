import {
  Button,
  Dialog,
  Done,
  Empty,
  Facts,
  Failed,
  Field,
  Illustration,
  Inline,
  Loading,
  Notice,
  Section,
  SectionBody,
  SegmentedControl,
  Select,
  Tools,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, Match, onCleanup, Switch } from "solid-js";
import { Screen, scene } from "./screen";

function Buttons() {
  const [busy, wait] = createSignal(false);
  const [favorite, star] = createSignal(false);
  const [saved, count] = createSignal(0);
  let timer: number | undefined;
  onCleanup(() => clearTimeout(timer));
  const cancel = () => {
    clearTimeout(timer);
    wait(false);
  };
  const save = () => {
    if (busy()) return;
    wait(true);
    // Simulate the wait for one server reply.
    timer = window.setTimeout(() => {
      count((n) => n + 1);
      wait(false);
    }, 800);
  };
  return (
    <Screen title="Button" icon="click">
      <Section title="Save changes">
        <SectionBody>
          <Inline wrap>
            <Button variant="primary" icon="check" busy={busy()} onClick={save}>
              Save
            </Button>
            <Button onClick={cancel}>Cancel</Button>
            <Button label="Favourite" variant="ghost" icon="star" pressed={favorite()} onClick={() => star(!favorite())} />
          </Inline>
        </SectionBody>
        <SectionBody separate>
          <Inline wrap>
            <Button danger icon="trash" disabled={busy() || !saved()} onClick={() => count(0)}>
              Remove
            </Button>
            <Button disabled icon="lock">
              Locked
            </Button>
          </Inline>
        </SectionBody>
      </Section>
      <Notice tone="note">
        <span role="status">{busy() ? "Saving…" : "Changes saved · " + saved()}</span>
      </Notice>
    </Screen>
  );
}

function Confirm() {
  const [open, ask] = createSignal(false);
  const [done, finish] = createSignal(false);
  return (
    <Screen
      title="Dialog"
      icon="message"
      primary={
        done()
          ? { label: "New order", icon: "plus", onClick: () => finish(false) }
          : { label: "Close order", icon: "receipt", onClick: () => ask(true) }
      }
    >
      <Section title="Order 24">
        <Facts
          items={[
            { label: "2 × Cappuccino", value: "€7.40" },
            { label: "Status", value: done() ? "Closed" : "Open" },
          ]}
        />
      </Section>
      <Dialog
        open={open()}
        title="Close order 24?"
        onOpenChange={ask}
        foot={
          <Tools>
            <Button onClick={() => ask(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                ask(false);
                finish(true);
              }}
            >
              Confirm
            </Button>
          </Tools>
        }
      >
        <Notice tone="warn">You will no longer be able to change this order. This example takes no payment.</Notice>
      </Dialog>
    </Screen>
  );
}

function Undo() {
  const [place, move] = createSignal("Shelf A2");
  const toast = useToast();
  let current: string | undefined;
  const dismiss = () => {
    if (current) toast.dismiss(current);
  };
  onCleanup(dismiss);
  function change() {
    dismiss();
    const previous = place();
    move(previous === "Shelf A2" ? "Hall 1" : "Shelf A2");
    current = toast("Moved to " + place(), { undo: () => move(previous) });
  }
  return (
    <Screen title="Toast" icon="bell" primary={{ label: "Move item", icon: "map-pin", onClick: change }}>
      <Section title="Porcelain teapot">
        <Facts items={[{ label: "Location", value: place() }]} />
      </Section>
    </Screen>
  );
}

function Notices() {
  const [mode, choose] = createSignal("Access");
  return (
    <Screen title="Notice" icon="info-circle">
      <Section title="Item handover">
        <SectionBody>
          <SegmentedControl
            label="Notice type"
            value={mode()}
            onChange={choose}
            options={["Note", "Question", "Access"].map((label) => ({ label, value: label }))}
          />
        </SectionBody>
        <Switch>
          <Match when={mode() === "Access"}>
            <Notice tone="warn" icon="lock">
              Only the owner can release this item. Ask them to approve the handover.
            </Notice>
          </Match>
          <Match when={mode() === "Question"}>
            <Notice tone="warn">Has the owner checked the condition?</Notice>
          </Match>
          <Match when={mode() === "Note"}>
            <Notice tone="note">Wrap the item before handing it over.</Notice>
          </Match>
        </Switch>
        <SectionBody>
          <Button icon="package-export" disabled={mode() !== "Note"} onClick={() => choose("Question")}>
            Review handover
          </Button>
        </SectionBody>
      </Section>
    </Screen>
  );
}

function States() {
  const [state, show] = createSignal("Error");
  return (
    <Screen title="Empty & Loading" icon="loader-2">
      <Field label="List state">
        <Select options={["Empty", "No results", "Loading", "Error", "Done"]} value={state()} onChange={show} />
      </Field>
      <Switch>
        <Match when={state() === "Empty"}>
          <Empty illustration={<Illustration name="welcome" />} title="No items yet" text="Add the first item to this list." />
        </Match>
        <Match when={state() === "No results"}>
          <Empty
            illustration={<Illustration name="search" />}
            title="No results"
            text="No item matches your filters."
            action={{ label: "Clear filters", onClick: () => show("Empty") }}
          />
        </Match>
        <Match when={state() === "Loading"}>
          <Loading rows={5} lines={2} lead="mark" />
        </Match>
        <Match when={state() === "Error"}>
          <Failed text="The list could not be loaded. Your selection is kept." onRetry={() => show("Done")} />
        </Match>
        <Match when={state() === "Done"}>
          <Done label="All items checked" />
        </Match>
      </Switch>
    </Screen>
  );
}
export default function Feedback() {
  return (
    <Switch>
      <Match when={scene() === "button"}>
        <Buttons />
      </Match>
      <Match when={scene() === "dialog"}>
        <Confirm />
      </Match>
      <Match when={scene() === "toast"}>
        <Undo />
      </Match>
      <Match when={scene() === "notice"}>
        <Notices />
      </Match>
      <Match when={scene() === "empty-loading"}>
        <States />
      </Match>
    </Switch>
  );
}
