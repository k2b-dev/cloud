import { Button, Dialog, Field, Input, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Dialog, {
  lead: "Asks for one thing above the page. On the phone it comes up from the bottom.",
  start: { title: "Invite to Northwind", meta: false, form: true, wide: false, busy: false, failed: false },
  options: ["title", { name: "meta", label: "Second line" }, { name: "form", label: "Fields" }, "wide", "busy", "failed"],
  variants: {
    Form: {},
    Message: { title: "Your export is ready", form: false },
    Wide: { wide: true, meta: true },
    Busy: { busy: true },
    Failed: { failed: true },
  },
  screen: true,
  opens: true,
  height: 440,
  example: (p) => {
    const [open, setOpen] = createSignal(false);
    const [email, setEmail] = createSignal("lea.brandt@example.org");
    const close = () => setOpen(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Open the dialog</Button>
        <Dialog
          title={p.title}
          meta={p.meta ? "4 people have access" : undefined}
          open={open()}
          onOpenChange={setOpen}
          wide={p.wide}
          busy={p.busy}
          status={p.failed ? "The invitation was not sent. Try again." : undefined}
          foot={
            p.form ? (
              <>
                <Button onClick={close}>Cancel</Button>
                <Button variant="primary" busy={p.busy}>
                  Send invitation
                </Button>
              </>
            ) : (
              <Button variant="primary" busy={p.busy} onClick={close}>
                Download
              </Button>
            )
          }
        >
          {p.form ? (
            <>
              <Field label="Email address" hint="We send the invitation here.">
                <Input type="email" value={email()} onInput={setEmail} />
              </Field>
              <Field label="Message">
                <Input multiline placeholder="Add a personal note…" />
              </Field>
            </>
          ) : (
            <Text>The file holds 214 invoices from November and stays available until Friday.</Text>
          )}
        </Dialog>
      </>
    );
  },
});
