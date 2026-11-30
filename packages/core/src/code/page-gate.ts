import { readFileSync } from "node:fs";
import { type CodePageFinding, codeFrameDocument, codePageTitle } from "@k2b/cloud/code";
import { Window } from "happy-dom";

/** Findings one page may return; a page with more has bigger problems than a longer list shows. */
export const CODE_PAGE_FINDINGS_MAX = 30;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");

type AxeResult = { violations: { id: string; impact: string | null; help: string; nodes: { target: unknown[] }[] }[] };
const selector = (target: unknown[] | undefined) => (target ?? []).map(String).join(" ").slice(0, 200) || undefined;

/** Values in a style that break a phone's width (390 px), stretch the frame, or float out of the page's flow. */
function layoutFindings(styles: { text: string; target?: string }[]): CodePageFinding[] {
  const findings: CodePageFinding[] = [];
  for (const style of styles) {
    // Rules inside a media query decide for themselves at which width they apply.
    const text = style.text.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    for (const match of text.matchAll(/(?:^|[;{\s])(min-width|width)\s*:\s*(\d+(?:\.\d+)?)px/g))
      if (Number(match[2]) > 390)
        findings.push({
          code: "page_fixed_width",
          severity: "error",
          message: `${match[1]}: ${match[2]}px is wider than a phone (390 px); use max-width, percentages or a media query.`,
          ...(style.target ? { target: style.target } : {}),
        });
    if (/(?:^|[;{\s])(?:min-)?height\s*:\s*100d?vh/.test(text))
      findings.push({
        code: "page_viewport_height",
        severity: "error",
        message: "A height of 100vh follows the frame, which grows with the page; let the content decide the height.",
        ...(style.target ? { target: style.target } : {}),
      });
    if (/position\s*:\s*fixed/.test(text))
      findings.push({
        code: "page_fixed_position",
        severity: "warning",
        message: "position: fixed sticks to the frame, not to the screen; the frame is as tall as the page.",
        ...(style.target ? { target: style.target } : {}),
      });
  }
  return findings;
}

/**
 * Cloud's quality gate for one Code page: the page as the frame holds it, read by a DOM without layout and without
 * running any of the page's scripts, then axe's accessibility rules that need no layout, and checks for what breaks
 * a page on a phone or inside the frame. It never loads anything: no script, style, image or frame.
 */
export async function checkCodePage(body: string): Promise<CodePageFinding[]> {
  const window = new Window({
    url: "https://code-page.invalid/",
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
      disableComputedStyleRendering: true,
      navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true },
    },
  });
  try {
    const document = window.document;
    document.write(codeFrameDocument({ body, locale: "en", theme: "light" }));
    const findings: CodePageFinding[] = [];
    if (!codePageTitle(body))
      findings.push({
        code: "page_title",
        severity: "error",
        message: "The page has no <title>; Cloud shows its title outside the frame.",
      });
    // The page's own markup only: Cloud's head carries a script by design.
    for (const element of document.body.querySelectorAll(
      "script[src], link[href], img[src], source[src], video[src], audio[src], iframe, object, embed",
    )) {
      const address = element.getAttribute("src") ?? element.getAttribute("href") ?? "";
      const tag = element.tagName.toLowerCase();
      if (tag === "iframe" || tag === "object" || tag === "embed")
        findings.push({ code: "page_nested_frame", severity: "error", message: `<${tag}> cannot load inside a Code page.`, target: tag });
      else if (!/^(?:data|blob):/i.test(address))
        findings.push({
          code: "page_external_resource",
          severity: "error",
          message: `${tag} loads "${address.slice(0, 120)}", which the frame blocks; inline the file as a data: URL or SVG, or read data through cloud.fetch.`,
          target: tag,
        });
    }
    for (const input of document.body.querySelectorAll(
      'input[type="password" i], input[autocomplete*="password" i], input[autocomplete="one-time-code" i]',
    ))
      findings.push({
        code: "page_credentials",
        severity: "error",
        message: "A Code page never asks for passwords or codes; Cloud warns visitors not to enter them.",
        target: input.getAttribute("name") ? `input[name="${input.getAttribute("name")}"]` : "input",
      });
    for (const table of document.body.querySelectorAll("table"))
      if ((table.querySelector("tr")?.children.length ?? 0) > 4 && !table.closest(".scroll"))
        findings.push({
          code: "page_wide_table",
          severity: "warning",
          message: 'A table with more than four columns needs <div class="scroll"> around it, or it overflows a phone.',
          target: "table",
        });
    findings.push(
      ...layoutFindings([
        ...[...document.body.querySelectorAll("style")].map((style) => ({ text: style.textContent ?? "" })),
        ...[...document.body.querySelectorAll("[style]")].map((element) => ({
          text: `{${element.getAttribute("style")}}`,
          target: element.tagName.toLowerCase(),
        })),
      ]),
    );
    // axe runs in the page's DOM; it is Cloud's script, the page's own scripts stay off.
    window.eval(axeSource);
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<AxeResult> } }).axe;
    const result = await axe.run(document, {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
      // Without layout these rules cannot measure: colours, sizes and scrolling need the browser.
      rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, "scrollable-region-focusable": { enabled: false } },
    });
    for (const violation of result.violations)
      for (const node of violation.nodes.slice(0, 3)) {
        const target = selector(node.target);
        findings.push({
          code: `axe_${violation.id.replaceAll("-", "_")}`,
          severity: violation.impact === "critical" || violation.impact === "serious" ? "error" : "warning",
          message: violation.help,
          ...(target ? { target } : {}),
        });
      }
    return findings.slice(0, CODE_PAGE_FINDINGS_MAX);
  } finally {
    await window.happyDOM.close();
  }
}
