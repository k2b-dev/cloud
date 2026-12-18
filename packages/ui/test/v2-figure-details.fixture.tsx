import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Band, Bar, Figures, type FigureValue, Pane, RecordHead, Text, Workspace } from "../src/v2";

export const FigureDetailsFixture = (props: { locale: string; value?: FigureValue }) => {
  const [loading, setLoading] = createSignal(false);
  if (typeof window !== "undefined") window.__figureLoading = setLoading;
  return (
    <LocaleProvider locale={props.locale}>
      <Workspace head={<Bar start={<RecordHead name="Workshop ledger" />} />}>
        <Pane label="Workshop figures">
          <Figures
            value={props.value ?? { amount: 123456, currency: "EUR" }}
            label="Open value"
            sign={{ icon: "wallet", label: "Awaiting payment" }}
            direction="down"
            meta={
              <div>
                <Text type="meta">
                  November · <Text href="#monthly">Monthly report</Text>
                </Text>
              </div>
            }
            href="#open"
            onNavigate={() => {
              window.__figureTarget = "open";
            }}
            whole
            loading={loading()}
            figures={[
              {
                label: "Invoices",
                value: 16,
                icon: "file-invoice",
                direction: "up",
                whole: true,
                href: "#invoices",
                get meta() {
                  return (
                    <div>
                      <Text href="#invoice-report">Invoice report</Text>
                    </div>
                  );
                },
                onNavigate: () => {
                  window.__figureTarget = "invoices";
                },
              },
              {
                label: "Credit",
                value: { amount: -12345, currency: "KWD" },
                sign: { icon: "receipt-refund", label: "Refund" },
                meta: "Three-decimal currency",
              },
            ]}
          />
          <Band label="Linked values">
            <Figures.List
              label="Workshop counts"
              loading={loading()}
              figures={[
                { label: "Copies", value: 240, href: "#copies", icon: "copy" },
                {
                  label: "Waiting",
                  value: "3 jobs",
                  status: "warn",
                  whole: true,
                  href: "#waiting",
                  get meta() {
                    return <Text href="#waiting-report">Waiting report</Text>;
                  },
                },
              ]}
            />
          </Band>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
