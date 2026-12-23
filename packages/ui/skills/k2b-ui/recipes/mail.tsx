// Recipe: a list with a reader (mail). Three-line rows on the left; the reader shows the thread: a bar with its state,
// an AI summary, sender, text and attachments. The workspace owns the unselected state.
import {
  Avatar,
  Band,
  Bar,
  Button,
  Chip,
  Empty,
  FilterBar,
  Icon,
  Illustration,
  Inline,
  Input,
  List,
  Nav,
  Notice,
  Pane,
  Prose,
  Row,
  Tabs,
  Text,
  Tiles,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import { createMemo, Show } from "solid-js";
import { createLocalSearch } from "./address";

const query = defineListQuery({
  key: "messages",
  fields: {
    files: field.choice({
      label: "Attachments",
      options: [
        { value: "yes", label: "With files" },
        { value: "no", label: "Without files" },
      ],
    }),
  },
  search: { label: "Search subjects" },
  sort: { fixed: { field: "at", direction: "desc", label: "Newest" } },
});

type Thread = {
  id: string;
  from: string;
  subject: string;
  preview: string;
  at: string;
  unread?: boolean;
  count?: number;
  tag?: string;
  files?: boolean;
};

const threads: Thread[] = [
  {
    id: "t1",
    from: "Timber sales",
    subject: "Quote for oak boards – delivery date",
    preview: "We can deliver the boards next week …",
    at: "09:42",
    unread: true,
    count: 3,
    tag: "Quote",
    files: true,
  },
  {
    id: "t2",
    from: "Dispatch",
    subject: "Pickup on Monday",
    preview: "We'll collect the pallets on Monday between 8 and 10.",
    at: "08:15",
  },
  {
    id: "t3",
    from: "Purchasing",
    subject: "Re: Invoice 4471",
    preview: "Thanks, it has arrived. I'll approve it today.",
    at: "yesterday",
  },
];
type Props = {
  /** The host supplies the query string from the request. */
  address?: string;
};

export default function MailScreen(props: Props) {
  const { params, link, state, search, change, setSearch, clearFilters } = createLocalSearch(query, props.address, "message", "message=t1");
  const filter = () => state().filters.files;
  const restricted = () => params().get("view") === "unread";
  const rows = createMemo(() =>
    threads.filter(
      (row) =>
        (!filter() || filter()?.includes(row.files ? "yes" : "no")) &&
        (!restricted() || row.unread) &&
        row.subject.toLowerCase().includes(search().trim().toLowerCase()),
    ),
  );
  const open = () => rows().find((row) => row.id === params().get("message"));
  const back = () => link({ message: undefined });
  return (
    <Workspace
      detail
      detailEmpty={{ widen: !rows().length }}
      sidebar={
        <Nav
          primary={{ label: "New message", icon: "pencil" }}
          title="Mail"
          icon="mail"
          groups={[
            {
              label: "Mailboxes",
              items: [
                { label: "Inbox", icon: "inbox", current: true },
                { label: "Suppliers", icon: "folder", nested: true },
                { label: "Sent", icon: "send" },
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
                {
                  label: "All",
                  ...link({ view: undefined, message: undefined }),
                  current: !restricted(),
                  count: restricted() ? undefined : rows().length,
                },
                {
                  label: "Unread",
                  ...link({ view: "unread", message: undefined }),
                  current: restricted(),
                  count: !restricted() ? undefined : rows().length,
                },
              ]}
            />
          }
        />
      }
      primary={{ label: "New message", icon: "pencil" }}
    >
      <Pane.Split>
        <Pane
          label="Messages"
          width={{ min: 320, default: 432 }}
          status={
            <FilterBar
              query={query}
              state={state()}
              onChange={change}
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  label="Search subjects"
                  placeholder="Search subjects"
                  value={search()}
                  onInput={setSearch}
                />
              }
            />
          }
        >
          {!rows().length && !search().trim() ? (
            <Empty
              fill
              illustration={<Illustration name="filter" />}
              title="No matches"
              text="You can {action} to see more results."
              inlineAction={{ label: "clear the filters", onClick: clearFilters }}
            />
          ) : !rows().length ? (
            <Empty
              fill
              illustration={<Illustration name="search" />}
              title={`No matches for “${search().trim()}”`}
              text="You can {action} or enter another term."
              inlineAction={{ label: "clear the search", onClick: () => setSearch("") }}
            />
          ) : (
            <List label="Messages">
              {rows().map((thread) => (
                <Row
                  unread={thread.unread}
                  current={thread.id === open()?.id}
                  lines={[thread.from, thread.subject, thread.preview]}
                  meta={thread.count}
                  time={thread.at}
                  {...link({ message: thread.id })}
                  marks={
                    <>
                      {thread.tag && (
                        <Chip tag color="#0f766e">
                          {thread.tag}
                        </Chip>
                      )}
                      {thread.files && <Icon name="paperclip" label="Attachment" />}
                    </>
                  }
                />
              ))}
            </List>
          )}
        </Pane>
        <Show when={open()} keyed>
          {(open) => (
            <Pane
              detail
              back={{ label: "Inbox", ...back() }}
              label="Message"
              head={
                <Bar
                  start={<Text type="lead">{open.subject}</Text>}
                  end={
                    <>
                      <Button variant="ghost" icon="check">
                        Done
                      </Button>
                      <Button variant="ghost" icon="archive" label="Archive" />
                      <Button variant="ghost" icon="x" label="Close" {...back()} closes />
                    </>
                  }
                />
              }
              status={
                open.id === "t1" && (
                  <Bar
                    start={
                      <Inline>
                        <Text type="meta">3 messages</Text>
                        <Chip status="warn">Waiting for reply</Chip>
                        <Chip tag color="#0f766e">
                          Quote
                        </Chip>
                      </Inline>
                    }
                    end={<Avatar name="Buyer" color="#be123c" />}
                  />
                )
              }
            >
              {open.id === "t1" ? (
                <>
                  <Notice tone="ai" title="In short" actions={[{ label: "Edit" }]}>
                    Confirm the delivery of 14 oak boards by Friday.
                  </Notice>
                  <Band>
                    <Row
                      avatar={{ name: "Timber sales", color: "#57534e" }}
                      strong
                      lines={[
                        <Text href="/contacts/supplier">Timber sales</Text>,
                        <>
                          to <Text href="/people/buyer">Purchasing</Text> · today, 09:42
                        </>,
                      ]}
                      end={
                        <>
                          <Button variant="ghost" icon="arrow-back-up" label="Reply" href={`?reply=${open.id}`} />
                        </>
                      }
                    />
                    <Prose markdown={"We can deliver the 14 boards next week. Please confirm by Friday.\n\nTimber sales"} />
                    <Tiles
                      items={[{ icon: "file-type-pdf", title: "Quote-4471.pdf", meta: "212 KB", href: "/files/offer-4471" }]}
                      more={{ label: "Download all" }}
                    />
                  </Band>
                </>
              ) : (
                <Band>
                  <Text weight="strong">{open.from}</Text>
                  <Text>{open.preview}</Text>
                </Band>
              )}
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

export const states = {
  search: () => <MailScreen address="q=Plans" />,
  closed: () => <MailScreen address="" />,
};
