// Model-checks every formal/*.tla for its invariants. That the code follows each model is test/model-*.test.ts.
import { readdirSync } from "node:fs";
import { explore } from "./trace.ts";

for (const file of readdirSync(import.meta.dirname).filter((f) => f.endsWith(".tla")).sort()) {
  const model = await explore(file.slice(0, -".tla".length));
  console.log(`PASS ${model.name}: ${model.states} states, ${model.invariants.join(" ")}`);
}
