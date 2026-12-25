import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../test-ssr";
import { siteFor } from "../../site";
import { passwordMessages } from "./messages";

const { LocaleProvider } = await import("@k2b/ui");
const { tools } = await import("..");
const { default: PasswordGenerator } = await import("./PasswordGenerator.island");

test("the server renders no password, and the chips the browser shows after it made one", () => {
  const html = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(PasswordGenerator, { site: siteFor(tools, "de", "password") });
      },
    }),
  );
  // the drawing's signs are empty: no secret in the markup, and nothing the island would replace with another one
  expect(html).toMatch(/font-size:min\([^"]*"><\/span>/);
  expect(html).not.toContain("Stärke: ");
  // The slider already shows the length. The chips name only the character classes.
  const chips = [...html.matchAll(/data-k2-part="Chip"[^>]*><span class="k2-chip-text">([^<]+)</g)].map((match) => match[1]);
  expect(chips).toEqual(["Großbuchstaben", "Kleinbuchstaben", "Ziffern"]);
});

test("the words are complete in German", () => {
  expect(passwordMessages.check()).toEqual([]);
  expect(passwordMessages.resolve(["de"]).t.copyPassword).toBe("Passwort kopieren");
  expect(passwordMessages.resolve(["fr"]).locale).toBe("en");
});
