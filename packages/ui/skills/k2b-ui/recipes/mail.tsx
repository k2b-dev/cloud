// Recipe: a list with a reader (mail). Three-line rows on the left; the reader shows the thread: a bar with its state,
// an AI summary, one Band per message with the sender row, the text in Prose and the attachments as Tiles. While no
// message is open, the reader's place shows the mails of the last 53 weeks as a Heat above its sentence.
import {
  Avatar,
  Band,
  Bar,
  Button,
  Chip,
  Heat,
  type HeatDay,
  Icon,
  Inline,
  List,
  Nav,
  Notice,
  Pane,
  Prose,
  Row,
  StatusRow,
  Tabs,
  Text,
  Tiles,
  Workspace,
} from "@k2b/ui/v2";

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
    from: "Brandt Timber",
    subject: "Quote for oak boards – delivery date",
    preview: "Hello Ms Solberg, we can deliver the boards in week 49 …",
    at: "09:42",
    unread: true,
    count: 3,
    tag: "Quote",
    files: true,
  },
  {
    id: "t2",
    from: "Kraus Haulage",
    subject: "Pickup on Monday",
    preview: "We'll collect the pallets on Monday between 8 and 10.",
    at: "08:15",
  },
  {
    id: "t3",
    from: "Mira Solberg",
    subject: "Re: Invoice 4471",
    preview: "Thanks, it has arrived. I'll approve it today.",
    at: "yesterday",
  },
];
// the mails received per day: one bounded aggregate of the last 53 weeks, here a fixed pattern (quiet weekends)
const today = "2026-11-27";
const received: HeatDay[] = Array.from({ length: 369 }, (_, index) => {
  const date = new Date(Date.UTC(2025, 10, 24 + index)).toISOString().slice(0, 10);
  return { date, count: index % 7 >= 5 ? index % 3 : ((index * 37) % 11) + (index % 7 === 0 ? 6 : 1) };
});
const number = new Intl.NumberFormat("en-GB");

type Props = {
  /** No message is open: the reader's place shows the year of mail above its sentence. */
  closed?: boolean;
};

export default function MailScreen(props: Props) {
  const open = props.closed ? undefined : threads[0];
  // The hero is made once, here: written inside the `detailEmpty` object it would be made again on every read.
  const hero = (
    <Heat
      days={received}
      today={today}
      label="Emails per day"
      unit={(count) => (count === 1 ? "1 message" : `${number.format(count)} messages`)}
      summary={({ total, days }) =>
        `${number.format(total)} emails in the last 12 months · average ${number.format(Math.round(total / days))} per day`
      }
    />
  );
  return (
    <Workspace
      // a detail opens beside the list: the sidebar keeps room for it, and its place shows "Nothing selected" while none is open
      detail
      detailEmpty={{ hero }}
      sidebar={
        <Nav
          primary={{ label: "New message", icon: "pencil" }}
          title="Mail"
          icon="mail"
          groups={[
            {
              label: "Mailboxes",
              items: [
                { label: "Inbox", icon: "inbox", current: true, count: 7 },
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
                { label: "All", count: 42, current: true },
                { label: "Needs action", count: 5 },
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
          status={<StatusRow select={{ label: "Select all" }} lead="7 unread" facts={[{ before: "Today", value: 12, after: "done" }]} />}
        >
          <List label="Messages">
            {threads.map((thread) => (
              <Row
                unread={thread.unread}
                current={thread.id === open?.id}
                lines={[thread.from, thread.subject, thread.preview]}
                meta={thread.count}
                time={thread.at}
                href={`#${thread.id}`}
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
        </Pane>
        {open && (
          <Pane
            detail
            label="Message"
            head={
              <Bar
                start={<Text type="lead">{open.subject}</Text>}
                end={
                  <>
                    <Button icon="check">Done</Button>
                    <Button variant="ghost" icon="archive" label="Archive" />
                    <Button variant="ghost" icon="dots" label="More actions" />
                  </>
                }
              />
            }
            status={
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
                end={<Avatar name="Ada Renz" color="#be123c" />}
              />
            }
          >
            <Notice tone="ai" title="In short" actions={[{ label: "Edit" }]}>
              Brandt will deliver 14 oak boards in week 49 and needs confirmation by Friday.
            </Notice>
            <Band>
              <Row
                avatar={{ name: "Brandt Timber", color: "#57534e" }}
                strong
                lines={[
                  <Text href="/contacts/supplier">Brandt Timber</Text>,
                  <>
                    to <Text href="/people/mira">Mira Solberg</Text> · today, 09:42
                  </>,
                ]}
                end={
                  <>
                    <Button variant="ghost" icon="arrow-back-up" label="Reply" />
                    <Button variant="ghost" icon="dots" label="More actions" />
                  </>
                }
              />
              <Prose
                markdown={
                  "Hello Ms Solberg,\n\nWe can deliver the 14 boards in week 49. Please confirm by Friday.\n\nKind regards, \nJonas Brandt"
                }
              />
              <Tiles
                items={[{ icon: "file-type-pdf", title: "Quote-4471.pdf", meta: "212 KB", href: "/files/offer-4471" }]}
                more={{ label: "Download all" }}
              />
            </Band>
          </Pane>
        )}
      </Pane.Split>
    </Workspace>
  );
}

export const states = {
  closed: () => <MailScreen closed />,
};
