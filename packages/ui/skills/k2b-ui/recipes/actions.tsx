// Recipe: where deeds stand. The head holds the views, a hint, a filter menu with ticks, a view menu and the one main action;
// each row has its deeds behind its own "…" and on a right-click or a long press, plus a star that is pressed or not.
// A deed's shortcut shows as keycaps (`menuKeys`): the markup holds both keyboards, the page's `keyboardPlatformScript` picks one.
// An offer the address names opens beside the list with its own deeds in its head; "Send" turns while it sends, and a deed that cannot be
// taken now is disabled in a notice that says why. Deleting an offer answers with a toast and "Undo".
import {
  Bar,
  Button,
  Facts,
  List,
  Menu,
  type MenuEntry,
  menuKeys,
  Nav,
  Notice,
  Pane,
  Popover,
  Row,
  Section,
  StatusRow,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";

type Offer = { id: string; title: string; customer: string; amount: string; starred: boolean };

const offers: Offer[] = [
  { id: "QU-2611-014", title: "Hallway cupboard", customer: "Oswald family", amount: "€4,860.00", starred: true },
  { id: "QU-2611-015", title: "Oak kitchen fronts", customer: "Winter Architects", amount: "€7,240.00", starred: false },
  { id: "QU-2611-017", title: "Archive shelving", customer: "Meadowvale Utilities", amount: "€2,115.50", starred: false },
  { id: "QU-2611-018", title: "Coat rack with bench", customer: "Dr Lindner's practice", amount: "€1,390.00", starred: false },
];

type Props = {
  /** The offer the address names: it stands beside the list (on the phone it is the page). */
  open?: string;
  /** The open offer is being sent: its "Send" turns and takes no second press. */
  sending?: boolean;
};

export default function OfferActions(props: Props) {
  const toast = useToast();
  const [list, setList] = createSignal(offers);
  const [sort, setSort] = createSignal("due");
  const [grouped, setGrouped] = createSignal(false);
  const [mine, setMine] = createSignal(true);
  const [expiring, setExpiring] = createSignal(false);
  const open = () => list().find((offer) => offer.id === props.open);
  const star = (offer: Offer) => setList(list().map((each) => (each.id === offer.id ? { ...each, starred: !each.starred } : each)));
  const remove = (offer: Offer) => {
    const before = list();
    setList(before.filter((each) => each.id !== offer.id));
    toast(`“${offer.title}” deleted`, { undo: () => setList(before) });
  };
  // The same deeds behind the row's "…" and on its right-click: one list, given to both.
  const deeds = (offer: Offer): MenuEntry[] => [
    { label: "Duplicate", icon: "copy", keys: menuKeys("mod+d") },
    { label: "Move to", icon: "folder", items: [{ label: "Workshop" }, { label: "Assembly" }, { label: "Archive" }] },
    { label: "Delete", icon: "trash", danger: true, onClick: () => remove(offer) },
  ];
  const view = (): MenuEntry[] => [
    {
      title: "Sort by",
      choice: sort(),
      onChoose: setSort,
      items: [
        { label: "Valid until", value: "due" },
        { label: "Customer", value: "customer" },
        { label: "Amount", value: "amount" },
      ],
    },
    { title: "Show", items: [{ label: "Group by customer", checked: grouped(), onClick: () => setGrouped(!grouped()) }] },
    { label: "Export as CSV", icon: "download" },
  ];
  return (
    <Workspace
      detail
      primary={{ label: "New quote", icon: "plus" }}
      sidebar={
        <Nav
          primary={{
            label: "New quote",
            icon: "plus",
            items: [
              { label: "Blank quote", icon: "file" },
              {
                label: "From template",
                icon: "template",
                items: [{ label: "Fitted cupboard" }, { label: "Kitchen front" }, { label: "Repair" }],
              },
            ],
          }}
          title="Workshop"
          icon="hammer"
          groups={[
            {
              items: [
                { label: "Quotes", icon: "file-invoice", count: list().length, current: true },
                { label: "Orders", icon: "clipboard-list", count: 34 },
                { label: "Customers", icon: "users", count: 412 },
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
                { label: "Open", count: list().length, current: true },
                { label: "Sent", count: 12 },
                { label: "Accepted", count: 31 },
              ]}
            />
          }
          end={
            <>
              <Popover tip="Reload">
                <Button variant="ghost" icon="refresh" label="Refresh" />
              </Popover>
              {/* a filter the phone needs is a Menu with ticks: a Popover in the head leaves on the phone */}
              <Menu
                icon="filter"
                items={[
                  { label: "Only mine", checked: mine(), onClick: () => setMine(!mine()) },
                  { label: "Only expiring soon", checked: expiring(), onClick: () => setExpiring(!expiring()) },
                ]}
              >
                Filter
              </Menu>
              <Menu label="View" icon="adjustments-horizontal" items={view()} />
            </>
          }
        />
      }
    >
      <Pane.Split>
        <Pane
          label="Quotes"
          width={{ min: 320, default: 420 }}
          status={<StatusRow lead={`${list().length} open`} facts={[{ before: "Total", value: "€15,605.50" }]} />}
        >
          <List label="Open quotes">
            <For each={list()}>
              {(offer) => (
                <Menu.Context items={deeds(offer)}>
                  <Row
                    icon="file-invoice"
                    lines={[offer.title, offer.customer]}
                    meta={offer.amount}
                    current={offer.id === open()?.id}
                    href={`#${offer.id}`}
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
        </Pane>
        <Show when={open()}>
          {(offer) => (
            <Pane
              detail
              label={offer().title}
              back={{ label: "Quotes", href: "#" }}
              head={
                <Bar
                  start={<Text type="lead">{offer().title}</Text>}
                  end={
                    <>
                      <Button icon="pencil">Edit</Button>
                      <Button icon="send" busy={props.sending}>
                        Send
                      </Button>
                      <Menu label="More actions" items={deeds(offer())} />
                      <Button variant="ghost" icon="x" label="Close" href="#" closes />
                    </>
                  }
                />
              }
            >
              <Notice tone="warn" title="Approval missing" actions={[{ label: "Approve", icon: "check", disabled: true }]}>
                Jana Petersen approves quotes over €5,000 and is on leave until Thursday.
              </Notice>
              <Section title="Details">
                <Facts
                  items={[
                    { label: "Number", value: offer().id, copy: offer().id },
                    {
                      label: "Customer",
                      value: <Text href={`/customers?name=${encodeURIComponent(offer().customer)}`}>{offer().customer}</Text>,
                    },
                    { label: "Amount", value: offer().amount },
                    { label: "Valid until", value: "12 Dec 2026" },
                  ]}
                />
              </Section>
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default. A state with `press` opens an overlay as a person would:
// after the page is live the Example presses the buttons with these names, one after the other.
export const states = {
  open: () => <OfferActions open="QU-2611-015" />,
  sending: () => <OfferActions open="QU-2611-015" sending />,
  menu: { render: () => <OfferActions />, press: "Actions for Archive shelving" },
  view: { render: () => <OfferActions />, press: "View" },
};
