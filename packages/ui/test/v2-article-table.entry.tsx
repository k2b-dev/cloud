import ArticleTable, { states } from "../skills/k2b-ui/recipes/article-table";
import { mount } from "./v2-behavior/mount";

const scene = new URLSearchParams(location.search).get("state");
const view = Object.entries(states).find(([key]) => key === scene)?.[1];
mount(view ?? ArticleTable);
