// Independent checks of the 3D fold calculation (run: npm run verify).
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { parseBendpart } from "../src/core/model.ts";
import { buildFoldModel } from "../src/core/fold.ts";
import { apply } from "../src/core/geom.ts";

const dir = join(import.meta.dirname, "..", "samples");
const only = process.argv[2];
let worst = { angle: 0, seam: 0, flat: 0, flange: 0 };
let flangeChecks = 0;
let flangeMatches = 0;

for (const file of readdirSync(dir).filter((f) => f.endsWith(".bendpart") && (!only || f.includes(only))).sort()) {
  const raw = readFileSync(join(dir, file));
  const xml = (raw[0] === 0x1f ? gunzipSync(raw) : raw).toString("utf8");
  const part = parseBendpart(xml, file);
  const model = buildFoldModel(part);
  const t = part.thickness;
  const tr = model.transformsAt(1);
  console.log(`\n== ${file} (t=${t})`);

  // 0 % fold must reproduce the flat pattern exactly.
  const flatPos = model.positionsAt(0);
  let flatErr = 0;
  model.groups.forEach((g, gi) => {
    for (let i = 0; i < g.flat.length; i++) flatErr = Math.max(flatErr, Math.abs(g.flat[i] - flatPos[gi][i]));
  });
  worst.flat = Math.max(worst.flat, flatErr);

  // Ams flange lengths per bend (outer dimensions written by Bysoft).
  const ams = new Map<string, number[]>();
  for (const m of xml.matchAll(/<BendProcess [^>]*BendId="(\d+)"[^>]*AmsBackFlangeLength="([\d.]+)" AmsFrontFlangeLength="([\d.]+)"/g)) {
    ams.set(m[1], [Number(m[2]), Number(m[3])]);
  }

  for (const l of model.links) {
    if (!l.inTree) continue;
    const P = tr[l.parent];
    const C = tr[l.child];
    // 1) angle between plate normals
    const np = [P.r[2], P.r[5], P.r[8]];
    const nc = [C.r[2], C.r[5], C.r[8]];
    const dot = Math.max(-1, Math.min(1, np[0] * nc[0] + np[1] * nc[1] + np[2] * nc[2]));
    const ang = (Math.acos(dot) * 180) / Math.PI;
    const angErr = Math.abs(ang - (l.theta * 180) / Math.PI);
    worst.angle = Math.max(worst.angle, angErr);

    // 2) seam: every bend-zone vertex on a tangent line must coincide with the plate there.
    let seam = 0;
    const pos1 = model.positionsAt(1);
    model.groups.forEach((g, gi) => {
      if (g.kind !== "bend") return;
      for (let v = 0; v < g.map.length; v++) {
        const m = model.mappings[g.map[v]];
        if (m.type !== "bend" || model.links[m.seg] !== l) continue;
        const x = g.flat[v * 3], y = g.flat[v * 3 + 1], z = g.flat[v * 3 + 2];
        const w = (x - l.start[0]) * l.n[0] + (y - l.start[1]) * l.n[1];
        let ref: number[] | null = null;
        if (Math.abs(w - l.h) < 1e-6) ref = apply(C, x, y, z);
        else if (Math.abs(w + l.h) < 1e-6) ref = apply(P, x, y, z);
        if (!ref) continue;
        seam = Math.max(seam, Math.hypot(pos1[gi][v * 3] - ref[0], pos1[gi][v * 3 + 1] - ref[1], pos1[gi][v * 3 + 2] - ref[2]));
      }
    });
    worst.seam = Math.max(worst.seam, seam);

    // 3) outer flange lengths for ~90° bends: farthest plate point from the other plate's outer face.
    let flangeTxt = "";
    const a = ams.get(l.bend.id);
    if (a && Math.abs(l.theta - Math.PI / 2) < 1e-3 && !l.bend.hemming) {
      const outerSide = -l.sigma; // the convex (outer) face is opposite to the fold direction
      const reach = (plateIdx: number, M: typeof P, refM: typeof P) => {
        const n = [refM.r[2], refM.r[5], refM.r[8]];
        const o = apply(refM, l.start[0], l.start[1], (outerSide * t) / 2);
        let best = 0;
        for (const [x, y] of model.part.surfaces[plateIdx].outer) {
          const q = apply(M, x, y, 0);
          best = Math.max(best, Math.abs((q[0] - o[0]) * n[0] + (q[1] - o[1]) * n[1] + (q[2] - o[2]) * n[2]) );
        }
        return best;
      };
      const childLen = reach(l.child, C, P);
      const parentLen = reach(l.parent, P, C);
      const mine = [parentLen, childLen].sort((x, y) => x - y);
      const theirs = [...a].sort((x, y) => x - y);
      const err = Math.abs(mine[0] - theirs[0]); // long flanges are measured locally by Bysoft
      flangeChecks++;
      if (err < 0.01) flangeMatches++;
      worst.flange = Math.max(worst.flange, err);
      flangeTxt = `  flanges ${mine.map((v) => v.toFixed(2)).join("/")} vs Bysoft ${theirs.join("/")}  Δ=${err.toFixed(3)}`;
    }
    console.log(
      `  bend ${l.bend.id.padStart(2)} ${String(l.bend.angle).slice(0, 7).padStart(7)}° R${l.radius.toFixed(2)} k=${(l.neutral / t).toFixed(3)} angleΔ=${angErr.toExponential(1)} seam=${seam.toExponential(1)}${flangeTxt}`,
    );
  }
}
console.log(
  `\nangle error max ${worst.angle.toExponential(1)}°, seam gap max ${worst.seam.toExponential(1)} mm, ` +
    `flat error max ${worst.flat.toExponential(1)} mm, short flanges = Bysoft (±0.01 mm): ${flangeMatches}/${flangeChecks}`,
);
const ok = worst.angle < 1e-6 && worst.seam < 1e-3 && worst.flat < 1e-3 && flangeMatches >= Math.ceil(flangeChecks * 0.75);
console.log(ok ? "verification passed" : "VERIFICATION FAILED");
process.exit(ok ? 0 : 1);
