import { Button, Chip, Digest, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const lea = { name: "Lea Brandt" };
const jonas = { name: "Jonas Roth" };

export default showcase(Digest, {
  lead: "Shows who changed what and when, with the newest event first.",
  start: { content: "activity", timeline: true, place: true, detail: false },
  options: [
    { name: "content", values: { activity: "Activity", versions: "Versions" } },
    "timeline",
    { name: "place", label: "Place" },
    { name: "detail", label: "Can be expanded" },
  ],
  variants: {
    Timeline: {},
    Expandable: { detail: true },
    Versions: { content: "versions" },
    "Plain list": { timeline: false },
  },
  place: "pane",
  height: 320,
  example: (p) => {
    const [open, setOpen] = createSignal(true);
    return p.content === "activity" ? (
      <Digest
        label="Activity"
        timeline={p.timeline}
        activity={[
          {
            id: "offer",
            person: lea,
            actor: lea.name,
            text: (
              <>
                Approved <Text weight="strong">Offer 2026-118</Text>
              </>
            ),
            time: "09:42",
            at: "2026-12-22T09:42:00+01:00",
            place: p.place ? "Harbour office" : undefined,
            detail: p.detail ? () => <Text>The total changed from €4,860 to €5,120.</Text> : undefined,
            open: p.detail ? open() : undefined,
            onOpenChange: p.detail ? setOpen : undefined,
          },
          {
            id: "backup",
            icon: "code",
            actor: null,
            text: (
              <>
                Created <Text weight="strong">3 reminders</Text>
              </>
            ),
            time: "08:00",
            at: "2026-12-22T08:00:00+01:00",
            place: p.place ? "Invoices" : undefined,
            detail: p.detail ? () => <Text>Sent to Galerie Spree, Falk & Sons and Henrik Vogel.</Text> : undefined,
          },
          {
            id: "photos",
            person: jonas,
            actor: jonas.name,
            text: (
              <>
                Added <Text weight="strong">12 photos</Text>
              </>
            ),
            time: "Yesterday, 16:20",
            at: "2026-12-21T16:20:00+01:00",
            place: p.place ? "School kitchen" : undefined,
            detail: p.detail ? () => <Text href="/files/photos">Open the folder</Text> : undefined,
          },
          {
            id: "delivery",
            icon: "alert-triangle",
            iconLabel: "Failed",
            actor: null,
            text: (
              <>
                Could not send <Text weight="strong">Delivery note 88</Text>
              </>
            ),
            time: "Yesterday, 11:05",
            at: "2026-12-21T11:05:00+01:00",
            place: p.place ? "Harbour office" : undefined,
            detail: p.detail ? () => <Text>The address does not exist.</Text> : undefined,
          },
        ]}
      />
    ) : (
      <Digest
        label="Versions"
        timeline={p.timeline}
        activity={[
          {
            id: "v3",
            person: lea,
            actor: lea.name,
            text: <Text weight="strong">Version 3</Text>,
            tag: <Chip status="ok">Current</Chip>,
            current: true,
            time: "09:42",
            at: "2026-12-22T09:42:00+01:00",
            description: "Shelves for the archive added",
          },
          {
            id: "v2",
            person: jonas,
            actor: jonas.name,
            text: <Text weight="strong">Version 2</Text>,
            time: "18 Dec, 14:10",
            at: "2026-12-18T14:10:00+01:00",
            description: "New delivery date",
            end: <Button icon="arrow-back-up" label="Restore version 2" variant="ghost" onClick={() => {}} />,
          },
          {
            id: "v1",
            person: lea,
            actor: lea.name,
            text: <Text weight="strong">Version 1</Text>,
            time: "15 Dec, 10:30",
            at: "2026-12-15T10:30:00+01:00",
            description: "First draft",
            end: <Button icon="arrow-back-up" label="Restore version 1" variant="ghost" onClick={() => {}} />,
          },
        ]}
      />
    );
  },
});
