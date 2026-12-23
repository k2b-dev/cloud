// Recipe: use one quote draft for every starting point. The head holds views and a menu.
// each row has its deeds behind its own "…" and on a right-click or a long press, plus a star that is pressed or not.
// A deed's shortcut shows as keycaps (`menuKeys`): the markup holds both keyboards, the page's `keyboardPlatformScript` picks one.
// An offer the address names opens beside the list with its own deeds in its head; "Send" turns while it sends, and a deed that cannot be
// taken now is disabled in a notice that says why. Deleting an offer answers with a toast and "Undo".
import {
  Band,
  Bar,
  Button,
  Dialog,
  Empty,
  Facts,
  Field,
  Illustration,
  Input,
  List,
  Menu,
  type MenuEntry,
  menuKeys,
  Nav,
  Notice,
  Pane,
  Row,
  Section,
  Select,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { createAddress } from "./address";

type Offer = { id: string; title: string; customer: string; amount: string; stage: string; starred: boolean; approval?: boolean };

const offers: Offer[] = [
  { id: "QU-2611-014", title: "Hallway cupboard", customer: "Household", amount: "€4,860.00", stage: "open", starred: true },
  {
    id: "QU-2611-015",
    title: "Oak kitchen fronts",
    customer: "Design office",
    amount: "€7,240.00",
    stage: "open",
    starred: false,
    approval: true,
  },
  { id: "QU-2611-017", title: "Archive shelving", customer: "Operations", amount: "€2,115.50", stage: "open", starred: false },
  {
    id: "QU-2611-018",
    title: "Coat rack with bench",
    customer: "Clinic",
    amount: "€1,390.00",
    stage: "sent",
    starred: false,
  },
  { id: "QU-2611-019", title: "Worktop", customer: "Kitchen", amount: "€820.00", stage: "accepted", starred: false },
];

type Props = {
  /** The offer the address names: it stands beside the list (on the phone it is the page). */
  address?: string;
  /** The open offer is being sent: its "Send" turns and takes no second press. */
  sending?: boolean;
};

export default function OfferActions(props: Props) {
  const toast = useToast();
  const [list, setList] = createSignal(offers);
  const [sort, setSort] = createSignal("title");
  const [starred, setStarred] = createSignal(false);
  const { params, link, update } = createAddress(props.address);
  const [template, setTemplate] = createSignal("Blank quote");
  const stage = () => {
    const view = params().get("view");
    return view === "sent" || view === "accepted" ? view : "open";
  };
  const rows = () =>
    list()
      .filter((offer) => offer.stage === stage() && (!starred() || offer.starred))
      .sort((a, b) => {
        if (sort() === "customer") return a.customer.localeCompare(b.customer, "en");
        if (sort() === "amount") return Number(a.amount.replace(/[^0-9]/g, "")) - Number(b.amount.replace(/[^0-9]/g, ""));
        return a.title.localeCompare(b.title, "en");
      });
  const draft = () => params().get("new") === "quote";

  const create = () => ({ label: "New quote", icon: "plus", ...link({ new: "quote", offer: undefined }) });
  const back = () => link({ offer: undefined, new: undefined });
  const open = () => (draft() ? undefined : rows().find((offer) => offer.id === params().get("offer")));
  const star = (offer: Offer) => setList(list().map((each) => (each.id === offer.id ? { ...each, starred: !each.starred } : each)));
  const remove = async (offer: Offer) => {
    if (!(await Dialog.confirm({ title: `Delete “${offer.title}”?`, confirm: "Delete", danger: true }))) return;
    const before = list();
    if (params().get("offer") === offer.id) update({ offer: undefined });
    setList(before.filter((each) => each.id !== offer.id));
    toast(`“${offer.title}” deleted`, { undo: () => setList(before) });
  };
  // The same deeds behind the row's "…" and on its right-click: one list, given to both.
  const deeds = (offer: Offer): MenuEntry[] => [
    { label: "Duplicate", icon: "copy", keys: menuKeys("mod+d"), href: `?duplicate=${offer.id}` },
    {
      label: "Move to",
      icon: "folder",
      items: ["Workshop", "Assembly", "Archive"].map((label) => ({ label, href: `?move=${offer.id}&to=${label}` })),
    },
    { label: "Delete", icon: "trash", danger: true, onClick: () => void remove(offer) },
  ];
  const view = (): MenuEntry[] => [
    {
      title: "Sort by",
      choice: sort(),
      onChoose: setSort,
      items: [
        { label: "Title", value: "title" },
        { label: "Customer", value: "customer" },
        { label: "Amount", value: "amount" },
      ],
    },
    { title: "Show", items: [{ label: "Favourites only", checked: starred(), onClick: () => setStarred(!starred()) }] },
    { label: "Export as CSV", icon: "download", href: "/quotes.csv" },
  ];
  return (
    <Workspace
      detail
      detailEmpty={{ widen: !rows().length && !draft() }}
      primary={create()}
      sidebar={
        <Nav
          primary={create()}
          title="Workshop"
          icon="hammer"
          groups={[
            {
              items: [
                { label: "Quotes", icon: "file-invoice", current: true },
                { label: "Orders", icon: "clipboard-list" },
                { label: "Customers", icon: "users" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Views"
              items={[
                { label: "Open", ...link({ view: "open", offer: undefined, new: undefined }), current: stage() === "open" },
                { label: "Sent", ...link({ view: "sent", offer: undefined, new: undefined }), current: stage() === "sent" },
                { label: "Accepted", ...link({ view: "accepted", offer: undefined, new: undefined }), current: stage() === "accepted" },
              ]}
            />
          }
          end={
            <>
              <Button variant="ghost" icon="refresh" label="Refresh" onClick={() => location.reload()} />
              <Menu label="View" icon="adjustments-horizontal" items={view()} />
            </>
          }
        />
      }
    >
      <Pane.Split>
        <Pane label="Quotes" width={{ min: 320, default: 420 }}>
          <Show
            when={rows().length}
            fallback={
              starred() ? (
                <Empty
                  illustration={<Illustration name="filter" />}
                  title="No matches"
                  text="You can {action} to see more results."
                  inlineAction={{ label: "clear the filters", onClick: () => setStarred(false) }}
                />
              ) : (
                <Empty
                  illustration={<Illustration name="welcome" />}
                  title="No quotes in this view"
                  text="You can {action} from a template."
                  inlineAction={{ label: "start a quote", ...link({ new: "quote", offer: undefined }) }}
                />
              )
            }
          >
            <List label="Quotes">
              <For each={rows()}>
                {(offer) => (
                  <Menu.Context items={deeds(offer)}>
                    <Row
                      icon="file-invoice"
                      lines={[offer.title, offer.customer]}
                      meta={offer.amount}
                      current={offer.id === open()?.id}
                      {...link({ offer: offer.id, new: undefined })}
                      end={
                        <>
                          <Button
                            variant="ghost"
                            icon="star"
                            label={`Add “${offer.title}” to favourites`}
                            pressed={offer.starred}
                            onClick={() => star(offer)}
                          />
                          <Menu label={`Actions for ${offer.title}`} items={deeds(offer)} />
                        </>
                      }
                    />
                  </Menu.Context>
                )}
              </For>
            </List>
          </Show>
        </Pane>
        <Show when={open()}>
          {(offer) => (
            <Pane
              detail
              label={offer().title}
              back={{ label: "Quotes", ...back() }}
              head={
                <Bar
                  start={<Text type="lead">{offer().title}</Text>}
                  end={
                    <>
                      <Button variant="ghost" icon="pencil">
                        Edit
                      </Button>
                      <Button icon="send" busy={props.sending}>
                        Send
                      </Button>
                      <Menu label="More actions" items={deeds(offer())} />
                      <Button variant="ghost" icon="x" label="Close" {...back()} closes />
                    </>
                  }
                />
              }
            >
              <Show when={offer().approval}>
                <Notice tone="warn" title="Approval missing" actions={[{ label: "Approve", icon: "check", disabled: true }]}>
                  Quotes over €5,000 need approval. The reviewer is away.
                </Notice>
              </Show>
              <Section title="Details">
                <Facts
                  items={[
                    { label: "Number", value: offer().id, copy: offer().id },
                    {
                      label: "Customer",
                      value: <Text href={`/customers?name=${encodeURIComponent(offer().customer)}`}>{offer().customer}</Text>,
                    },
                    { label: "Amount", value: offer().amount },
                    { label: "Valid until", value: "Friday" },
                  ]}
                />
              </Section>
            </Pane>
          )}
        </Show>
        <Show when={draft()}>
          <Pane
            detail
            label="New quote"
            back={{ label: "Quotes", ...back() }}
            head={
              <Bar start={<Text type="lead">New quote</Text>} end={<Button icon="x" label="Close" variant="ghost" closes {...back()} />} />
            }
            footFixed
            foot={
              <>
                <Button {...back()}>Cancel</Button>
                <Button variant="primary" type="submit" form="quote">
                  Save draft
                </Button>
              </>
            }
          >
            <form
              id="quote"
              onSubmit={(event) => {
                event.preventDefault();
                const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
                if (!title) return toast("Enter a title.", { status: "bad" });
                const id = crypto.randomUUID();
                setList([...list(), { id, title, customer: "Unassigned", amount: "€0.00", stage: "open", starred: false }]);
                setStarred(false);
                update({ new: undefined, view: "open", offer: id });
              }}
            >
              <Band>
                <Field name="template" label="Start with">
                  <Select
                    options={["Blank quote", "Fitted cupboard", "Kitchen front", "Repair"]}
                    value={template()}
                    onChange={setTemplate}
                  />
                </Field>
                <Field name="title" label="Title" required>
                  <Input value={template() === "Blank quote" ? "" : template()} />
                </Field>
              </Band>
            </form>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default. A state with `press` opens an overlay as a person would:
// after the page is live the Example presses the buttons with these names, one after the other.
export const states = {
  open: () => <OfferActions address="offer=QU-2611-015" />,
  sending: () => <OfferActions address="offer=QU-2611-015" sending />,
  menu: { render: () => <OfferActions />, press: "Actions for Archive shelving" },
  view: { render: () => <OfferActions />, press: "View" },
};
