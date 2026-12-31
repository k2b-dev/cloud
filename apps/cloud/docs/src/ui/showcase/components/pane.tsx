import { Bar, Button, Facts, Field, Input, List, Pane, Row, Section, StatusRow, Text, Tiles } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { showcase } from "../showcase";

const invoices = [
  { id: "IN-1840", customer: "Falk & Sons", due: "12 Dec", amount: "€1,240.00" },
  { id: "IN-1839", customer: "Galerie Spree", due: "14 Dec", amount: "€389.50" },
  { id: "IN-1838", customer: "Henrik Vogel", due: "16 Dec", amount: "€72.00" },
  { id: "IN-1836", customer: "Lena Weber", due: "20 Dec", amount: "€3,740.00" },
  { id: "IN-1835", customer: "Haus am Park", due: "20 Dec", amount: "€907.50" },
];
const ways = [
  { icon: "file-plus", title: "Blank invoice", meta: "Start from an empty page", onOpen: () => {} },
  { icon: "copy", title: "From a quote", meta: "3 accepted quotes", onOpen: () => {} },
  { icon: "upload", title: "Import a list", meta: "CSV or Excel", onOpen: () => {} },
];

export default showcase(Pane, {
  lead: "A column that scrolls, with room for a head, a status row and buttons at its end.",
  start: { content: "list", beside: "none", head: true, status: true, foot: false },
  options: [
    { name: "content", values: { list: "List", form: "Form", start: "First start" } },
    { name: "beside", label: "Second pane", values: { none: "None", detail: "Detail", context: "Context column" } },
    "head",
    { name: "status", label: "Status row" },
    { name: "foot", label: "Buttons at the end" },
  ],
  variants: {
    List: {},
    Detail: { beside: "detail" },
    "Context column": { beside: "context" },
    Form: { content: "form", status: false, foot: true },
    Centred: { content: "start", head: false, status: false },
  },
  place: "pane",
  height: 400,
  example: (p) => {
    const [open, setOpen] = createSignal<string | undefined>(p.beside === "detail" ? "IN-1839" : undefined);
    const invoice = () => invoices.find((item) => item.id === open());
    const [name, setName] = createSignal("Galerie Spree");
    const [email, setEmail] = createSignal("office@example.org");
    return (
      <Pane.Split>
        <Pane
          label="Invoices"
          width={p.beside === "detail" ? { min: 320, default: 420 } : undefined}
          center={p.content === "start"}
          head={
            p.head && (
              <Bar
                start={<Text type="lead">{p.content === "form" ? "New customer" : "Invoices"}</Text>}
                end={p.content === "list" && <Button variant="ghost" icon="plus" label="New invoice" />}
              />
            )
          }
          status={p.status && <StatusRow lead="Synced 09:42" facts={[{ before: "Next sync", value: "10:00" }]} />}
          foot={
            p.foot && (
              <>
                <Button>Cancel</Button>
                <Button variant="primary">Save customer</Button>
              </>
            )
          }
          footFixed={p.foot}
        >
          {p.content === "list" && (
            <List label="Invoices">
              {invoices.map((item) => (
                <Row
                  lines={[item.customer, `${item.id} · due ${item.due}`]}
                  time={item.amount}
                  current={item.id === open()}
                  href={`#${item.id}`}
                  onNavigate={() => void setOpen(item.id)}
                />
              ))}
            </List>
          )}
          {p.content === "form" && (
            <Section title="Contact">
              <Field label="Name">
                <Input value={name()} onInput={setName} />
              </Field>
              <Field label="Email address" hint="Invoices go to this address.">
                <Input type="email" value={email()} onInput={setEmail} />
              </Field>
            </Section>
          )}
          {p.content === "start" && (
            <>
              <Text type="lead">Write your first invoice.</Text>
              <Tiles variant="card" label="Ways to start" items={ways} />
            </>
          )}
        </Pane>
        {p.beside === "detail" ? (
          <Show when={invoice()}>
            {(shown) => (
              <Pane
                detail
                label={shown().customer}
                back={{ label: "Invoices", href: "#", onNavigate: () => void setOpen(undefined) }}
                head={
                  <Bar
                    start={<Text type="lead">{shown().customer}</Text>}
                    end={<Button variant="ghost" icon="x" label="Close" onClick={() => setOpen(undefined)} closes />}
                  />
                }
              >
                <Section title="Invoice">
                  <Facts
                    items={[
                      { label: "Number", value: shown().id },
                      { label: "Due", value: shown().due },
                      { label: "Amount", value: shown().amount },
                    ]}
                  />
                </Section>
              </Pane>
            )}
          </Show>
        ) : undefined}
        {p.beside === "context" ? (
          <Pane label="Summary" side width={{ min: 240, default: 300 }}>
            <Section title="This month">
              <Facts
                items={[
                  { label: "Sent", value: "14" },
                  { label: "Paid", value: "9" },
                  { label: "Overdue", value: "1" },
                ]}
              />
            </Section>
          </Pane>
        ) : undefined}
      </Pane.Split>
    );
  },
});
