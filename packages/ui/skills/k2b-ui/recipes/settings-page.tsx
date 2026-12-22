// Recipe: a settings page of an administration. The state comes first as key numbers, each with colour, symbol and
// word; then the settings by topic: a table where one setting has a value per kind, and `Setting` rows with the name
// and hint on the left and the value beside them, so the page reads at a glance. A side column shows the methods and
// who changed what. The page saves as a whole: a changed setting says what it was.
import {
  Bar,
  Button,
  Cells,
  Check,
  Chip,
  createDraft,
  Digest,
  Icon,
  Input,
  Nav,
  Pane,
  Path,
  Row,
  Section,
  Setting,
  Table,
  Text,
  UnsavedBar,
  Workspace,
} from "@k2b/ui/v2";

const kinds = [
  {
    key: "guest",
    name: "Guests",
    icon: "user-question",
    color: "#475569",
    shown: true,
    label: "“As a guest”",
    accounts: 23,
    expires: "after 30 days",
  },
  {
    key: "local",
    name: "Local accounts",
    icon: "key",
    color: "#0284c7",
    shown: true,
    label: "“With a Cloud account”",
    accounts: 41,
    expires: "never",
  },
  {
    key: "ipa",
    name: "Directory",
    icon: "building-fortress",
    color: "#7c3aed",
    shown: false,
    label: "“With a company account”",
    accounts: 128,
    expires: "after 365 days",
  },
] as const;

// `saved`: nothing changed yet, so there is nothing to save.
type Props = { saved?: boolean };

