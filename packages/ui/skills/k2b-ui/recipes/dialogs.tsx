// Recipe: dialogs and toasts on the members of a space. "Invite" opens a dialog with its fields (a sheet from the
// bottom on the phone) and its own one primary. Removing a member asks first with Dialog.confirm and then answers with
// a toast and "Undo"; sending an invitation again answers with a toast that says whether it worked. While the
// invitation is sent the dialog is busy: nothing closes it until the answer, and a failure is said in its foot.
import {
  Bar,
  Button,
  Choice,
  Dialog,
  Field,
  Input,
  List,
  Menu,
  type MenuEntry,
  Pane,
  Row,
  Section,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";

type Member = { id: string; name: string; initials: string; color: string; role: string };
type Invitation = { email: string; sent: string; reachable: boolean };

const members: Member[] = [
  { id: "m1", name: "Jana Petersen", initials: "JP", color: "#2563eb", role: "Manage" },
  { id: "m2", name: "Jonas Wolf", initials: "JW", color: "#047857", role: "Edit" },
  { id: "m3", name: "Mira Aydin", initials: "MA", color: "#c2410c", role: "Edit" },
  { id: "m4", name: "Tobias Kern", initials: "TK", color: "#7c3aed", role: "Read" },
];
const invitations: Invitation[] = [
  { email: "purchasing@meadowvale-utilities", sent: "invited on 18 Nov", reachable: false },
  { email: "lea.brandt@brandt-timber.example", sent: "invited on 21 Nov", reachable: true },
];
const roles = ["Read", "Edit", "Manage"];

export default function SpaceMembers(props: { sendMs?: number }) {
  const toast = useToast();
  const [list, setList] = createSignal(members);
  const [inviting, setInviting] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [role, setRole] = createSignal("Edit");
  const setRoleOf = (member: Member, next: string) =>
    setList(list().map((each) => (each.id === member.id ? { ...each, role: next } : each)));
  const remove = async (member: Member) => {
    const agreed = await Dialog.confirm({
      title: `Remove ${member.name}?`,
      description: `${member.name} will no longer see the tasks and files of this space.`,
      confirm: "Remove",
      danger: true,
      cancel: "Cancel",
    });
    if (!agreed) return;
    const before = list();
    setList(before.filter((each) => each.id !== member.id));
    toast(`${member.name} removed`, { undo: () => setList(before) });
  };
  const resend = (invitation: Invitation) =>
    invitation.reachable
      ? toast(`Invitation to ${invitation.email} sent again`, { status: "ok" })
      : toast(`Invitation to ${invitation.email} not sent: the address has no domain.`, { status: "bad" });
  const deeds = (member: Member): MenuEntry[] => [
    { title: "Role", choice: member.role, onChoose: (next) => setRoleOf(member, next), items: roles.map((label) => ({ label })) },
    // `void`: a returned Promise would keep the menu open and its entry busy while the question waits
    { label: "Remove", icon: "user-minus", danger: true, onClick: () => void remove(member) },
  ];
  // the server's answer, here after a pause: an address without a domain fails and is said in the foot
  const invite = () => {
    setFailed(false);
    setSending(true);
    setTimeout(() => {
      setSending(false);
      if (!email().includes("@")) return setFailed(true);
      setInviting(false);
      toast(`Invitation to ${email()} sent`, { status: "ok" });
      setEmail("");
    }, props.sendMs ?? 800);
  };
  return (
    <Workspace
      primary={{ label: "Invite", icon: "user-plus", onClick: () => setInviting(true) }}
      head={
        <Bar
          start={<Text type="body">Members · North Workshop</Text>}
          end={
            <Button variant="primary" floats icon="user-plus" onClick={() => setInviting(true)}>
              Invite
            </Button>
          }
        />
      }
    >
      <Pane label="Members">
        <Section title="Members" count={list().length}>
          <List label="Members">
            <For each={list()}>
              {(member) => (
                <Row
                  avatar={{ name: member.name, initials: member.initials, color: member.color }}
                  lines={[<Text href={`/people/${member.id}`}>{member.name}</Text>, member.role]}
                  end={<Menu label={`Actions for ${member.name}`} items={deeds(member)} />}
                />
              )}
            </For>
          </List>
        </Section>
        <Section title="Pending invitations" count={invitations.length}>
          <List label="Pending invitations">
            <For each={invitations}>
              {(invitation) => (
                <Row
                  icon="mail"
                  lines={[
                    invitation.reachable ? <Text href={`mailto:${invitation.email}`}>{invitation.email}</Text> : invitation.email,
                    invitation.sent,
                  ]}
                  action={{ label: "Send again", icon: "send", onClick: () => resend(invitation) }}
                />
              )}
            </For>
          </List>
        </Section>
      </Pane>
      <Dialog
        title="Invite person"
        open={inviting()}
        onOpenChange={setInviting}
        busy={sending()}
        // too long to stand beside the buttons: it takes a line of its own above them
        status={
          failed() ? (
            <Text tone="bad">The invitation was not sent: the address needs an @ and a domain.</Text>
          ) : (
            "6 of 10 seats left. A pending invitation takes a seat until it is accepted or expires."
          )
        }
        foot={
          <>
            <Button disabled={sending()} onClick={() => setInviting(false)}>
              Cancel
            </Button>
            <Button variant="primary" icon="send" busy={sending()} onClick={invite}>
              Send invitation
            </Button>
          </>
        }
      >
        <Text>They get an email with a link that works for seven days.</Text>
        <Field name="email" label="Email address">
          <Input type="email" value={email()} onInput={setEmail} placeholder="name@company.example" />
        </Field>
        <Field name="role" label="Role" hint="Manage also allows inviting and removing members.">
          <Choice name="role" options={roles} value={role()} onChange={setRole} />
        </Field>
      </Dialog>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default. A state with `press` opens an overlay as a person would:
// after the page is live the Example presses the visible buttons and menu entries with these names, one after the other.
export const states = {
  dialog: { render: () => <SpaceMembers />, press: "Invite" },
  confirm: { render: () => <SpaceMembers />, press: ["Actions for Jonas Wolf", "Remove"] },
  undo: { render: () => <SpaceMembers />, press: ["Actions for Jonas Wolf", "Remove", "Remove"] },
  error: { render: () => <SpaceMembers />, press: "Send again purchasing@meadowvale-utilities" },
  // the invitation on its way: the dialog is busy, Escape and its close button wait for the answer
  busy: { render: () => <SpaceMembers sendMs={600_000} />, press: ["Invite", "Send invitation"] },
  // the answer is a failure: it is said in the foot, and nothing in the dialog moves
  failed: { render: () => <SpaceMembers sendMs={0} />, press: ["Invite", "Send invitation"] },
};
