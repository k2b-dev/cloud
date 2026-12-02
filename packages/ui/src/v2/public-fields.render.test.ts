import { beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { serverMarkup } from "../../test/v2-behavior/harness";

let document: Window["document"];
beforeAll(async () => {
  document = new Window().document;
  document.body.innerHTML = await serverMarkup("../v2-public-fields");
});

test("an amount opts into end alignment while ordinary inputs retain their default", () => {
  const amount = document.querySelector('input[name="amount"]')!;
  expect(amount.getAttribute("value")).toBe("150,00");
  expect(amount.closest(".k2-input")!.getAttribute("data-align")).toBe("end");
  expect(amount.closest(".k2-input")!.querySelector(".k2-input-end")!.textContent).toBe("€");
  expect(document.querySelector('input[name="default"]')!.closest(".k2-input")!.hasAttribute("data-align")).toBe(false);
});

test("unlabelled Fields keep the Check's own name and error without an empty label or group", () => {
  for (const name of ["consent", "plain-consent", "row-consent"]) {
    const input = document.querySelector(`input[name="${name}"]`)!;
    const field = input.closest(".k2-field")!;
    expect(field.querySelector(".k2-field-label")).toBeNull();
    expect(field.hasAttribute("role")).toBe(false);
    expect(field.hasAttribute("aria-labelledby")).toBe(false);
    expect(input.hasAttribute("aria-labelledby")).toBe(false);
    expect(input.closest("label")!.textContent.trim().length).toBeGreaterThan(0);
  }
  expect(document.querySelector('input[name="consent"]')!.hasAttribute("required")).toBe(true);
  expect(document.querySelector('input[name="self-named"]')!.getAttribute("aria-label")).toBe("Eigene Bezeichnung");
});

test("server-rendered checkbox and radio inputs inherit their Field's invalid state and description", () => {
  for (const name of ["consent", "labelled-consent", "pickup", "parts", "row-consent"]) {
    for (const input of document.querySelectorAll(`input[name="${name}"]`)) {
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const description = document.getElementById(input.getAttribute("aria-describedby")!);
      expect(description?.textContent).toContain("Bitte bestätige das");
      expect(description?.getAttribute("role")).toBe("alert");
    }
  }
  expect(document.querySelector('input[name="plain-consent"]')!.hasAttribute("aria-invalid")).toBe(false);
});
