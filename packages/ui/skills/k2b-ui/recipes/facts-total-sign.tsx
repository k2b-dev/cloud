// Recipe: a calculation whose rows carry their sign. A payment is assigned to an invoice: the invoice's amount, what
// goes off it (a discount, a credit) and what comes on (a fee), and what is left to pay under one line. Each sign stands
// quiet at the start of the amounts (`Fact sign`, the minus sign U+2212), the amounts are written without one, and the
// row the calculation starts from has none. The payment itself stands above in plain Facts.
import { Bar, Facts, Pane, Section, Text, Workspace } from "@k2b/ui/v2";

type Props = { loading?: boolean };

export default function PaymentAssign(props: Props) {
  return (
    <Workspace head={<Bar start={<Text type="body">Zahlung zuordnen</Text>} />}>
      <Pane label="Zahlung zuordnen">
        <Section title="Zahlungseingang">
          <Facts
            fixedLabels
            loading={props.loading}
            items={[
              { label: "Eingang", value: "28. Nov. 2026" },
              { label: "Von", value: "Holzhandel Brandt GmbH" },
              { label: "Verwendung", value: "RE-2611-0038 abzgl. Skonto und Gutschrift GS-2611-0007" },
            ]}
          />
        </Section>
        <Section title="Rechnung RE-2611-0038">
          <Facts
            fixedLabels
            loading={props.loading}
            items={[
              { label: "Rechnungsbetrag", value: "1.190,00 €" },
              { label: "Skonto 2 %", value: "23,80 €", sign: "−" },
              { label: "Gutschrift", value: "100,00 €", sign: "−" },
              { label: "Bankgebühr", value: "4,90 €", sign: "+" },
            ]}
            total={{ label: "Zu zahlen", value: "1.071,10 €" }}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  // the amounts are on their way: labels and signs stay, a quiet bar lies on each amount
  loading: () => <PaymentAssign loading />,
};
