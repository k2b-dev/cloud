/**
 * The custom properties `@ui-sdk/core` positions popups and moves drawers with, as core registers them. Core registers
 * them on a popup's or drawer's first use, and on a page that has painted (every server-rendered one) only once the
 * browser is idle. A registration makes WebKit recalculate the style of the whole page: on Mail, a second full
 * recalculation of about 150 ms right after the islands mount (#5633), and again when the first drawer opens.
 * Registered in the page's head, before anything is styled, they cost nothing; core's own registration then finds them
 * registered and changes nothing. The contract test (`popup-properties.browser.test.ts`) checks these against core on
 * every update.
 */
const definitions: PropertyDefinition[] = [
  // a popup's room beside its anchor (core's position.ts)
  { name: "--available-height", syntax: "*", inherits: false },
  { name: "--available-width", syntax: "*", inherits: false },
  // a drawer's drag and its stack (core's sheet-effects.ts)
  { name: "--drawer-progress", syntax: "<number>", inherits: false, initialValue: "0" },
  { name: "--drawer-dim", syntax: "<number>", inherits: false, initialValue: "0" },
  { name: "--drawer-expand", syntax: "<number>", inherits: false, initialValue: "0" },
  { name: "--drawer-stack", syntax: "<number>", inherits: false, initialValue: "0" },
];

/**
 * A script for the page's `<head>`, inline and before the body, as `keyboardPlatformScript`: it registers the custom
 * properties v2's popups and drawers use, so registering them later never restyles the whole page. Without it a page
 * works the same and pays that once after its islands mount. A browser without `CSS.registerProperty` skips it.
 * @example `<head><script>${popupPropertiesScript}</script>…`
 */
export const popupPropertiesScript = `!function(){var c=window.CSS;if(c&&c.registerProperty)${JSON.stringify(definitions)}.forEach(function(d){try{c.registerProperty(d)}catch(e){}})}()`;
