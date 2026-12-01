// Measures the site's own engine against the Negs helper: every stock, rendered from the same
// original as the grain-free references (render-examples.py --no-grain --out examples-cache/reference),
// scored in CIEDE2000 per pixel. Writes local/engine/parity.json for the Live view.
// Run: vp run build-engine && vp run engine-parity
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FilmEngine } from "../src/live-engine.ts";

const REFERENCE = "examples-cache/reference";
const DECODED = "examples-cache/reference-ppm";
const WASM = "local/engine/film_engine.wasm";
const SPECTRA = "local/engine/hanatos2025.f16";
// Glare on by default (the references have the helper's viewing glare); PARITY_GLARE=0 turns it off.
const GLARE = process.env.PARITY_GLARE !== "0";
// The originals are the helper's previews: Rec. 2020 primaries with the sRGB curve (the helper reports
// "Rec. 2020 (sRGB transfer)"). PARITY_INPUT=srgb reads them as sRGB instead.
const INPUT_SPACE = process.env.PARITY_INPUT ?? "rec2020";
const OUT = "local/engine/parity.json";

/** Node has no JPEG decoder: Pillow turns the references into binary PPM once. */
function decodeReferences() {
  if (existsSync(DECODED)) return;
  execFileSync(
    "uv",
    [
      "run",
      "--no-project",
      "--with",
      "pillow",
      "python",
      "-I",
      "-c",
      "import sys,pathlib;from PIL import Image\n" +
        "src,dst=map(pathlib.Path,sys.argv[1:])\n" +
        "for f in src.glob('*/*.jpg'):\n" +
        " o=dst/f.parent.name/(f.stem+'.ppm');o.parent.mkdir(parents=True,exist_ok=True);Image.open(f).convert('RGB').save(o)",
      REFERENCE,
      DECODED,
    ],
    { stdio: "inherit" },
  );
}

/** @returns {{ width: number, height: number, rgba: Uint8Array }} */
function readPpm(path) {
  const bytes = readFileSync(path);
  const header = bytes
    .subarray(0, 64)
    .toString("latin1")
    .match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  if (!header) throw new Error(`${path} is not a binary PPM`);
  const [width, height] = [Number(header[1]), Number(header[2])];
  const rgb = bytes.subarray(header[0].length);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

/** sRGB bytes to CIELAB (D65 white). */
function lab(r, g, b) {
  const linear = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const x = (0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047;
  const y = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  const z = (0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t) / 116 + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** CIEDE2000 (Sharma, Wu and Dalal 2005). */
function deltaE2000([l1, a1, b1], [l2, a2, b2]) {
  const rad = Math.PI / 180;
  const c1 = Math.hypot(a1, b1);
  const c2 = Math.hypot(a2, b2);
  const cMean7 = ((c1 + c2) / 2) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cMean7 / (cMean7 + 25 ** 7)));
  const [ap1, ap2] = [(1 + g) * a1, (1 + g) * a2];
  const [cp1, cp2] = [Math.hypot(ap1, b1), Math.hypot(ap2, b2)];
  const hue = (b, a) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360);
  const [hp1, hp2] = [hue(b1, ap1), hue(b2, ap2)];
  const dL = l2 - l1;
  const dC = cp2 - cp1;
  let dh = 0;
  if (cp1 * cp2 !== 0)
    dh =
      Math.abs(hp2 - hp1) <= 180 ? hp2 - hp1 : hp2 - hp1 > 180 ? hp2 - hp1 - 360 : hp2 - hp1 + 360;
  const dH = 2 * Math.sqrt(cp1 * cp2) * Math.sin((dh / 2) * rad);
  const lMean = (l1 + l2) / 2;
  const cpMean = (cp1 + cp2) / 2;
  let hMean = hp1 + hp2;
  if (cp1 * cp2 !== 0)
    hMean =
      Math.abs(hp1 - hp2) <= 180 ? hMean / 2 : hMean < 360 ? (hMean + 360) / 2 : (hMean - 360) / 2;
  const t =
    1 -
    0.17 * Math.cos((hMean - 30) * rad) +
    0.24 * Math.cos(2 * hMean * rad) +
    0.32 * Math.cos((3 * hMean + 6) * rad) -
    0.2 * Math.cos((4 * hMean - 63) * rad);
  const sl = 1 + (0.015 * (lMean - 50) ** 2) / Math.sqrt(20 + (lMean - 50) ** 2);
  const sc = 1 + 0.045 * cpMean;
  const sh = 1 + 0.015 * cpMean * t;
  const cpMean7 = cpMean ** 7;
  const rt =
    -2 *
    Math.sqrt(cpMean7 / (cpMean7 + 25 ** 7)) *
    Math.sin(60 * Math.exp(-(((hMean - 275) / 25) ** 2)) * rad);
  return Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rt * (dC / sc) * (dH / sh));
}

