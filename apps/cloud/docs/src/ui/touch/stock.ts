const stock = [
  ["vase", "Stoneware vase", "Shelf A2", "Lina Vogt"],
  ["lamp", "Brass lamp", "Shelf A2", "Lina Vogt"],
  ["chair", "Upholstered chair, terracotta", "Hall 1", "Lea Jordan"],
  ["picture", "Framed landscape", "Wall 3", "Lina Vogt"],
  ["teapot", "Porcelain teapot", "Shelf B4", "Tom Brandt"],
  ["clock", "Small mantel clock", "Shelf B4", "Lea Jordan"],
  ["chair", "Wooden-back chair", "Hall 1", "Tom Brandt"],
  ["vase", "Floor vase, green glaze", "Hall 2", "Jona May"],
  ["lamp", "Table lamp with fabric shade", "Shelf C2", "Tom Brandt"],
  ["picture", "Print on handmade paper", "Wall 3", "Lea Jordan"],
  ["teapot", "Blue handled jug", "Shelf B4", "Lina Vogt"],
  ["clock", "Walnut table clock", "Shelf A2", "Jona May"],
].map(([kind, name, place, owner], i) => ({
  id: i,
  code: "R " + (4382 - i),
  kind,
  name,
  place,
  owner,
  hold: i === 3 || i === 7,
  done: false,
}));
const series = (name: string, n: number) => Array.from({ length: n }, (_, i) => name + (i + 1));
export const storage = ["A", "B", "C", "D", "E", "F"]
  .flatMap((letter) => series("Shelf " + letter, 6))
  .concat(series("Hall ", 4), series("Cabinet ", 4), series("Wall ", 6));

const samples = [
  [
    "vase",
    "Handled vase",
    "Amphora",
    "Floor vase",
    "Lidded vase",
    "Flower vase",
    "Ceramic vase",
    "Small vase",
    "Globe vase",
    "Studio vase",
  ],
  [
    "clock",
    "Travel clock",
    "Mantel clock",
    "Table clock",
    "Small pendulum clock",
    "Wood-case clock",
    "Standing clock",
    "Alarm clock",
    "Sideboard clock",
    "Frame clock",
  ],
  [
    "picture",
    "Etching",
    "Woodcut print",
    "Small landscape",
    "Sketch",
    "Town view",
    "Lithograph",
    "Copper engraving",
    "Still life",
    "Pastel drawing",
  ],
  ["teapot", "Teapot", "Coffee pot", "Creamer", "Porcelain jug", "Milk jug", "Small jug", "Mocha pot", "Lidded jug", "Jug"],
  [
    "chair",
    "Armchair",
    "Upholstered chair",
    "Dining chair",
    "Slat-back chair",
    "Lounge chair",
    "Kitchen chair",
    "Salon chair",
    "Padded chair",
    "Biedermeier chair",
  ],
  [
    "lamp",
    "Table lamp",
    "Reading lamp",
    "Small light",
    "Desk lamp",
    "Floor lamp",
    "Brass light",
    "Bedside lamp",
    "Shade lamp",
    "Side table lamp",
  ],
];
const extraOwners = ["Hanna Sommer", "Juri Bach", "Toni Gruen", "Ada Kern", "Nora Pfeil", "Karl Bauer", "Mara Bern"];
const extras = storage.filter((place) => !stock.some((r) => r.place === place) && !["Cabinet 4", "Wall 5", "Hall 4"].includes(place));
for (const [i, place] of [...extras, ...extras.slice(0, 13)].entries()) {
  const id = stock.length,
    [kind, ...names] = samples[i % 6];
  stock.push({
    id,
    kind,
    name: names[Math.floor(i / 6)],
    place,
    code: "R " + (4382 - id),
    owner: extraOwners[i % extraOwners.length],
    hold: i % 11 === 5,
    done: false,
  });
}
export const placeWord = (value: string) =>
  value
    .toLocaleLowerCase("en")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]/g, "")
    .replace(/0+([1-9])/g, "$1");

export type Item = (typeof stock)[number];
export const inventory = () => stock.map((item) => ({ ...item }));
