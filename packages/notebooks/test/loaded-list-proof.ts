import type { Locator, Page } from "playwright";

/** A capture-only record of the loaded DOM, boxes and computed styles, shared by main and the branch. */
export const recordLoadedList = async (name: string, root: Locator, page: Page) => {
  if (process.env.QM_PROOF !== "1") return;
  await root.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  const record = await root.evaluate((root) => {
    const origin = root.getBoundingClientRect();
    const properties = [
      "display",
      "position",
      "box-sizing",
      "min-height",
      "padding",
      "margin",
      "gap",
      "align-items",
      "justify-content",
      "grid-template-columns",
      "font-family",
      "font-size",
      "font-weight",
      "line-height",
      "letter-spacing",
      "color",
      "background-color",
      "border-top",
      "border-bottom",
      "border-left",
      "border-right",
      "border-radius",
      "text-align",
      "white-space",
      "overflow",
      "text-overflow",
    ];
    return {
      box: { x: origin.x, y: origin.y, width: origin.width, height: origin.height },
      nodes: [root, ...root.querySelectorAll("*")].map((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          tag: element.tagName,
          class: element.getAttribute("class"),
          text: element.children.length ? null : element.textContent,
          box: { x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height },
          styles: Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)])),
        };
      }),
    };
  });
  await Bun.write(`notebooks-validation/${name}.json`, `${JSON.stringify(record, null, 2)}\n`);
};
