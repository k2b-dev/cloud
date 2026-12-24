// Recipe: a page to read. The text in Prose (Markdown, rendered safely), a token to copy in Facts mono, the files as
// Tiles, and a drawing of its own in a Canvas inside its Section. What has no v2 primitive yet is a k2b-ui gap.
// Empty, loading and failed stand where the text would stand; the head with its deeds stays (see `states` at the end).
import {
  Band,
  Bar,
  Button,
  Canvas,
  Empty,
  Facts,
  Failed,
  Illustration,
  Loading,
  Pane,
  Prose,
  Section,
  Text,
  Tiles,
  Workspace,
} from "@k2b/ui/v2";

const guide = `## Set up the device

Every new workplace gets an **inventory number**. Scan the code on the device to start the setup.

- Assign the device to a team.
- Install the current software.
- Make a test call with support.

Questions? Ask [IT services](mailto:it@example.org).`;

type Props = { text?: string; loading?: boolean; failed?: boolean };

export default function IntakeGuide(props: Props) {
  const text = () => props.text ?? guide;
  return (
    <Workspace
      head={
        <Bar
          start={<Text type="lead">Set up a workplace</Text>}
          end={
            <>
              <Button variant="ghost" icon="share" label="Share" />
              <Button variant="primary" floats icon="pencil">
                Edit
              </Button>
            </>
          }
        />
      }
      primary={{ label: "Edit", icon: "pencil" }}
    >
      <Pane label="Set up a workplace">
        {props.failed ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Guide not loaded"
            text="{action} to see the setup steps."
            onRetry={() => location.reload()}
          />
        ) : props.loading ? (
          // as many rows as the text usually has lines, so nothing moves when it comes
          <Loading rows={6} />
        ) : !text() ? (
          <Empty illustration={<Illustration name="folder" />} title="This guide is empty" text="Choose Edit to add the first step." />
        ) : (
          <>
            <Band>
              {/* "Edit" opens the Markdown editor of @k2b/editor in a Canvas, in place of this text */}
              <Prose markdown={text()} />
            </Band>
            <Section title="Scanner access">
              {/* k2b-ui gap: no code block with highlighting in v2; a value to copy is a Facts item with mono and copy. */}
              <Facts items={[{ label: "Device key", value: "demo_it_7Q2K-94RT-XM3D", mono: true, copy: "demo_it_7Q2K-94RT-XM3D" }]} />
            </Section>
            <Section title="Attachments">
              <Tiles
                label="Attachments"
                items={[
                  { icon: "file-type-pdf", title: "Checklist.pdf", meta: "84 KB", href: "#checklist" },
                  { icon: "photo", title: "Yard plan.jpg", meta: "1.2 MB", href: "#yard-plan" },
                  { icon: "video", title: "Setup.mp4", meta: "38 MB", href: "#setup" },
                ]}
              />
            </Section>
            <Section title="Yard plan" summary="IT support is in Hall B, next to Gate 2.">
              {/* A drawing of its own (a plan, a map, a chart of @k2b/ui) stands in a Canvas; inside it, CSS is free. */}
              <Canvas label="Plan of the yard with Gate 2 and Hall B" height={160}>
                <svg viewBox="0 0 400 160" width="100%" height="100%" style={{ display: "block" }} role="img" aria-label="Plan of the yard">
                  <rect x="20" y="20" width="160" height="120" style={{ fill: "var(--k2-n100)" }} />
                  <rect x="220" y="20" width="160" height="120" style={{ fill: "var(--k2-app-tint)" }} />
                  <text x="100" y="84" text-anchor="middle" style={{ font: "var(--k2-t-meta)", fill: "var(--k2-subtle)" }}>
                    Hall A
                  </text>
                  <text x="300" y="84" text-anchor="middle" style={{ font: "var(--k2-t-meta)", fill: "var(--k2-app-text)" }}>
                    Hall B · Gate 2
                  </text>
                </svg>
              </Canvas>
            </Section>
          </>
        )}
      </Pane>
    </Workspace>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <IntakeGuide text="" />,
  loading: () => <IntakeGuide loading />,
  failed: () => <IntakeGuide failed />,
};
