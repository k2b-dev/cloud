import { spyOn } from "bun:test";
import * as cloud from "@k2b/cloud/ssr";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import * as bases from "../../../v2/bases";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import { v2Paths } from "../paths";
import { basePage } from "./page";

/** Only the two services are fixtures. The base page, its selection and the Core host use their real routes. */
export function deliveryBase() {
  const page = {
    title: "Lieferung erfassen",
    href: "/code/c_kultur/lieferung",
    path: "/lieferung",
    isRoot: false,
    entrypoint: "route:GET:/lieferung",
  };
  const id = WERKSTATT_BASE.id;
  const spies = [
    spyOn(bases, "getBase").mockImplementation(async (key) => (key === id ? ok(WERKSTATT_BASE) : fail(err.forbidden("Base")))),
    spyOn(bases, "listBases").mockResolvedValue(ok([WERKSTATT_BASE])),
    spyOn(cloud, "loadCodeAttention").mockResolvedValue(null),
    spyOn(cloud, "loadCodeOwnerPages").mockImplementation(async (_, owner) => ({
      pages: owner.type === "grids.base" && owner.id === id ? [page] : [],
      hasMore: false,
    })),
  ];
  return {
    table: v2Paths.table(id, "auftraege"),
    address: v2Paths.codePage(id, page.href),
    denied: v2Paths.codePage("other", page.href),
    missing: v2Paths.codePage(id, "/code/c_kultur/unpublished"),
    routes: new Hono().get("/app/grids/:baseId/-/seiten", ...basePage),
    mockRestore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
