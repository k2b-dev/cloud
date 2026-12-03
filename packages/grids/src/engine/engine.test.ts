import { automationSuite } from "./automation.suite";
import { filesSuite } from "./files.suite";
import { integritySuite } from "./integrity.suite";
import { MemoryHost } from "./memory-store";
import { pageSuite } from "./page.suite";
import { propertySuite } from "./property.suite";
import { recipeSuite } from "./recipe.suite";
import { rulesSuite } from "./rules.suite";
import { schemaChangeSuite } from "./schema-change.suite";
import { sumsSuite } from "./sums.suite";
import { tableLifetimesSuite } from "./table-lifetimes.suite";
import { trashSuite } from "./trash.suite";
import { writePathsSuite } from "./write-paths.suite";

// The engine against SQLite in process; engine.integration.test.ts runs the same suites against rsql.
const host = new MemoryHost();
rulesSuite(host);
sumsSuite(host);
tableLifetimesSuite(host);
propertySuite(host);
recipeSuite(host);
automationSuite(host);
integritySuite(host);
filesSuite(host);
trashSuite(host);
schemaChangeSuite(host);
pageSuite(host);
writePathsSuite(host);