// Sharma, Wu and Dalal's first test pair: ΔE00 = 2.0425.
const check = deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485]);
if (Math.abs(check - 2.0425) > 1e-4) throw new Error(`CIEDE2000 self-check failed: ${check}`);

function scores(a, b) {
  const out = [];
  for (let i = 0; i < a.length; i += 4 * 7) {
    // ponytail: every 7th pixel; ~120k samples per photo is plenty for a mean and a 95th percentile.
    out.push(deltaE2000(lab(a[i], a[i + 1], a[i + 2]), lab(b[i], b[i + 1], b[i + 2])));
  }
  return out;
}

const summary = (values) => {
  const sorted = [...values].sort((x, y) => x - y);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return {
    mean: Number(mean.toFixed(2)),
    p95: Number(sorted[Math.floor(sorted.length * 0.95)].toFixed(2)),
  };
};

decodeReferences();
const engine = await FilmEngine.load(readFileSync(WASM), readFileSync(SPECTRA));
const pairs = JSON.parse(readFileSync(join(REFERENCE, "pairs.json"), "utf8"));
const photos = JSON.parse(readFileSync(join(REFERENCE, "index.json"), "utf8"));
const stockJson = (id) => JSON.parse(readFileSync(`local/data/stocks/${id}.json`, "utf8"));
const originals = Object.fromEntries(
  photos.map((p) => [p.id, readPpm(join(DECODED, p.id, "original.ppm"))]),
);

const results = {};
let buildMs = 0;
let exposureMs = 0;
for (const [id, { film, paper }] of Object.entries(pairs).sort(([a], [b]) => a.localeCompare(b))) {
  const [filmStock, paperStock] = [stockJson(film), paper ? stockJson(paper) : null];
  const started = performance.now();
  engine.prepare(filmStock, paperStock, 0.5, { glare: GLARE, inputSpace: INPUT_SPACE });
  const built = performance.now();
  // A new exposure on the same stocks, as the Live view's slider does.
  engine.prepare(filmStock, paperStock, 0, { glare: GLARE, inputSpace: INPUT_SPACE });
  buildMs += built - started;
  exposureMs += performance.now() - built;
  let engineScores = [];
  let originalScores = [];
  for (const photo of photos) {
    const reference = readPpm(join(DECODED, photo.id, `${id}.ppm`));
    const rendered = originals[photo.id].rgba.slice();
    engine.render(rendered);
    engineScores = engineScores.concat(scores(rendered, reference.rgba));
    originalScores = originalScores.concat(scores(originals[photo.id].rgba, reference.rgba));
  }
  results[id] = { ...summary(engineScores), originalMean: summary(originalScores).mean };
}

const means = Object.values(results)
  .map((r) => r.mean)
  .sort((a, b) => a - b);
writeFileSync(
  OUT,
  JSON.stringify({
    date: new Date().toISOString().slice(0, 10),
    method:
      "CIEDE2000 between this engine and grain-free Negs helper renders of the same four photos at the same exposure, every 7th pixel",
    input: INPUT_SPACE,
    glare: GLARE,
    stocks: results,
  }),
);
// Generated, but checked like the rest of the repo: leave it formatted.
execFileSync("vp", ["fmt", OUT], { stdio: "ignore" });
console.log(
  `median mean ΔE00 ${means[means.length >> 1]}, best ${means[0]}, worst ${means.at(-1)}`,
);
const stockCount = Object.keys(pairs).length;
console.log(
  `table build ${(buildMs / stockCount).toFixed(0)} ms per new film and paper, ` +
    `${(exposureMs / stockCount).toFixed(0)} ms per new exposure (Node); ` +
    `glare ${GLARE ? "on" : "off"}, input ${INPUT_SPACE}`,
);
for (const id of [
  "kodak_portra_400",
  "kodak_ektar_100",
  "fujifilm_provia_100f",
  "kodak_tmax_100",
  "kodak_vision3_500t",
  "kodak_2383",
  "kodak_portra_endura",
])
  console.log(id, results[id]);
