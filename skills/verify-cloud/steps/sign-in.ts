import type { Page } from "playwright";

/** The local administrator signs in, accepts the terms when a new stack asks for them, and the Dashboard greets them. */
export default async (page: Page) => {
  await page.getByRole("textbox", { name: "Token" }).fill("dev-admin");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(auth\/continue|app\/)/);
  if (page.url().includes("/auth/continue")) {
    await page.getByRole("checkbox", { name: /^I accept/ }).check();
    await page.getByRole("button", { name: "Accept and continue" }).click();
  }
  await page.waitForURL("**/app/dashboard");
  await page.getByText(/, Admin$/).waitFor();
};
