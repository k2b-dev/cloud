import { Button, Facts, Section, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** In an app this is the address of a photo. */
const photo = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"><path fill="#dbeafe" d="M0 0h300v200H0z"/><path fill="#cbd5c0" d="M0 160h300v40H0z"/><path fill="#c98f6b" d="M70 60h160v104H70z"/><path fill="#7c4a34" d="m58 64 92-44 92 44z"/><path fill="#f8fafc" d="M90 80h28v28H90zm92 0h28v28h-28z"/><path fill="#475569" d="M136 112h28v52h-28z"/></svg>',
)}`;

export default showcase(Facts, {
  lead: "Shows values with their labels, such as the contact details of a customer.",
  start: { show: "contact", copy: true, change: false, fixedLabels: false, lines: false, media: false, loading: false },
  options: [
    { name: "show", label: "Content", values: { contact: "Contact", calculation: "Calculation", line: "One line" } },
    { name: "copy", label: "Copy buttons" },
    { name: "change", label: "Edit buttons" },
    "lines",
    { name: "media", label: "Picture" },
    { name: "fixedLabels", label: "Shared label width" },
    "loading",
  ],
  variants: {
    Contact: {},
    "With edit buttons": { copy: false, change: true },
    "With lines": { lines: true, copy: false },
    "With a picture": { media: true, copy: false },
    Calculation: { show: "calculation" },
    "One line": { show: "line" },
    Loading: { loading: true },
  },
  place: "pane",
  height: 310,
  example: (p) => (
    <Section title={p.show === "contact" ? "Contact" : "Invoice IN-1840"} measure>
      {p.show === "calculation" ? (
        <Facts
          items={[
            { label: "Invoice amount", value: "€1,190.00" },
            { label: "Discount 2%", value: "€23.80", sign: "−" },
            { label: "Bank fee", value: "€4.90", sign: "+" },
          ]}
          total={{ label: "To pay", value: "€1,171.10" }}
          fixedLabels={p.fixedLabels}
          loading={p.loading}
        />
      ) : p.show === "line" ? (
        <Facts
          inline
          items={[
            { label: "Sent", value: "28 Nov" },
            { label: "Due", value: "12 Dec" },
            { label: "Open", value: "€1,240.00" },
          ]}
          end={
            <Button variant="text" icon="printer">
              Print
            </Button>
          }
          loading={p.loading}
        />
      ) : (
        <Facts
          items={[
            {
              label: "Phone",
              value: <Text href="tel:+4930555014">+49 30 555 014</Text>,
              hint: "Weekdays until 17:00",
              copy: p.copy ? "+49 30 555 014" : undefined,
              end: p.change ? <Button variant="ghost" icon="pencil" label="Change phone number" /> : undefined,
            },
            {
              label: "Email",
              value: <Text href="mailto:office@example.org">office@example.org</Text>,
              copy: p.copy ? "office@example.org" : undefined,
              end: p.change ? <Button variant="ghost" icon="pencil" label="Change email address" /> : undefined,
            },
            { label: "Customer ID", value: "C1042-7F3A", mono: true, copy: p.copy ? "C1042-7F3A" : undefined },
            { label: "Request", value: "Please call in the afternoon.", quote: true },
          ]}
          fixedLabels={p.fixedLabels}
          lines={p.lines}
          media={p.media ? <img src={photo} alt="The office, a brick house with two windows" /> : undefined}
          loading={p.loading}
        />
      )}
    </Section>
  ),
});
