import { expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../ssr-test-plugin";

const { PublicFormField } = await import("./PublicFormField");

test("every legacy public control has a v2 question, optional marker and accessible name without required stars", () => {
  for (const type of ["longtext", "resource", "principal", "object_list"])
    for (const required of [true, false]) {
      const label = `${type} ${required ? "required" : "optional"}`;
      const html = renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(PublicFormField, {
              field: {
                id: "Legacy1",
                name: label,
                type,
                required,
                config:
                  type === "longtext"
                    ? { markdown: true }
                    : type === "object_list"
                      ? {
                          fields: [
                            { id: "Amount", name: "Amount", type: "number", required: true },
                            { id: "Note01", name: "Note", type: "text" },
                          ],
                        }
                      : {},
              },
              entry: { kind: "user_input", fieldId: "Legacy1", required },
              value: type === "longtext" ? "Meine Angaben" : type === "object_list" ? [{ Amount: "2", Note01: "Rad" }] : null,
              onChange: () => undefined,
            });
          },
        }),
      );
      expect(html).toContain('data-k2-part="Field"');
      expect(html).toContain(label);
      expect(html).not.toContain("*");
      expect(html.match(/class="k2-field-optional"/g)?.length ?? 0).toBe(required ? 0 : 1);
      if (type === "object_list") {
        expect(html).toContain(`<legend class="sr-only">${label}`);
        expect(html).toContain("Amount");
      } else expect(html).toContain(`aria-label="${label}"`);
    }
});
