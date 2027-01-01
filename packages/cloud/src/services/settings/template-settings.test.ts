import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { AccountActionNoticeSchema } from "../../shared/account-action-notice";
import { nestTemplateValues, templateProblem, templateProblemMessage } from "../../shared/template-placeholders";
import { renderLiquidTemplate } from "../../shared/template-rendering";
import { SETTINGS, validateSettingInput, validateSettingValue } from "./defaults";
import { fillTemplateSetting } from "./templates";

// Every template that Cloud has: the emails, the notice after a change of an account and the instructions of the AI.
const templates = SETTINGS.flatMap((def) => (def.kind === "template" ? [def] : []));
const ofKey = (key: string) => templates.find((def) => def.key === key)!;
const refusal = (key: string, value: string, locale = "en") => {
  const result = validateSettingInput(ofKey(key), value, locale);
  return result.ok ? null : result.error;
};

test("Cloud has these templates", () => {
  // A new one stops here once: its sender fills it through `renderTemplateSetting`, with exactly these names.
  expect(templates.map((def) => def.key).sort()).toEqual([
    "ai.global_instructions",
    "mail.account_expiry_reminder",
    "mail.account_request_denial",
    "mail.ipa_email_login_hint",
    "mail.magic_link_login",
    "mail.password_reset",
    "mail.user_welcome_freeipa",
    "mail.user_welcome_local",
    "user.action_notice",
  ]);
});

describe.each(templates.map((def) => def.key))("%s", (key) => {
  const def = ofKey(key);
  const allowed = def.templateVars!;

  test("the text that Cloud ships with can be saved, and knows every name it uses", () => {
    expect(refusal(key, String(def.default))).toBeNull();
    expect(templateProblem(String(def.default), allowed)).toBeNull();
  });

  test("a placeholder that it does not know is refused, and the message names it and the allowed ones", () => {
    for (const template of [`${def.default}{{ MAGIC_LNK }}`, `{% if ${allowed[0]} == "never" %}{{ MAGIC_LNK }}{% endif %}`]) {
      const en = refusal(key, template);
      expect(en).toStartWith("This template does not know {{ MAGIC_LNK }}. It knows: ");
      const de = refusal(key, template, "de");
      expect(de).toStartWith("Diese Vorlage kennt {{ MAGIC_LNK }} nicht. Sie kennt: ");
      for (const name of allowed) for (const message of [en, de]) expect(message).toContain(`{{ ${name} }}`);
    }
  });

  test("what can be saved can be filled, also with empty values", () => {
    const template = allowed.map((name) => `{{ ${name} }}{% if ${name} != blank %}{{ ${name} | upcase }}{% endif %}`).join(" ");
    expect(refusal(key, template)).toBeNull();
    for (const value of ["text", ""]) {
      const values = nestTemplateValues(Object.fromEntries(allowed.map((name) => [name, value])));
      expect(renderLiquidTemplate(template, values).trim().length > 0).toBe(value !== "");
    }
  });

  test("a stored template with an unknown placeholder stays readable", () => {
    // The notice has checked its names on reading since it exists, so such a stored notice counts as unreadable.
    expect(validateSettingValue(def, "{{ MAGIC_LNK }}").ok).toBe(key !== "user.action_notice");
  });
});

test("the notice after a change of an account declares exactly the names it is filled with", () => {
  expect([...ofKey("user.action_notice").templateVars!].sort()).toEqual(Object.keys(AccountActionNoticeSchema.shape).sort());
});

