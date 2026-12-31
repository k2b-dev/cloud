import { Figures } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

type Account = { balance: string; asOf: string; received: string; paid: string; bank: string };

const today: Account = {
  balance: "€48,310.20",
  asOf: "Business account, 14 December",
  received: "€12,480.00",
  paid: "€9,115.60",
  bank: "sign in again",
};
// The balance at the end of each day, in thousands of euros.
const perDay = [45, 45, 44, 47, 47, 47, 46, 43, 42, 44, 49, 49, 49, 48];

export default showcase(Figures, {
  lead: "Shows the number a page is about, such as the balance of an account.",
  start: { label: "Account balance", meta: true, trend: true, figures: true, tone: false, href: false, loading: false, known: true },
  options: [
    "label",
    { name: "meta", label: "Second line" },
    { name: "trend", label: "Short history" },
    { name: "figures", label: "Side figures" },
    { name: "tone", label: "App colour" },
    { name: "href", label: "Linked number" },
    "loading",
    { name: "known", label: "Has values" },
  ],
  variants: {
    Complete: {},
    "Number only": { trend: false, figures: false, meta: false },
    "With history": { figures: false },
    "With side figures": { trend: false },
    "App colour": { trend: false, figures: false, tone: true, href: true },
    "First load": { loading: true, known: false, trend: false },
    Refresh: { loading: true },
  },
  place: "pane",
  height: 200,
  example: (p) => {
    const [account] = createSignal<Account | undefined>(p.known ? today : undefined);
    return (
      <Figures
        value={account()?.balance ?? ""}
        label={p.label}
        meta={p.meta ? (account()?.asOf ?? "") : undefined}
        tone={p.tone ? "app" : undefined}
        href={p.href ? "/bookings" : undefined}
        trend={p.trend ? { values: perDay, label: "Balance per day", from: "1 Dec", to: "today" } : undefined}
        figures={
          p.figures
            ? [
                { label: "Received", value: account()?.received ?? "", unit: "this month" },
                { label: "Paid", value: account()?.paid ?? "", unit: "this month" },
                {
                  label: "Bank connection",
                  value: account()?.bank ?? "",
                  status: "warn",
                  link: { label: "open", href: "/settings/bank" },
                },
              ]
            : undefined
        }
        loading={p.loading}
      />
    );
  },
});
