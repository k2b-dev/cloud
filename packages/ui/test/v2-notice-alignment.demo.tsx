import { For } from "solid-js";
import { Notice } from "../src/v2";

const cases = (["note", "ai", "bad", "warn"] as const).flatMap((tone) =>
  [false, true].flatMap((inset) =>
    ([false, true, "primary"] as const).flatMap((deeds) =>
      [false, true].flatMap((bare) =>
        [false, true].flatMap((wrap) => [false, true].map((titled) => ({ tone, inset, deeds, bare, wrap, titled }))),
      ),
    ),
  ),
);

export function Demo() {
  return (
    <For each={cases}>
      {(item) => (
        <section
          data-case={`${item.tone}-${item.inset}-${item.deeds}-${item.bare}-${item.wrap}-${item.titled}`}
          style={item.wrap ? { "max-width": "400px" } : undefined}
        >
          <Notice
            tone={item.tone}
            inset={item.inset}
            icon={item.bare ? false : undefined}
            title={
              item.titled
                ? item.wrap
                  ? "Whether the form arrived is not confirmed, and the connection status is not known yet"
                  : "Connection status"
                : undefined
            }
            actions={item.deeds ? [{ label: "Erneut versuchen", onClick: () => undefined }] : undefined}
            primary={item.deeds === "primary" ? { label: "Neu laden", onClick: () => undefined } : undefined}
          >
            {item.wrap
              ? "The connection is available. The next update includes delivery information, the latest activity and all repair instructions for the workshop and the accounting team."
              : "The connection is available."}
          </Notice>
        </section>
      )}
    </For>
  );
}
