// Recipe: dialogs and toasts on the members of a space. "Einladen" opens a dialog with its fields (a sheet from the
// bottom on the phone) and its own one primary. Removing a member asks first with Dialog.confirm and then answers with
// a toast and "Rückgängig"; sending an invitation again answers with a toast that says whether it worked. While the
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
  { id: "m1", name: "Jana Petersen", initials: "JP", color: "#2563eb", role: "Verwalten" },
  { id: "m2", name: "Jonas Wolf", initials: "JW", color: "#047857", role: "Bearbeiten" },
  { id: "m3", name: "Mira Aydın", initials: "MA", color: "#c2410c", role: "Bearbeiten" },
  { id: "m4", name: "Tobias Kern", initials: "TK", color: "#7c3aed", role: "Lesen" },
];
const invitations: Invitation[] = [
  { email: "einkauf@stadtwerke-auental", sent: "eingeladen am 18. Nov.", reachable: false },
  { email: "lea.brandt@holzwerk-brandt.example", sent: "eingeladen am 21. Nov.", reachable: true },
];
const roles = ["Lesen", "Bearbeiten", "Verwalten"];

export default function SpaceMembers(props: { sendMs?: number }) {
  const toast = useToast();
  const [list, setList] = createSignal(members);
  const [inviting, setInviting] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [role, setRole] = createSignal("Bearbeiten");
  const setRoleOf = (member: Member, next: string) =>
    setList(list().map((each) => (each.id === member.id ? { ...each, role: next } : each)));
  const remove = async (member: Member) => {
    const agreed = await Dialog.confirm({
      title: `${member.name} entfernen?`,
      description: `${member.name} sieht die Aufgaben und Dateien dieses Bereichs danach nicht mehr.`,
      confirm: "Entfernen",
      cancel: "Abbrechen",
    });
    if (!agreed) return;
    const before = list();
    setList(before.filter((each) => each.id !== member.id));
    toast(`${member.name} entfernt`, { undo: () => setList(before) });
  };
  const resend = (invitation: Invitation) =>
    invitation.reachable
      ? toast(`Einladung an ${invitation.email} erneut gesendet`, { status: "ok" })
      : toast(`Einladung an ${invitation.email} nicht gesendet: Die Adresse hat keine Domain.`, { status: "bad" });
  const deeds = (member: Member): MenuEntry[] => [
    { title: "Rolle", choice: member.role, onChoose: (next) => setRoleOf(member, next), items: roles.map((label) => ({ label })) },
    // `void`: a returned Promise would keep the menu open and its entry busy while the question waits
    { label: "Entfernen", icon: "user-minus", danger: true, onClick: () => void remove(member) },
  ];
  // the server's answer, here after a pause: an address without a domain fails and is said in the foot
  const invite = () => {
    setFailed(false);
    setSending(true);
    setTimeout(() => {
      setSending(false);
      if (!email().includes("@")) return setFailed(true);
      setInviting(false);
      toast(`Einladung an ${email()} gesendet`, { status: "ok" });
      setEmail("");
    }, props.sendMs ?? 800);
  };
  return (
    <Workspace
      primary={{ label: "Einladen", icon: "user-plus", onClick: () => setInviting(true) }}
      head={
        <Bar
          start={<Text type="body">Mitglieder · Werkstatt Nord</Text>}
          end={
            <Button variant="primary" floats icon="user-plus" onClick={() => setInviting(true)}>
              Einladen
            </Button>
          }
        />
      }
    >
      <Pane label="Mitglieder">
        <Section icon="users" title="Mitglieder" count={list().length}>
          <List label="Mitglieder">
            <For each={list()}>
              {(member) => (
                <Row
                  avatar={{ name: member.name, initials: member.initials, color: member.color }}
                  lines={[<Text href={`/people/${member.id}`}>{member.name}</Text>, member.role]}
                  end={<Menu label={`Aktionen für ${member.name}`} items={deeds(member)} />}
                />
              )}
            </For>
          </List>
        </Section>
        <Section icon="mail" title="Offene Einladungen" count={invitations.length}>
          <List label="Offene Einladungen">
            <For each={invitations}>
              {(invitation) => (
                <Row
                  icon="mail"
                  lines={[
                    invitation.reachable ? <Text href={`mailto:${invitation.email}`}>{invitation.email}</Text> : invitation.email,
                    invitation.sent,
                  ]}
                  action={{ label: "Erneut senden", icon: "send", onClick: () => resend(invitation) }}
                />
              )}
            </For>
          </List>
        </Section>
      </Pane>
      <Dialog
        title="Person einladen"
        open={inviting()}
        onOpenChange={setInviting}
        busy={sending()}
        // too long to stand beside the buttons: it takes a line of its own above them
        status={
          failed() ? (
            <Text tone="bad">Die Einladung ging nicht raus: Die Adresse braucht ein @ und eine Domain.</Text>
          ) : (
            "Noch 6 von 10 Plätzen frei. Eine offene Einladung belegt einen Platz, bis sie angenommen wird oder abläuft."
          )
        }
        foot={
          <>
            <Button disabled={sending()} onClick={() => setInviting(false)}>
              Abbrechen
            </Button>
            <Button variant="primary" icon="send" busy={sending()} onClick={invite}>
              Einladung senden
            </Button>
          </>
        }
      >
        <Text>Die Person bekommt eine E-Mail mit einem Link, der sieben Tage gilt.</Text>
        <Field name="email" label="E-Mail-Adresse">
          <Input type="email" value={email()} onInput={setEmail} placeholder="name@firma.example" />
        </Field>
        <Field name="role" label="Rolle" hint="Verwalten darf auch Mitglieder einladen und entfernen.">
          <Choice name="role" options={roles} value={role()} onChange={setRole} />
        </Field>
      </Dialog>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default. A state with `press` opens an overlay as a person would:
// after the page is live the Example presses the visible buttons and menu entries with these names, one after the other.
export const states = {
  dialog: { render: () => <SpaceMembers />, press: "Einladen" },
  confirm: { render: () => <SpaceMembers />, press: ["Aktionen für Jonas Wolf", "Entfernen"] },
  undo: { render: () => <SpaceMembers />, press: ["Aktionen für Jonas Wolf", "Entfernen", "Entfernen"] },
  error: { render: () => <SpaceMembers />, press: "Erneut senden einkauf@stadtwerke-auental" },
  // the invitation on its way: the dialog is busy, Escape and its close button wait for the answer
  busy: { render: () => <SpaceMembers sendMs={600_000} />, press: ["Einladen", "Einladung senden"] },
  // the answer is a failure: it is said in the foot, and nothing in the dialog moves
  failed: { render: () => <SpaceMembers sendMs={0} />, press: ["Einladen", "Einladung senden"] },
};
