/** Both saved article links and standalone previews used these scene names before the English edition. */
const shared = new Map([
  ["retouren", "returns"],
  ["empfang", "reception"],
  ["einlass", "admission"],
  ["rundgang", "inspection"],
  ["bon", "order"],
  ["bauplan", "implementation"],
]);

export const sceneName = (name: string) => shared.get(name) ?? name;
