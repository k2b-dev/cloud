import { expect, test } from "bun:test";
import { chooseSort, type Place, placeHref, readPlace } from "./place";

const home = "0195a6c0-0000-7000-8000-000000000001";
const id = "0195a6c0-0000-7000-8000-000000000002";
const read = (address: string, own: string | null = home) => readPlace(new URL(address, "https://cloud.example.test"), own);
const usual: Omit<Place, "id"> = { sort: "name", direction: "asc", tiles: false };

test("an address and its place lead to each other", () => {
  for (const place of [
    { id: home, ...usual },
    { id, ...usual },
    { id, sort: "size", direction: "desc", tiles: true },
  ] satisfies Place[])
    expect(read(placeHref(place, home))).toEqual(place);
  expect(placeHref({ id: home, ...usual }, home)).toBe("/app/files");
  expect(read(`/app/files/${id.toUpperCase()}`)?.id).toBe(id);
});

test("My files leads nowhere for an account without one, and other pages are no place", () => {
  expect(read("/app/files", null)).toBeNull();
  expect(read("/app/filesv2")).toBeNull();
  expect(read(`/app/files/${id}/more`)).toBeNull();
});

test("a value nobody knows shows the folder in the usual way", () => {
  expect(read("/app/files?sort=colour&direction=up&view=map")).toEqual({ id: home, ...usual });
});

test("choosing the same order again turns it around", () => {
  const place = { id, ...usual };
  expect(chooseSort(place, "name").direction).toBe("desc");
  expect(chooseSort(chooseSort(place, "name"), "name").direction).toBe("asc");
  expect(chooseSort({ ...place, direction: "desc" }, "size")).toEqual({ ...place, sort: "size", direction: "asc" });
});
