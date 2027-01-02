// Collects the designer cars in cars/*.json into lib/designer-cars.json, which the garage reads.
// Runs before every dev server and build, so a new file in cars/ shows up without a code change.
// Only the looks are kept: every car drives the same, so lap times stay fair.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const folder = join(root, "cars");
const HEX = /^#[0-9a-f]{6}$/i;

const cars = [];
for (const file of readdirSync(folder).filter((f) => f.endsWith(".json")).sort()) {
  const id = file.slice(0, -".json".length);
  try {
    // Some files were written with a byte order mark, which JSON.parse refuses.
    const car = JSON.parse(readFileSync(join(folder, file), "utf8").replace(/^\uFEFF/, ""));
    const name = typeof car.name === "string" ? car.name.trim().slice(0, 40) : "";
    if (!name) throw new Error("no name");
    if (!HEX.test(car.bodyColour)) throw new Error(`bodyColour ${JSON.stringify(car.bodyColour)} is not #rrggbb`);
    if (!HEX.test(car.accentColour)) throw new Error(`accentColour ${JSON.stringify(car.accentColour)} is not #rrggbb`);
    cars.push({
      id: `designer-${id}`,
      name,
      color: car.bodyColour.toLowerCase(),
      accent: car.accentColour.toLowerCase(),
      backstory: typeof car.backstory === "string" ? car.backstory.trim().slice(0, 300) : "",
    });
  } catch (error) {
    // One bad file shouldn't stop the game from building: leave it out and say why.
    console.warn(`collect-cars: skipped cars/${file}: ${error.message}`);
  }
}

writeFileSync(join(root, "lib", "designer-cars.json"), JSON.stringify(cars, null, 2) + "\n");
console.log(`collect-cars: ${cars.length} designer cars`);
