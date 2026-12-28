/** Compile-time contract: a Select that searches says what it searches, and its value follows `multiple`. */
import { Select } from "./index";

const options = [{ value: "ada", label: "Ada" }];
const load = async () => ({ items: options });

// A closed list needs no words; a search does.
Select({ options });
Select({ search: true, options, placeholder: "Search people" });
Select({ load, placeholder: "Search people" });

// @ts-expect-error A search over options says what is searched.
Select({ search: true, options });

// @ts-expect-error A search that loads says what is searched.
Select({ load });

// @ts-expect-error A search has options or a loader, never both.
Select({ search: true, options, load, placeholder: "Search people" });

// One value is a string, several are a list, and the callback gets the same.
Select({ load, placeholder: "Search people", value: "ada", onChange: (value: string) => value });
Select({ load, placeholder: "Search people", multiple: true, value: ["ada"], onChange: (values: string[]) => values });

Select({ load, placeholder: "Search people", multiple: true, oneLine: true, openOnFocus: true, value: ["ada"] });

// @ts-expect-error One value stands in one line anyway.
Select({ load, placeholder: "Search people", oneLine: true });

// @ts-expect-error Several values are a list.
Select({ load, placeholder: "Search people", multiple: true, value: "ada" });

// @ts-expect-error Names the page knows belong to a search that loads.
Select({ search: true, options, placeholder: "Search people", known: options });
