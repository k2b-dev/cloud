import { Cover, Facts, Field, Input, Section, SectionBody } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const harbour = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 300" preserveAspectRatio="xMidYMid slice">
    <path fill="#f6d9b8" d="M0 0h900v300H0z"/>
    <circle cx="640" cy="120" r="46" fill="#fff3dc"/>
    <path fill="#8fb0b8" d="M0 175 150 95l120 70 130-90 190 95 130-60 180 80v130H0z"/>
    <path fill="#3f7482" d="M0 195h900v105H0z"/>
    <path fill="#fdf6ec" d="M250 205V92l70 105zM240 205v-90l-46 82z"/>
    <path fill="#8a4b2f" d="M180 210h160l-26 26H206z"/>
  </svg>`,
)}`;

export default showcase(Cover, {
  lead: "A picture across the top of a place that shows at once where the person is.",
  start: { picture: "shown", slim: false, content: "place" },
  options: [
    { name: "picture", values: { shown: "Shown", failed: "Failed to load", none: "None" } },
    "slim",
    { name: "content", label: "Below it", values: { place: "A place", form: "A form" } },
  ],
  variants: {
    Banner: {},
    "Slim above a form": { slim: true, content: "form" },
    "No picture": { picture: "none" },
  },
  place: "pane",
  height: 380,
  example: (p) => {
    const [guests, setGuests] = createSignal("12");
    return (
      <>
        <Cover
          src={p.picture === "shown" ? harbour : p.picture === "failed" ? "data:image/png;base64,none" : undefined}
          alt="A sailing boat in the harbour at sunset"
          slim={p.slim}
        />
        {p.content === "place" ? (
          <Section title="Harbour house">
            <Facts
              items={[
                { label: "Address", value: "4 Quay Street" },
                { label: "Rooms", value: "3 rooms for up to 40 guests" },
                { label: "Contact", value: "Lea Brandt" },
              ]}
            />
          </Section>
        ) : (
          <Section title="Book the harbour house">
            <SectionBody>
              <Field label="Guests">
                <Input value={guests()} onInput={setGuests} />
              </Field>
            </SectionBody>
          </Section>
        )}
      </>
    );
  },
});
