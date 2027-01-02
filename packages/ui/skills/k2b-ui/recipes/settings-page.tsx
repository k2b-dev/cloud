// Recipe: one settings draft, grouped by topic. The side pane shows methods and recent changes.
import {
  Check,
  Chip,
  createDraft,
  Digest,
  Icon,
  Input,
  Nav,
  Pane,
  Row,
  Section,
  Setting,
  SettingsCategory,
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
    label: "“With Cloud”",
    accounts: 41,
    expires: "never",
  },
  {
    key: "ipa",
    name: "Directory",
    icon: "building-fortress",
    color: "#7c3aed",
    shown: false,
    label: "“With company”",
    accounts: 128,
    expires: "after 365 days",
  },
] as const;

const onOff = (on: boolean) => (on ? "On" : "Off");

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
  const hoursError = () => (Number(draft.value().hours) >= 1 ? undefined : "Enter at least 1 hour.");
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
                { label: "Apps", icon: "apps" },
                {
                  label: "Sign-in & security",
                  items: [
                    { label: "Sign-in", icon: "login-2", current: true },
                    { label: "Registration", icon: "user-plus" },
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
        />
      }
    >
      <Pane label="Sign-in">
        <Pane.Split>
          <Pane label="Settings">
            <Section
              title="Account types"
              actions={[
                { label: "View accounts", href: "/accounts" },
                { label: "Guide", icon: "book", href: "/guide" },
              ]}
            >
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
            <SettingsCategory title="Sessions" summary="How long people stay signed in on their devices.">
              <Setting
                label="Stay signed in"
                hint="After that, people have to sign in again."
                default="12 h"
                was={draft.changed("hours") ? `${draft.stored().hours} h` : undefined}
                error={hoursError()}
                action={
                  draft.value().hours === "12"
                    ? undefined
                    : { label: "Reset to default", icon: "arrow-back-up", onClick: () => draft.set("hours", "12") }
                }
              >
                <Input type="number" value={draft.value().hours} onInput={(value) => draft.set("hours", value)} end="h" />
              </Setting>
              <Setting
                label="Shared computers"
                hint="Sign out when nobody uses the computer."
                default="15 min"
                was={draft.changed("idleMinutes") ? `${draft.stored().idleMinutes} min` : undefined}
              >
                <Input type="number" value={draft.value().idleMinutes} onInput={(value) => draft.set("idleMinutes", value)} end="min" />
              </Setting>
            </SettingsCategory>
            <SettingsCategory
              title="App approval"
              summary="How the 6 paired devices and new apps get access."
              warning={draft.value().ask ? undefined : "New apps get access without asking anyone."}
              rare={
                <Setting
                  label="Address"
                  hint="Approval requests come from this address."
                  was={draft.changed("address") ? draft.stored().address : undefined}
                >
                  <Input type="url" value={draft.value().address} onInput={(value) => draft.set("address", value)} />
                </Setting>
              }
            >
              <Setting
                label="New apps ask first"
                hint="Apps on devices need approval before their first access."
                was={draft.changed("ask") ? onOff(draft.stored().ask) : undefined}
              >
                <Check switch label={onOff(draft.value().ask)} checked={draft.value().ask} onChange={(on) => draft.set("ask", on)} />
              </Setting>
              <Setting
                label="Admins pair directly"
                hint="Without confirmation by the person."
                was={draft.changed("direct") ? onOff(draft.stored().direct) : undefined}
              >
                <Check
                  switch
                  label={onOff(draft.value().direct)}
                  checked={draft.value().direct}
                  onChange={(on) => draft.set("direct", on)}
                />
              </Setting>
            </SettingsCategory>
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
                timeline
                label="Recently changed"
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
                  },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
        {/* The example confirms the change locally. In an app, return what the server actually saved. */}
        <UnsavedBar
          draft={draft}
          onSave={(value) => {
            const error = hoursError();
            if (error) throw new Error(error);
            return value;
          }}
        />
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  saved: () => <SigninSettings saved />,
};
