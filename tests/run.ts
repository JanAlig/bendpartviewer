// Smoke and geometry tests for the core (run: npm test).
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { parseBendpart } from "../src/core/model.ts";
import { buildFoldModel, bounds3 } from "../src/core/fold.ts";
import { flatOutline } from "../src/core/geom.ts";
import { autoDimension } from "../src/core/autodim.ts";
import { buildProgram } from "../src/core/program.ts";
import { parseToolBox } from "../src/core/tools.ts";
import { parseMachineBox } from "../src/core/machinelib.ts";
import { existsSync } from "node:fs";
import { apply, compose } from "../src/core/geom.ts";

const distSeg = (p: number[], a: number[], b: number[]) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const k = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy);
};
// Files whose finger Z values fit their contact points (the others carry
// stop data from an older geometry or fingers on different edges).
const LATERAL_EXACT = new Set(["Ash Pan.bendpart", "Designer_02.bendpart", "B04264pa.bendpart", "Designer_04.bendpart", "test2tools.bendpart", "test_5050x5.bendpart", "testll.bendpart"]);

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
  // Bend program: the computed pose puts the stop edge where the file's
  // back gauge is (X depth, Z along the bed) and the bend on its station.
  const prog = buildProgram(model);
  check(!!prog && prog.steps.length === part.steps.length, "program has every process step");
  let gauged = 0;
  let offContacts = 0;
  for (const st of prog?.steps ?? []) {
    const tr = model.transformsAt(st.progressAt(0));
    const pose = st.poseAt(0);
    for (const f of st.fingers) {
      if (!f.valid || f.x === null) continue;
      let best = -1;
      let bd = Infinity;
      part.surfaces.forEach((sf, i) => {
        for (let k = 0; k < sf.outer.length; k++) {
          const d = distSeg(f.flat, sf.outer[k], sf.outer[(k + 1) % sf.outer.length]);
          if (d < bd) [bd, best] = [d, i];
        }
      });
      if (best < 0 || bd > 0.5) continue;
      const p = apply(compose(pose, tr[best]), f.flat[0], f.flat[1], 0);
      // Strict for stop edges on the flat sheet lying on the die (the gauge
      // contact on an already bent flange depends on Bysoft's edge model).
      const flatContact = Math.abs(p[1] - part.thickness / 2) < 0.05;
      if (!LATERAL_EXACT.has(file) || !flatContact) {
        if (Math.abs(-p[2] - f.x) > 0.1) offContacts++;
        continue;
      }
      // The operator gets X from the file; the 3D pose may differ slightly
      // where Bysoft places the bend zone differently over the die.
      check(Math.abs(-p[2] - f.x) < 3, `step ${st.index + 1}: stop depth ${(-p[2]).toFixed(2)} = X ${f.x}`);
      if (f.z !== null) check(Math.abs(p[0] - f.z) < 0.5, `step ${st.index + 1}: finger at Z ${f.z} (got ${p[0].toFixed(1)})`);
      gauged++;
    }
    if (st.station && LATERAL_EXACT.has(file)) {
      const s0 = st.station.left - 1;
      const s1 = st.station.left + st.station.length + 1;
      check(st.span[1] > s0 && st.span[0] < s1, `step ${st.index + 1}: bend on its station`);
    }
  }
  console.log(`   program: ${prog?.steps.length ?? 0} steps, ${gauged} gauge contacts checked${offContacts ? `, ${offContacts} on bent flanges / other edges not exact` : ""}`);
  if (file === "test_5050x5.bendpart") {
    const d = b.max.map((v, i) => v - b.min[i]).sort((x, y) => x - y);
    check(Math.abs(d[1] - 50) < 0.05 && Math.abs(d[2] - 50) < 0.05, `outer 50x50 expected, got ${dims}`);
  }
}
// BySoft tool library samples: contour, opening, zero at tip / die top.
const toolDir = join(dir, "bysoft");
for (const kind of ["UpperTools", "LowerTools"]) {
  for (const f of readdirSync(join(toolDir, kind)).filter((x) => x.endsWith(".box"))) {
    const tool = parseToolBox(gunzipSync(readFileSync(join(toolDir, kind, f))).toString("utf8"));
    check(!!tool && tool.profile.length > 10, `${f}: contour`);
    if (!tool) continue;
    const ys = tool.profile.map((p) => p[1]);
    if (tool.kind === "upper") check(Math.abs(Math.min(...ys)) < 1e-9 && Math.abs(Math.max(...ys) - tool.height) < 1, `${f}: tip at 0, height ${tool.height}`);
    else check(Math.abs(Math.max(...ys)) < 1e-9 && tool.opening === Number(/^V(\d+)/.exec(f)![1]), `${f}: die top at 0, V ${tool.opening}`);
    check(tool.segments.length > 5, `${f}: segments`);
  }
}
console.log("tools: bysoft samples parsed");

// BySoft machine models (local only, not in the repository).
const machineDir = join(toolDir, "BendingMachines");
if (existsSync(machineDir)) {
  for (const f of readdirSync(machineDir).filter((x) => x.endsWith(".box"))) {
    const m = parseMachineBox(gunzipSync(readFileSync(join(machineDir, f))).toString("utf8"));
    const shaped = (p: { meshes: unknown[]; contour: unknown[] } | null) => !!p && (p.meshes.length > 0 || p.contour.length > 2);
    check(!!m && shaped(m.beam) && shaped(m.left) && shaped(m.right) && shaped(m.lower), `${f}: machine parts`);
    // Inline fingers or links to BackStopModels/ (read from the library separately).
    check(!!m && m.backStops.length >= 1 && m.backStops.every((b, i) => b.refs.length > 0 || m.external.some((e) => e.path.startsWith("BackStopModels/")) || i < 0), `${f}: back stops`);
  }
  console.log("machines: bysoft samples parsed");
}

console.log(failures ? `\n${failures} failure(s)` : "\nall checks passed");
process.exit(failures ? 1 : 0);
