import { Button, Dialog, Empty, Field, Illustration, Notice, Section, SignatureInput, type SignatureValue, Tools } from "@k2b/ui/v2";
import { batch, createSignal, onCleanup, onMount, Show } from "solid-js";
import { receiptAttempt } from "./attempt";
import { contactFields } from "./contact";
import { Summary, type Visit } from "./handover";
import { guardVisit, Screen } from "./screen";

function SessionEnd(props: { saved: boolean; resume: () => void }) {
  const [open, show] = createSignal(false);
  const [online, connected] = createSignal(navigator.onLine);
  const sync = () => connected(navigator.onLine);
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  onCleanup(() => {
    window.removeEventListener("online", sync);
    window.removeEventListener("offline", sync);
  });
  return (
    <Screen title="Reception" guest icon="lock" primary={{ label: "For the team", icon: "lock", onClick: () => show(true) }}>
      <Empty
        fill
        illustration={<Illustration name={props.saved ? "done" : "lock"} />}
        title={props.saved ? "Thank you." : "Session ended."}
        text="Please hand the iPad back to the team."
      />
      <Dialog
        title="Team access"
        open={open()}
        onOpenChange={show}
        foot={
          <Tools>
            <Button onClick={() => show(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!online()}
              onClick={() => {
                if (navigator.onLine) props.resume();
              }}
            >
              Simulate sign-in
            </Button>
          </Tools>
        }
      >
        <Notice tone={online() ? "note" : "warn"}>
          {online()
            ? "A real app verifies the team’s session again. This example only simulates that check."
            : "Reconnect to check team access."}
        </Notice>
      </Dialog>
    </Screen>
  );
}

function TaskScreen(props: { visit: Visit; finish: (saved: boolean) => void }) {
  const visit = props.visit;
  const [ending, ask] = createSignal(false);
  const [signing, sign] = createSignal(!!visit.start);
  const [signature, accept] = createSignal<SignatureValue | null>(null);
  const attempt = receiptAttempt(visit.outcome ?? "saved");
  const contact = contactFields();
  const isContact = visit.task === "contact";
  const isSignature = visit.task === "sign";
  const unknown = () => attempt.status() === "unknown";
  const declined = () => attempt.status() === "rejected";
  const signatureButton = () => document.querySelector<HTMLButtonElement>('[data-k2-part="SignatureInput"] button');
  function submit() {
    if (isContact) {
      if (contact.valid()) props.finish(true);
      return;
    }
    if (isSignature && !signing()) {
      attempt.read();
      sign(true);
      // Continue has become a disabled confirmation. Keep Tab inside the new step.
      signatureButton()?.focus();
      return;
    }
    if (isSignature && !signature()) return;
    if (unknown()) attempt.check();
    else attempt.send();
    if (attempt.status() === "saved") props.finish(true);
    if (attempt.status() === "changed") {
      batch(() => {
        accept(null);
        sign(false);
      });
    }
  }
  const label = () =>
    isContact
      ? "Submit details"
      : unknown()
        ? "Check status"
        : declined()
          ? "Try again"
          : isSignature && !signing()
            ? "Continue"
            : isSignature
              ? "Confirm receipt"
              : "Confirm";
  onMount(() => {
    if (visit.start === "pen") signatureButton()?.click();
  });
  return (
    <Screen
      guest
      title={isContact ? "Your details" : "Your receipt"}
      back={signing() && !unknown() ? () => sign(false) : undefined}
      tools={
        <Button variant="ghost" onClick={() => ask(true)}>
          End session
        </Button>
      }
      primary={{
        label: label(),
        icon: unknown() ? "refresh" : isSignature && !signing() ? "arrow-right" : "check",
        disabled: signing() && !signature(),
        onClick: submit,
      }}
    >
      <Show when={!isContact} fallback={<contact.Fields submit={submit} />}>
        <Show
          when={signing()}
          fallback={
            <>
              <Show when={attempt.status() === "changed"}>
                <Notice tone="warn">The receipt changed. Read the new revision and sign again.</Notice>
              </Show>
              <Section title={isSignature ? "Are these the right items?" : "Is this drop-off correct?"}>
                <Summary items={visit.items} revision={attempt.revision()} />
              </Section>
              <Notice tone="note">If anything looks wrong, end the session and hand the iPad back to the team.</Notice>
            </>
          }
        >
          <Section title="Please sign for your items.">
            <Field
              label="Signature"
              required
              hint={
                "By signing, you confirm receipt of " +
                (visit.items.length === 1 ? "this item." : "these " + visit.items.length + " items.")
              }
            >
              <SignatureInput value={signature()} onChange={accept} readOnly={unknown()} />
            </Field>
          </Section>
          <Show when={unknown()}>
            <Notice tone="warn">No reply. Check the original submission before doing anything else. Nothing will be sent again.</Notice>
          </Show>
          <Show when={declined()}>
            <Notice tone="bad">
              The receipt was not saved. {signature() ? "Your signature is kept for another attempt." : "Sign to try again."}
            </Notice>
          </Show>
          <Notice tone="note">Use sample data only. This example keeps the signature in memory until you leave.</Notice>
        </Show>
      </Show>
      <Dialog
        title="End session?"
        open={ending()}
        onOpenChange={ask}
        foot={
          <Tools>
            <Button onClick={() => ask(false)}>Keep working</Button>
            <Button variant="primary" onClick={() => props.finish(false)}>
              End
            </Button>
          </Tools>
        }
      >
        <Notice tone="warn">Your input will be discarded. Then hand the iPad back to the team.</Notice>
      </Dialog>
    </Screen>
  );
}

/** Only an illustration of the app boundary. Never authorize a visitor using client state. */
export function Guest(props: { visit: Visit; saved?: () => void; resume: () => void }) {
  const [result, end] = createSignal<"accepted" | "closed">();
  const finish = (saved: boolean) => {
    if (result()) return;
    batch(() => {
      end(saved ? "accepted" : "closed");
      if (saved) props.saved?.();
    });
  };
  const lock = () => finish(false);
  const visibility = () => {
    if (document.hidden) lock();
  };
  guardVisit(lock);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("offline", lock);
  window.addEventListener("pagehide", lock);
  onCleanup(() => {
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("offline", lock);
    window.removeEventListener("pagehide", lock);
  });
  if (document.hidden || !navigator.onLine) lock();
  return (
    <Show when={result()} fallback={<TaskScreen visit={props.visit} finish={finish} />}>
      <SessionEnd saved={result() === "accepted"} resume={props.resume} />
    </Show>
  );
}
