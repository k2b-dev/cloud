import type { Page } from "playwright";

/** Read the real v2 spacing selectors; compare only a detached copy, never the live page. */
export const measureV2Wrappers = (page: Page, root: string, skip: string): Promise<string[]> =>
  page.evaluate(
    ({ root: selector, skip }) => {
      const root = document.querySelector(selector);
      if (!root) return [];
      const part = "[data-k2-part]";
      const clear = (color: string) => !color || color === "transparent" || /rgba\(.*,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color);
      const ownsBox = (element: Element) => {
        const style = getComputedStyle(element);
        return (
          !["block", "inline", "contents"].includes(style.display) ||
          style.position !== "static" ||
          style.overflowX !== "visible" ||
          style.overflowY !== "visible" ||
          !clear(style.backgroundColor) ||
          style.backgroundImage !== "none" ||
          style.boxShadow !== "none" ||
          style.outlineStyle !== "none" ||
          ["top", "right", "bottom", "left"].some((side) =>
            ["border", "padding", "margin"].some(
              (property) =>
                Number.parseFloat(style.getPropertyValue(property === "border" ? `border-${side}-width` : `${property}-${side}`)) !== 0,
            ),
          ) ||
          ["::before", "::after"].some((pseudo) => !["none", "normal"].includes(getComputedStyle(element, pseudo).content))
        );
      };
      const candidates = Array.from(root.querySelectorAll("*")).filter(
        (element) =>
          !element.matches(`${part}, solid-island, solid-client`) &&
          !Array.from(element.classList).some((name) => name.startsWith("k2-")) &&
          !element.closest(skip) &&
          element.parentElement?.closest(part) &&
          (element.querySelector(part) || (element.previousElementSibling?.matches(part) && element.nextElementSibling?.matches(part))) &&
          [element, ...Array.from(element.querySelectorAll(part))].some((child) =>
            child.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true }),
          ) &&
          !ownsBox(element),
      );
      if (!candidates.length) return [];

      const selectors: string[] = [];
      const readRules = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
          if (rule instanceof CSSSupportsRule && !CSS.supports(rule.conditionText)) continue;
          if (
            rule instanceof CSSStyleRule &&
            rule.selectorText.includes(".k2-") &&
            /[>+~]/.test(rule.selectorText) &&
            Array.from(rule.style).some((property) => /^(margin|padding|gap|row-gap|column-gap|border)(-|$)/.test(property))
          )
            selectors.push(rule.selectorText);
          if (rule instanceof CSSImportRule && rule.styleSheet) readSheet(rule.styleSheet);
          else if ("cssRules" in rule) readRules((rule as CSSGroupingRule).cssRules);
        }
      };
      const readSheet = (sheet: CSSStyleSheet) => {
        if (sheet.disabled || (sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches)) return;
        try {
          readRules(sheet.cssRules);
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
          // Cross-origin fonts and other host styles need not expose their rules.
        }
      };
      for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) readSheet(sheet);
      if (!selectors.length) return ["app wrapper check: no readable v2 spacing selectors; load v2.css from the same origin or with CORS"];

      const original = [document.documentElement, ...Array.from(document.documentElement.querySelectorAll("*"))];
      const copy = document.documentElement.cloneNode(true);
      if (!(copy instanceof Element)) return [];
      const copies = [copy, ...Array.from(copy.querySelectorAll("*"))];
      const twins = new Map(original.map((element, index) => [element, copies[index]!]));
      const before = selectors.map((selector) => new Set(copy.querySelectorAll(selector)));
      const name = (element: Element) =>
        `${element.localName}${Array.from(element.classList)
          .map((name) => `.${name}`)
          .join("")}`;
      const title = (element: Element) => `${element.getAttribute("data-k2-part")} (${name(element)})`;
      const problems: string[] = [];
      for (const wrapper of candidates) {
        const twin = twins.get(wrapper)!;
        const parent = twin.parentElement!;
        const next = twin.nextSibling;
        const children = Array.from(twin.childNodes);
        twin.replaceWith(...children);
        const changed = new Set<Element>();
        selectors.forEach((selector, index) => {
          for (const element of copy.querySelectorAll(selector))
            if (element.matches(part) && !before[index]!.has(element)) changed.add(element);
        });
        parent.insertBefore(twin, next);
        twin.append(...children);
        if (!changed.size) continue;
        const neighbours = [wrapper.parentElement!.closest(part), wrapper.previousElementSibling, wrapper.nextElementSibling].filter(
          (element): element is Element => !!element?.matches(part),
        );
        const around = new Set([...neighbours.map(title), ...Array.from(changed, title)]);
        problems.push(
          `app wrapper without box: ${name(wrapper)} between ${[...around].join(" and ")} breaks a v2 spacing selector; remove the wrapper, or use the v2 part meant for grouping (Section, Group or Inline)`,
        );
      }
      return problems;
    },
    { root, skip },
  );