export default function SigninSettings(props: Props) {
  const draft = createDraft({
    guest: true,
    local: true,
    ipa: true,
    hours: props.saved ? "8" : "12",
    idleMinutes: "15",
    ask: true,
    address: "https://cloud.example.org",
    direct: false,
  });
  if (!props.saved) draft.set("hours", "8");
  const signIn = (row: (typeof kinds)[number]) => (
    <Check
      switch
      label={`Sign-in for ${row.name}`}
      labelHidden
      checked={draft.value()[row.key]}
      onChange={(on) => draft.set(row.key, on)}
    />
  );
  return (
    <Workspace
      sidebar={
        <Nav
          title="Administration"
          icon="adjustments"
          groups={[
            {
              items: [
                { label: "Overview", icon: "gauge" },
                { label: "Apps", icon: "apps", count: 14 },
                {
                  label: "Sign-in & security",
                  items: [
                    { label: "Sign-in", icon: "login-2", current: true },
                    { label: "Registration", icon: "user-plus", count: 2 },
                    { label: "Security", icon: "shield-lock", dot: "warn" },
                    { label: "Directory", icon: "building-fortress", dot: "ok" },
                    { label: "Linux", icon: "terminal-2" },
                  ],
                },
                { label: "Storage", icon: "database" },
                { label: "Outgoing mail", icon: "mail-forward", dot: "bad" },
                { label: "AI", icon: "sparkles" },
                { label: "Maintenance", icon: "tool" },
              ],
            },
          ]}
          foot={[{ label: "Cloud 0.92.1 · up to date", icon: "circle-check" }]}
        />
      }
      head={
        <Bar
          start={<Path label="Location" items={[{ label: "Sign-in & security" }, { label: "Sign-in" }]} />}
          end={
            <Button variant="ghost" icon="book" href="#guide">
              Guide
            </Button>
          }
        />
      }
    >
      <Pane label="Sign-in">
        <Cells>
          <Cells.Cell
            icon="login-2"
            label="Sign-ins today"
            href="/sign-ins?day=2026-11-27"
            value="412"
            meta="6% more than last Wednesday"
            trend={{ values: [14, 10, 24, 58, 70, 52, 44, 55, 40], label: "Sign-ins per hour today" }}
          />
          <Cells.Cell icon="devices" label="Active sessions" value="184" meta="12 on shared computers" href="/sessions?active=true" />
          <Cells.Cell
            icon="building-fortress"
            color="#7c3aed"
            label="Directory"
            value={<Chip status="ok">Connected</Chip>}
            meta="ipa.example.internal · 18 ms · checked 09:40"
            href="/directory"
          />
          <Cells.Cell
            icon="alert-triangle"
            label="Failed, 24 h"
            href="/sign-ins?status=failed"
            value={<Chip status="warn">7</Chip>}
            meta="1 account locked · 5 × wrong password"
          />
        </Cells>
        <Pane.Split>
          <Pane label="Settings">
            <Section title="Account types" count="3 · 192 accounts" actions={[{ label: "View accounts" }]}>
              <Table
                label="Account types"
                rows={kinds}
                rowKey={(row) => row.key}
                phone={(row) => ({
                  lines: [row.name, `${row.accounts} accounts · ${row.expires}`],
                  mark: { icon: row.icon, color: row.color },
                  marks: signIn(row),
                })}
                columns={[
                  {
                    title: "Type",
                    width: { min: 140, default: 170 },
                    mark: (row) => ({ icon: row.icon, color: row.color }),
                    cell: (row) => row.name,
                  },
                  { title: "Sign in", width: { min: 100, default: 110 }, cell: signIn },
                  {
                    title: "On sign-in page",
                    width: { min: 120, default: 140 },
                    drop: true,
                    cell: (row) => (
                      <Text weight="medium" tone={row.shown ? "ok" : undefined}>
                        <Icon name={row.shown ? "eye" : "eye-off"} /> {row.shown ? "visible" : "hidden"}
                      </Text>
                    ),
                  },
                  { title: "Label", width: { min: 120, default: 150 }, drop: true, cell: (row) => row.label },
                  {
                    title: "Accounts",
                    width: { min: 64, default: 72 },
                    align: "end",
                    cell: (row) => (
                      <Text href={`/accounts?kind=${row.key}`}>
                        {row.accounts} <Text muted>›</Text>
                      </Text>
                    ),
                  },
                  { title: "Expiry", width: { min: 100, default: 120 }, drop: true, cell: (row) => row.expires },
                ]}
              />
            </Section>
            <Section title="Sessions">
              <Setting
                label="Stay signed in"
                hint="After that, people have to sign in again."
                was={draft.changed("hours") ? `${draft.stored().hours} h` : undefined}
                action={{ label: "Reset to default", icon: "arrow-back-up", onClick: () => draft.set("hours", "12") }}
              >
                <Input
                  type="number"
                  value={draft.value().hours}
                  onInput={(value) => draft.set("hours", value)}
                  end={<Text type="meta">h</Text>}
                />
              </Setting>
              <Setting label="Shared computers" hint="Sign out when nobody uses the computer.">
                <Input
                  type="number"
                  value={draft.value().idleMinutes}
                  onInput={(value) => draft.set("idleMinutes", value)}
                  end={<Text type="meta">min without input</Text>}
                />
              </Setting>
            </Section>
            <Section title="App approval" count="6 paired devices">
              <Setting label="New apps ask first" hint="Apps on devices need approval before their first access.">
                <Check
                  switch
                  label={draft.value().ask ? "On" : "Off"}
                  checked={draft.value().ask}
                  onChange={(on) => draft.set("ask", on)}
                />
              </Setting>
              <Setting label="Address" hint="Approval requests come from this address.">
                <Input type="url" value={draft.value().address} onInput={(value) => draft.set("address", value)} />
              </Setting>
              <Setting label="Admins pair directly" hint="Without confirmation by the person.">
                <Check
                  switch
                  label={draft.value().direct ? "On" : "Off"}
                  checked={draft.value().direct}
                  onChange={(on) => draft.set("direct", on)}
                />
              </Setting>
            </Section>
          </Pane>
          <Pane side label="Status" width={{ min: 280, default: 340 }}>
            <Section title="Sign-in methods">
              <Row
                mark={{ icon: "password", color: "#0284c7" }}
                lines={["Password", "at least 12 characters"]}
                marks={<Chip status="ok">On</Chip>}
              />
              <Row
                mark={{ icon: "fingerprint", color: "#0f766e" }}
                lines={["Passkeys", "used by 64% of accounts"]}
                marks={<Chip status="ok">On</Chip>}
              />
              <Row
                mark={{ icon: "shield-check", color: "#b45309" }}
                lines={["Second factor", "Required for admins · 2 without"]}
                marks={<Chip status="warn">Gap</Chip>}
                href="#security"
              />
              <Row
                mark={{ icon: "terminal-2", color: "#475569" }}
                lines={["Linux sign-in", "SSH with a Cloud account"]}
                marks={<Chip>Off</Chip>}
              />
            </Section>
            <Section title="Recently changed" more={{ label: "Log", href: "/audit", forward: true }}>
              <Digest
                label="Recently changed"
                timeline
                activity={[
                  {
                    id: "guests",
                    person: { name: "Ada Renz" },
                    actor: "Ada Renz",
                    text: (
                      <>
                        <Text weight="strong">Guest access</Text> extended from 14 to 30 days
                      </>
                    ),
                    time: "yesterday, 16:20",
                    detail: () => (
                      <>
                        Changed by <Text href="/people/ada">Ada Renz</Text>
                      </>
                    ),
                  },
                  {
                    id: "directory",
                    person: { name: "Mira Solberg" },
                    actor: "Mira Solberg",
                    text: (
                      <>
                        <Text weight="strong">Directory</Text> hidden on the sign-in page
                      </>
                    ),
                    time: "Mon, 10:05",
                    detail: () => (
                      <>
                        Changed by <Text href="/people/mira">Mira Solberg</Text>
                      </>
                    ),
                  },
                  {
                    id: "apps",
                    person: { name: "Tom Oswald" },
                    actor: "Tom Oswald",
                    text: (
                      <>
                        <Text weight="strong">App approval</Text> turned on
                      </>
                    ),
                    time: "18 Nov, 14:47",
                    detail: () => (
                      <>
                        Changed by <Text href="/people/tom">Tom Oswald</Text>
                      </>
                    ),
                  },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
        {/* The example confirms the change locally. In an app, return what the server actually saved. */}
        <UnsavedBar draft={draft} onSave={(value) => value} />
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  saved: () => <SigninSettings saved />,
};
