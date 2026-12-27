import { createSignal } from "solid-js";
import { Button, Choice, Field, Input, Pane, Section, Select, Text, Workspace } from "../src/v2";

export function Demo() {
  const [way, setWay] = createSignal<"send" | "fetch">("send");
  const [address, setAddress] = createSignal("");
  const [target, setTarget] = createSignal("");
  const [sent, setSent] = createSignal<string[]>([]);
  return (
    <Workspace>
      <Pane label="Source">
        <Section title="New source">
          <Choice
            name="way"
            label="Way"
            options={[
              { value: "send", label: "Send" },
              { value: "fetch", label: "Fetch" },
            ]}
            value={way()}
            onChange={(value) => setWay(value === "fetch" ? "fetch" : "send")}
          />
          <Field.Row pair>
            <Field label="Name">
              <Input />
            </Field>
            <Field.Swap
              shown={way()}
              versions={{
                send: (
                  <Field label="When">
                    <Select options={["Any time", "Every day"]} value="Any time" />
                  </Field>
                ),
                fetch: (
                  <Field label="How often">
                    <Select options={["Every minute", "Every hour"]} value="Every minute" />
                  </Field>
                ),
              }}
            />
          </Field.Row>
          <Field.Swap
            shown={way()}
            versions={{
              send: <Text>You get a key.</Text>,
              fetch: (
                <Field.Row>
                  <Field label="Address" hint="In one line" error={address() === "wrong" ? "Not an address" : undefined}>
                    <Input value={address()} onInput={setAddress} />
                  </Field>
                  <Field label="Key">
                    <Input />
                  </Field>
                </Field.Row>
              ),
            }}
          />
          <Button>Add</Button>
        </Section>
        <Section title="A plain form">
          <form
            aria-label="Plain"
            onSubmit={(event) => {
              event.preventDefault();
              setSent([...sent(), JSON.stringify([...new FormData(event.currentTarget)])]);
            }}
          >
            <Field.Swap
              shown={way()}
              versions={{
                send: (
                  <Field label="Group" name="group" required>
                    <Input value="Hall 2" />
                  </Field>
                ),
                fetch: (
                  <Field label="Target" name="target" required>
                    <Input value={target()} onInput={setTarget} />
                  </Field>
                ),
              }}
            />
            <Button type="submit">Send the form</Button>
          </form>
          <output>{sent().join("\n")}</output>
        </Section>
      </Pane>
    </Workspace>
  );
}
