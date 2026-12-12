import { Bar, Button, Choice, DateInput, Field, Lookup, Pane, Section, Select, Workspace } from "../src/v2";

export const SelectDetailsFixture = () => (
  <form id="delivery-form">
    <Workspace>
      <Pane
        label="Delivery settings"
        head={
          <Bar
            start="Aurora · delivery settings"
            end={<Button onClick={() => document.getElementById("delivery-day")?.focus()}>Review delivery day</Button>}
          />
        }
      >
        <Section title="Delivery">
          <Field label="Service" name="service" hint="Choose the service that fits this delivery.">
            <Select
              id="delivery-service"
              value="standard"
              options={[
                { value: "standard", label: "Standard", description: "A scheduled delivery during the working week.", meta: "3–5 days" },
                { value: "express", label: "Express", description: "A priority delivery with a confirmed arrival day.", meta: "1–2 days" },
                { value: "weekend", label: "Weekend", description: "Not available for this address.", meta: "Saturday", disabled: true },
              ]}
            />
          </Field>
          <Field label="Extras" name="extras">
            <Select
              id="delivery-extras"
              multiple
              value={["tracking"]}
              options={[
                { value: "tracking", label: "Tracking", meta: "Included" },
                { value: "signature", label: "Signature", description: "The recipient confirms the delivery.", meta: "Optional" },
              ]}
            />
          </Field>
          <Field label="Delivery day" name="day" error="Confirm the delivery day.">
            <DateInput id="delivery-day" value="2026-12-15" />
          </Field>
          <Field label="Handover" name="handover">
            <Choice id="delivery-handover" name="handover" options={["At the door", "At reception"]} value="At the door" />
          </Field>
          <Field label="Unavailable service">
            <Select id="locked-service" disabled value="standard" options={[{ value: "standard", label: "Standard", meta: "3–5 days" }]} />
          </Field>
          <Field label="Reference day">
            <DateInput id="reference-day" name="reference" label="Reference day" value="2026-12-16" />
          </Field>
          <Field label="Review day">
            <DateInput value="2026-12-17" />
          </Field>
          <Lookup
            label="Reviewers"
            value={["mira"]}
            known={[{ value: "mira", label: "Mira Chen" }]}
            onChange={() => {}}
            load={async () => ({ items: [{ value: "noah", label: "Noah Reed" }] })}
          />
          <Choice id="delivery-notices" name="notices" label="Notices" multiple options={["Email", "Text message"]} value={["Email"]} />
        </Section>
      </Pane>
    </Workspace>
  </form>
);
