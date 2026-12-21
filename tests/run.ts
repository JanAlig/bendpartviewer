// Smoke and geometry tests for the core (run: npm test).
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { parseBendpart } from "../src/core/model.ts";
import { buildFoldModel, bounds3 } from "../src/core/fold.ts";
import { flatOutline } from "../src/core/geom.ts";
import { autoDimension } from "../src/core/autodim.ts";

const dir = join(import.meta.dirname, "..", "samples");
let failures = 0;
const check = (ok: boolean, msg: string) => {
  if (!ok) {
    failures++;
    console.log("  FAIL", msg);
  }
};

for (const file of readdirSync(dir).filter((f) => f.endsWith(".bendpart")).sort()) {
  const raw = readFileSync(join(dir, file));
  const xml = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString("utf8");
  const t0 = performance.now();
  const part = parseBendpart(xml, file);
  const outline = flatOutline(part.surfaces);
  const model = buildFoldModel(part);
  const t1 = performance.now();
  const pos = model.positionsAt(1);
  const t2 = performance.now();
  const flat = bounds3(model.positionsAt(0));
  const b = bounds3(pos);
  const dims = b.max.map((v, i) => (v - b.min[i]).toFixed(2)).join(" x ");
  const fdims = flat.max.map((v, i) => (v - flat.min[i]).toFixed(2)).join(" x ");
  const tris = model.groups.reduce((n, g) => n + g.index.length / 3, 0);
  console.log(
    `${file}: t=${part.thickness} surfaces=${part.surfaces.length} bends=${part.bends.length} links=${model.links.length} ` +
      `outline=${outline.length} tris=${tris} build=${(t1 - t0).toFixed(0)}ms map=${(t2 - t1).toFixed(0)}ms`,
  );
  console.log(`   flat ${fdims}   folded ${dims}`);
  check(pos.every((a) => a.every(Number.isFinite)), "finite positions");
  check(Math.abs(flat.max[2] - flat.min[2] - part.thickness) < 1e-6, "flat state has sheet thickness");
  for (const l of model.links) {
    const k = l.neutral / part.thickness;
    if (!l.bend.hemming && l.theta > 0) check(k > 0.05 && k < 0.7, `bend ${l.bend.id} neutral k=${k.toFixed(3)}`);
  }
  // Auto dimensioning: every bend gets a stop or end coordinates, nothing duplicated.
  const auto = autoDimension(outline, part.bends)!;
  check(!!auto, "auto dimensioning");
  const covered = new Set([...auto.gauges, ...auto.ends].flatMap((g) => g.bendIds));
  check(auto.unresolved.length === 0 && part.bends.every((bd) => covered.has(bd.id)), "every bend dimensioned");
  for (const g of auto.gauges) check(g.stop.distance > 0 && g.stop.length >= 5, `stop for ${g.bendIds} usable`);
  const count = auto.gauges.length + auto.ends.length + auto.overall.length;
  check(count <= 2 * part.bends.length + 2, `not too many dimensions (${count})`);
  console.log(`   auto: ${auto.gauges.length} stop + ${auto.ends.length} end + ${auto.overall.length} overall dims`);
  if (file === "test_5050x5.bendpart") {
    check(Math.abs(auto.gauges[0].stop.distance - 45.15) < 0.01, "5050: bend 45.15 from the stop");
  }
  if (file === "test_5050x5.bendpart") {
    const d = b.max.map((v, i) => v - b.min[i]).sort((x, y) => x - y);
    check(Math.abs(d[1] - 50) < 0.05 && Math.abs(d[2] - 50) < 0.05, `outer 50x50 expected, got ${dims}`);
  }
}
console.log(failures ? `\n${failures} failure(s)` : "\nall checks passed");
process.exit(failures ? 1 : 0);
