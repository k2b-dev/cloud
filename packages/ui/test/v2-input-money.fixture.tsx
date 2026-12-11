import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Band, Bar, Button, Field, Input, Pane, RecordHead, Section, Workspace } from "../src/v2";

export const InputMoneyFixture = (props: { locale: string; initialValue?: string; required?: boolean }) => {
  const [value, setValue] = createSignal(props.initialValue ?? "1234.56");
  const [disabled, setDisabled] = createSignal(false);
  if (typeof window !== "undefined") {
    window.__moneyValue = setValue;
    window.__moneyDisabled = setDisabled;
  }
  return (
    <LocaleProvider locale={props.locale}>
      <Workspace head={<Bar start={<RecordHead name="Print workshop" />} />}>
        <Pane
          label="Workshop payment"
          foot={
            <Button variant="primary" type="submit" form="payment">
              Save payment
            </Button>
          }
        >
          <Section title="Payment">
            <form
              id="payment"
              onSubmit={(event) => {
                event.preventDefault();
                window.__moneySubmits = (window.__moneySubmits ?? 0) + 1;
                window.__moneySent = Object.fromEntries(new FormData(event.currentTarget).entries());
              }}
            >
              <Band>
                <Field label="Payment (EUR)" name="payment" hint="The amount for the workshop copies." required={props.required}>
                  <Input
                    format={{ currency: "EUR" }}
                    align="end"
                    end="EUR"
                    value={value()}
                    disabled={disabled()}
                    onCommit={(next) => {
                      window.__moneyCommits = [...(window.__moneyCommits ?? []), next];
                      setValue(next);
                    }}
                  />
                </Field>
                <Field label="Reference" name="reference">
                  <Input
                    value="Workshop copies"
                    onCommit={(next) => {
                      window.__plainCommit = next;
                    }}
                  />
                </Field>
                <Field label="Locked amount (EUR)" name="locked">
                  <Input format={{ currency: "EUR" }} value="2500.00" disabled end="EUR" />
                </Field>
                <Field label="Whole yen (JPY)" name="yen">
                  <Input format={{ currency: "JPY" }} value="2500" end="JPY" />
                </Field>
                <Field label="Three decimals (KWD)" name="dinar">
                  <Input format={{ currency: "KWD" }} value="12.345" end="KWD" />
                </Field>
              </Band>
            </form>
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
