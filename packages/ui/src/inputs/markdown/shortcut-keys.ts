const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

/**
 * The key of a formatting shortcut of the Markdown editor, or nothing. Letters go by `event.key`; with Shift, digits
 * go by `event.code`, the physical key, so Shift+1 is heading 1 on QWERTY, AZERTY and German layouts alike. The keys
 * stand apart from what they do, so a field whose editor still loads knows them too and keeps the browser from using
 * them, such as Ctrl+K for its address bar.
 */
export const editorShortcut = (event: KeyboardEvent): string | undefined => {
  if (event.isComposing || event.altKey || !(isMac() ? event.metaKey : event.ctrlKey)) return undefined;
  const key = event.shiftKey ? event.code : event.key.toLowerCase();
  return (event.shiftKey ? /^Digit[12378]$/ : /^[biek]$/).test(key) ? key : undefined;
};