describe("templates that cannot be filled", () => {
  const key = "mail.password_reset";

  test("unknown filters, broken syntax and names inside other tags are refused", () => {
    expect(refusal(key, "{{ RESET_LINK | no_such_filter }}")).toContain("no_such_filter");
    expect(refusal(key, "{% if RESET_LINK %}open")).toStartWith("Cloud cannot read this template:");
    expect(refusal(key, "{% if RESET_LINK %}open", "de")).toStartWith("Cloud kann diese Vorlage nicht lesen:");
    expect(refusal(key, "{% assign link = RESET_LNK %}{{ link }}")).toContain("{{ RESET_LNK }}");
    expect(refusal(key, "{{ RESET_LINK | append: SUFIX }}")).toContain("{{ SUFIX }}");
  });

  test("names of its own and loops stay allowed", () => {
    expect(refusal(key, "{% assign link = RESET_LINK %}{{ link }}{% for i in (1..2) %}{{ i }}{% endfor %}")).toBeNull();
    // Older templates wrote their conditions in Mustache; Cloud still takes them over when they are saved.
    expect(refusal(key, "{{#CONTACT_EMAIL}}{{CONTACT_EMAIL}}{{/CONTACT_EMAIL}}")).toBeNull();
  });

  test("a template that works only with every value is refused, and the message names the empty one", () => {
    // `help` exists only when there is a contact address.
    const template = "{% if CONTACT_EMAIL != blank %}{% assign help = CONTACT_EMAIL %}{% endif %}{{ help }}";
    expect(refusal(key, template)).toStartWith("Cloud cannot fill this template when its placeholders are empty: ");
    const other = "{% if CONTACT_EMAIL != blank or APP_NAME == blank %}{% assign help = APP_NAME %}{% endif %}{{ help }}";
    expect(refusal(key, other)).toStartWith("Cloud cannot fill this template when {{ CONTACT_EMAIL }} is empty: ");
  });

  test("a part of a placeholder is known, a name that only starts alike is not", () => {
    expect(refusal(key, "{{ APP_NAME.size }}")).toBeNull();
    expect(refusal(key, "{{ APP_NAMES }}")).toContain("{{ APP_NAMES }}");
    expect(refusal("ai.global_instructions", "{{ user.displayName }}")).toBeNull();
    expect(refusal("ai.global_instructions", "{{ user.displayNam }}")).toContain("{{ user.displayNam }}");
  });

  test("without any placeholder the message says so", () => {
    expect(templateProblemMessage(templateProblem("{{ X }}", [])!)).toBe("This template does not know {{ X }}. It has no placeholders.");
  });
});

describe("filling a stored template", () => {
  const key = "mail.magic_link_login";
  const secret = "synthetic-code-4711";
  const values = { TOKEN: secret, MAGIC_LINK: `https://cloud.example.test/auth/${secret}`, APP_NAME: "Cloud" };
  let warned: ReturnType<typeof spyOn<typeof console, "warn">>;
  let failed: ReturnType<typeof spyOn<typeof console, "error">>;
  beforeEach(() => {
    warned = spyOn(console, "warn").mockImplementation(() => {});
    failed = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    failed.mockRestore();
  });

  test("a valid template is used as it is", () => {
    expect(fillTemplateSetting(key, "<p>{{ TOKEN }}</p>", values)).toBe(`<p>${secret}</p>`);
    expect(warned).not.toHaveBeenCalled();
  });

  test.each([
    ["an unknown placeholder", "{{ TOKEN }} {{ MAGIC_LNK }}", { reason: "placeholders", unknownPlaceholders: ["MAGIC_LNK"] }],
    // Liquid's own error for this one reads "undefined variable: APP_NAME.<the code>".
    ["a name that is looked up with a value", "{{ APP_NAME[TOKEN] }}", { reason: "unfillable" }],
    ["broken syntax", "{% if TOKEN %}open", { reason: "unreadable" }],
  ])("%s gives way to the shipped text, and the log names the setting without a value", (_, template, logged) => {
    const filled = fillTemplateSetting(key, template, values);
    expect(filled).toBe(renderLiquidTemplate(String(ofKey(key).default), values));
    expect(filled).toContain(secret);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]!.at(-1)).toEqual({ setting: key, ...logged });
    expect(JSON.stringify([...warned.mock.calls, ...failed.mock.calls])).not.toContain(secret);
  });
});
