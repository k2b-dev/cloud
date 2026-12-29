import { type FakeApp, file, folder, shown } from "./choose-files.browser-fixture";

/** An application that offers everything the contract knows. */
export const drive: FakeApp = {
  id: "drive",
  name: "Drive",
  icon: "ti ti-folders",
  offers: ["tree", "recent", "parts"],
  folders: {
    "": [
      folder("mine", "My files", "ti ti-home"),
      folder("stars", "Favourites", "ti ti-star"),
      folder("training", "Training 2027", "ti ti-school"),
      folder("office", "Office", "ti ti-building"),
      folder("photos", "Photos", "ti ti-photo"),
      folder("prices", "Price lists"),
      folder("shop", "Workshop", "ti ti-hammer"),
      folder("fair", "Fair 2027"),
    ],
    shop: [folder("projects", "Projects"), folder("tools", "Tools"), shown("drive", "stock", "Stock list.xlsx", 80, "Workshop")],
    projects: [folder("kitchen", "Kitchen Ahlgren"), folder("stairs", "Stairs Northgate"), folder("library", "Library")],
    kitchen: [
      folder("orders", "Orders"),
      shown("drive", "front", "Front view oak.jpg", 2, "Kitchen Ahlgren"),
      shown("drive", "plan", "Floor plan kitchen.pdf", 20, "Kitchen Ahlgren"),
      shown("drive", "offer", "Offer kitchen Ahlgren final version 3.pdf", 26, "Kitchen Ahlgren"),
      shown("drive", "tour", "Tour of the hall.mp4", 50, "Kitchen Ahlgren", { size: 48_000_000 }),
      shown("drive", "notes", "Notes.txt", 70, "Kitchen Ahlgren"),
    ],
    orders: [],
    tools: [],
    mine: [shown("drive", "portrait", "Portrait.jpg", 300, "My files"), shown("drive", "letter", "Letter.docx", 400, "My files")],
    photos: Array.from({ length: 24 }, (_, index) => shown("drive", `photo-${index}`, `Photo ${index + 1}.jpg`, 100 + index, "Photos")),
    office: [shown("drive", "holidays", "Holidays 2027.xlsx", 90, "Office")],
    stars: [],
    training: [],
    prices: [shown("drive", "fittings", "Fittings 2027.xlsx", 130, "Price lists")],
    fair: [],
  },
  recent: [
    shown("drive", "front", "Front view oak.jpg", 2, "Kitchen Ahlgren"),
    shown("drive", "plan", "Floor plan kitchen.pdf", 20, "Kitchen Ahlgren"),
    shown("drive", "offer", "Offer kitchen Ahlgren final version 3.pdf", 26, "Kitchen Ahlgren"),
    shown("drive", "tour", "Tour of the hall.mp4", 50, "Kitchen Ahlgren", { size: 48_000_000 }),
    shown("drive", "notes", "Notes.txt", 70, "Kitchen Ahlgren"),
    shown("drive", "stock", "Stock list.xlsx", 80, "Workshop"),
    shown("drive", "holidays", "Holidays 2027.xlsx", 90, "Office"),
    ...Array.from({ length: 8 }, (_, index) => shown("drive", `photo-${index}`, `Photo ${index + 1}.jpg`, 100 + index, "Photos")),
  ],
};

/** An application that also understands what the person works on. */
export const letters: FakeApp = {
  id: "letters",
  name: "Letters",
  icon: "ti ti-mailbox",
  offers: ["context", "recent", "parts"],
  folders: {
    "": [folder("box-1", "Mira Summer", "ti ti-user"), folder("box-2", "Workshop desk", "ti ti-hammer")],
    "box-1": [
      shown("letters", "window", "Window niche.jpg", 3, "Petra Ahlgren"),
      shown("letters", "delivery", "Delivery week 1.pdf", 30, "Timber Brandt"),
    ],
    "box-2": [shown("letters", "measure", "Measurements.csv", 60, "Petra Ahlgren")],
  },
  recent: [
    shown("letters", "window", "Window niche.jpg", 3, "Petra Ahlgren"),
    shown("letters", "delivery", "Delivery week 1.pdf", 30, "Timber Brandt"),
    shown("letters", "measure", "Measurements.csv", 60, "Petra Ahlgren"),
  ],
  matching: {
    "customer-1": [
      shown("letters", "window", "Window niche.jpg", 3, "Petra Ahlgren"),
      shown("letters", "measure", "Measurements.csv", 60, "Petra Ahlgren"),
    ],
  },
};

/** An application that offers exactly what the contract requires. */
export const archive: FakeApp = {
  id: "archive",
  name: "Archive",
  icon: "ti ti-archive",
  folders: {
    "": [folder("y26", "2026"), folder("y25", "2025"), file("index", "Index.pdf", { updatedAt: "2026-12-30T08:00:00Z" })],
    y26: [folder("invoices", "Invoices"), file("report", "Annual report.pdf", { updatedAt: "2026-12-20T08:00:00Z" })],
    invoices: [file("invoice", "Invoice 4471.pdf")],
    y25: [],
  },
};

const places = [
  "Assembly",
  "Bookkeeping",
  "Building yard",
  "Contracts",
  "Customers",
  "Delivery",
  "Drawings",
  "Events",
  "Fleet",
  "Forms",
  "Garden",
  "Guidelines",
  "Hardware",
  "Insurance",
  "Kitchen",
  "Laboratory",
  "Leases",
  "Machines",
  "Marketing",
  "Meetings",
  "Offers",
  "Pictures",
  "Planning",
  "Purchasing",
  "Quality",
  "Safety",
  "Samples",
  "Storage",
  "Tenders",
  "Trade fairs",
];
/** Thirty places. */
export const rooms: FakeApp = {
  id: "rooms",
  name: "Rooms",
  icon: "ti ti-door",
  offers: ["tree", "recent", "parts"],
  folders: {
    "": places.map((name, index) => folder(`room-${index}`, name)),
    ...Object.fromEntries(
      places.map((name, index) => [`room-${index}`, [shown("rooms", `file-${index}`, `${name} overview.pdf`, 200 + index, name)]]),
    ),
  },
  recent: [shown("rooms", "file-28", "Tenders overview.pdf", 12, "Tenders")],
};

export const boards: FakeApp = {
  id: "boards",
  name: "Boards",
  icon: "ti ti-layout-board",
  offers: ["tree", "recent", "parts"],
  folders: {
    "": [
      folder("fleet", "Fleet", "ti ti-truck"),
      folder("fair-27", "Fair 2027", "ti ti-building-store"),
      folder("rebuild", "Library rebuild", "ti ti-books"),
    ],
    fleet: [],
    "fair-27": [shown("boards", "stand", "Stand sketch.png", 40, "Fair 2027")],
    rebuild: [
      shown("boards", "corner", "Reading corner draft.jpg", 5, "Library rebuild"),
      shown("boards", "shelf", "Shelf plan library.pdf", 55, "Library rebuild"),
    ],
  },
  recent: [
    shown("boards", "corner", "Reading corner draft.jpg", 5, "Library rebuild"),
    shown("boards", "stand", "Stand sketch.png", 40, "Fair 2027"),
    shown("boards", "shelf", "Shelf plan library.pdf", 55, "Library rebuild"),
  ],
};
