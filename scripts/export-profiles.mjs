// Exports film profiles (spektrafilm format) for the site.
// Usage: vp run export-data, or vp node scripts/export-profiles.mjs [DATA_DIR]
// DATA_DIR holds profiles/*.json and the licence texts; default: the Negs data folder pinned in the plugin repo.
// The profiles are CC BY-SA 4.0: every exported stock keeps its credit, licence text and a note of our changes,
// and CHANGELOG.txt ships next to the licences, as spektrafilm's licence asks.
//
// Two trees:
// - public/data: the published catalogue. No datasheet readings and no engine data.
// - local/data (gitignored, served only by `vp dev`): the same plus what is not cleared for publishing:
//   Grain Bridge's datasheet readings and reports (FSD_PLUGIN_DIR, listed in data/research.json) for the
//   Original and Difference tabs, and an `engine` block per stock for the film engine (engine/SOURCES.md).
//   local/engine gets the hanatos2025 spectral table as raw float16 with its licence note.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const pluginDir = process.env.FSD_PLUGIN_DIR ?? "../spektrafilm-c1-plugin";
const dataDir = process.argv[2] ?? join(pluginDir, "vendor/negs/data");
const PUBLIC_DIR = "public/data";
const LOCAL_DIR = "local/data";
const engineDir = "local/engine";
const SPECTRA = "luts/spectral_upsampling/hanatos2025_irradiance_xy_tc.npy";
const SPECTRA_SHAPE = [192, 192, 81];
const LICENCE_FILES = ["SPEKTRAFILM_LICENSE.txt", "FOTUFILM_LICENSE.txt"];
// What this site changes in the profile data. CC BY-SA 4.0 asks that modifications be indicated.
const CHANGES =
  "Adapted for this site: values rounded to 5 significant digits, restructured into the site's JSON, " +
  "and black-and-white stocks reduced to their default development time.";
const SIGNIFICANT_DIGITS = 5;
// The engine's inputs keep more digits: 5 would move film exposures by up to about 1e-4 in log.
const ENGINE_DIGITS = 8;
// Densitometer responsivities shipped in the Negs data folder (Giorgianni, Madden and Kriss, Digital Color Management).
const DENSITOMETERS = {
  status_M: "profile-sources/kodak-e190/densitometer/status_M",
  status_A: "profile-sources/fujifilm-print/densitometer/status_A",
};

const datasheets = JSON.parse(readFileSync("data/datasheets.json", "utf8"));
const couplerPresets = readCouplerPresets(join(dataDir, "presets/couplers.toml"));
const neutralFilters = JSON.parse(
  readFileSync(join(dataDir, "filters/neutral_print_filters.json"), "utf8"),
);
const research = JSON.parse(readFileSync("data/research.json", "utf8"));

function round(values, digits = SIGNIFICANT_DIGITS) {
  if (Array.isArray(values)) return values.map((value) => round(value, digits));
  return typeof values === "number" ? Number(values.toPrecision(digits)) : values;
}

/** Who prepared the profile, from its own metadata (the same rule the Negs engine uses). */
function sourceOf(metadata) {
  const version = metadata.version ?? "";
  if (version.startsWith("negs")) return "Negs";
  if (version.startsWith("fotufilm")) return "Fotufilm";
  return "spektrafilm";
}

function readResponsivity(folder) {
  return ["r", "g", "b"].map((channel) =>
    readFileSync(join(dataDir, folder, `responsivity_${channel}.csv`), "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(",").map(Number)),
  );
}
const responsivities = Object.fromEntries(
  Object.entries(DENSITOMETERS).map(([name, folder]) => [name, readResponsivity(folder)]),
);

function interpolate(points, x) {
  if (x < points[0][0] || x > points[points.length - 1][0]) return 0;
  const i = points.findIndex(([px]) => px >= x);
  if (i === 0) return points[0][1];
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/**
 * The base's density as the stock's densitometer reads it, per channel: what a datasheet's
 * characteristic curves start from. Derived from the profile's base spectrum, not measured.
 */
function densityMinimum(info, data) {
  const channels = responsivities[info.densitometer];
  if (!channels || !data.base_density || info.channel_model === "bw") return null;
  return channels.map((points) => {
    let weighted = 0;
    let total = 0;
    data.wavelengths.forEach((wavelength, i) => {
      const base = data.base_density[i];
      if (base === null) return;
      const response = interpolate(points, wavelength);
      weighted += response * 10 ** -base;
      total += response;
    });
    return Number((-Math.log10(weighted / total)).toFixed(3));
  });
}

/**
 * B&W profiles store one curve and one base per development time. The default is the time nearest
 * data.default_development_time when set (the first on a tie), else the middle time.
 */
function developmentIndex(data) {
  const times = data.development_time;
  if (!Array.isArray(times)) return null;
  if (times.length === 1) return 0;
  const wanted = data.default_development_time;
  if (typeof wanted !== "number") return Math.floor((times.length - 1) / 2);
  let best = 0;
  times.forEach((time, i) => {
    if (Math.abs(time - wanted) < Math.abs(times[best] - wanted)) best = i;
  });
  return best;
}

/** Keeps only the default development time's column where a table has one per time. */
function atDevelopment(rows, index) {
  if (index === null || !rows) return rows;
  return rows.map((row) => (Array.isArray(row) ? [row[index]] : row));
}

/**
 * The few TOML forms presets/couplers.toml uses: [dotted.table] headers (with trailing comments)
 * and `key = [numbers]` lines.
 */
function readCouplerPresets(path) {
  const tables = {};
  let current = null;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      current = tables[header[1]] ??= {};
      continue;
    }
    const entry = line.match(/^(\w+)\s*=\s*\[([^\]]*)\]$/);
    if (!entry || !current) throw new Error(`couplers.toml: cannot read "${raw}"`);
    current[entry[1]] = entry[2].split(",").map(Number);
  }
  return tables;
}

const COUPLER_KEYS = [
  "gamma_samelayer_rgb",
  "gamma_interlayer_r_to_gb",
  "gamma_interlayer_g_to_rb",
  "gamma_interlayer_b_to_rg",
];
// The schema defaults, for gammas no preset sets.
const COUPLER_FALLBACK = {
  gamma_samelayer_rgb: [0.341, 0.324, 0.273],
  gamma_interlayer_r_to_gb: [0.355, 0.305],
  gamma_interlayer_g_to_rb: [0.154, 0.358],
  gamma_interlayer_b_to_rg: [0.171, 0.225],
};

/**
 * DIR coupler gammas: the class defaults for the film's channel model and type, then for colour
 * cine negatives the daylight or tungsten branch, then the stock's own table, each key overriding.
 */
function couplersFor(info, presets) {
  const model = info.channel_model === "bw" ? "bw" : "color";
  const polarity = info.type === "positive" ? "positive" : "negative";
  const layers = [presets[`defaults.${model}.${polarity}`]];
  if (model === "color" && polarity === "negative" && info.use === "cine") {
    const tungsten = (info.reference_illuminant ?? "").toUpperCase().startsWith("T");
    layers.push(presets[`defaults.color.negative.cine.${tungsten ? "tungsten" : "daylight"}`]);
  }
  layers.push(presets[info.stock]);
  const resolved = { ...COUPLER_FALLBACK };
  for (const layer of layers)
    for (const key of COUPLER_KEYS) if (layer?.[key]) resolved[key] = layer[key];
  return {
    samelayer: resolved.gamma_samelayer_rgb,
    rToGb: resolved.gamma_interlayer_r_to_gb,
    gToRb: resolved.gamma_interlayer_g_to_rb,
    bToRg: resolved.gamma_interlayer_b_to_rg,
  };
}

/** Keeps the chosen development time's row of a B&W curve model (rows are per time there). */
function modelAt(model, index) {
  const pick = (rows) => round(index === null ? rows : [rows[index]], ENGINE_DIGITS);
  return {
    centers: pick(model.centers),
    amplitudes: pick(model.amplitudes),
    sigmas: pick(model.sigmas),
  };
}

/** What the film engine reads beyond the charted data. Papers carry their neutral print filters. */
function engineData(info, data, development, filters) {
  if (!data.density_curves_model) throw new Error(`${info.stock} has no density_curves_model`);
  const window = data.hanatos2025_adaptation_window_params;
  return {
    positive: info.type === "positive",
    densityModel: modelAt(data.density_curves_model, development),
    adaptationWindow: Array.isArray(window) && window.length === 4 ? window : null,
    couplers: couplersFor(info, couplerPresets),
    logExposure: round(data.log_exposure, ENGINE_DIGITS),
    logSensitivity: round(data.log_sensitivity, ENGINE_DIGITS),
    channelDensity: round(data.channel_density, ENGINE_DIGITS),
    baseDensity: round(
      atDevelopment(data.base_density, development)?.map((row) =>
        Array.isArray(row) ? row[0] : row,
      ) ?? null,
      ENGINE_DIGITS,
    ),
    // Enlarger lamp TH-KG3 only: the engine prints with it.
    printFilters:
      info.support === "paper" || info.stage === "printing"
        ? (filters[info.stock]?.["TH-KG3"] ?? {})
        : null,
  };
}

/** The spectral table as raw little-endian float16, without the .npy header. */
function exportSpectra() {
  const bytes = readFileSync(join(dataDir, SPECTRA));
  const headerLength = bytes.readUInt16LE(8);
  const header = bytes.subarray(10, 10 + headerLength).toString("latin1");
  if (!header.includes("'<f2'") || !header.includes("(192, 192, 81)") || header.includes("True"))
    throw new Error(`unexpected spectra table header: ${header}`);
  const payload = bytes.subarray(10 + headerLength);
  if (payload.length !== SPECTRA_SHAPE.reduce((a, b) => a * b) * 2)
    throw new Error("spectra table has the wrong size");
  mkdirSync(engineDir, { recursive: true });
  writeFileSync(join(engineDir, "hanatos2025.f16"), payload);
  writeFileSync(
    join(engineDir, "hanatos2025.txt"),
    "hanatos2025.f16: irradiance spectra over a 192 x 192 chromaticity grid, 81 wavelengths (380 to 780 nm\n" +
      "in 5 nm steps), little-endian float16, C order. The data of\n" +
      `${SPECTRA} in the Negs data folder. Modification: the .npy header was dropped and the\n` +
      "array written as raw float16; the values are unchanged.\n" +
      "Credit: hanatos (LUT and sample code), via spektrafilm by Andrea Volpato\n" +
      "(https://github.com/andreavolpato/spektrafilm). Licensed CC BY-SA 4.0\n" +
      "(https://creativecommons.org/licenses/by-sa/4.0/); see ../data/licenses/SPEKTRAFILM_LICENSE.txt.\n",
  );
}

function kindOf(info) {
  if (info.support === "paper") return "Print paper";
  if (info.type === "positive") return "Slide";
  return info.use === "cine" ? "Cine negative" : "Negative";
}

/** CSV with a header row, every value a number at full precision; blank cells are null. */
function readCsv(path) {
  // The Grain Bridge CSVs have Windows line endings.
  const [header, ...rows] = readFileSync(path, "utf8").trim().split(/\r?\n/);
  const columns = header.split(",");
  const values = rows.map((line) =>
    line.split(",").map((cell) => (cell === "" ? null : Number(cell))),
  );
  return Object.fromEntries(columns.map((name, i) => [name, values.map((row) => row[i])]));
}

/** One CSV column; a misspelt or missing column would otherwise export as an empty chart. */
function column(table, name) {
  if (!(name in table)) throw new Error(`CSV has no column ${name}`);
  return table[name];
}

/** Grain Bridge's measured datasheet curves and its newest comparison report for one stock. */
function researchFor(entry) {
  const folder = join(pluginDir, entry.folder);
  const extraction = JSON.parse(readFileSync(join(folder, "extraction.json"), "utf8"));
  const characteristic = readCsv(join(folder, "characteristic.csv"));
  const spectral = readCsv(join(folder, "spectral_density.csv"));
  const reportDir = join(pluginDir, entry.reports.dir);
  // Report names start with their ISO date, so the last in sort order is the newest.
  const reportName = readdirSync(reportDir)
    .filter((name) => name.endsWith(entry.reports.suffix))
    .sort()
    .at(-1);
  if (!reportName) throw new Error(`no report matching *${entry.reports.suffix} in ${reportDir}`);
  const report = JSON.parse(readFileSync(join(reportDir, reportName), "utf8"));
  return {
    source: { ...entry.source, sha256: extraction.pdf_sha256 },
    extraction: {
      madeBy: entry.madeBy,
      method: "Vector paths read from the PDF, checked against a raster reading",
      rasterVsVectorMaxD: Math.max(
        ...extraction.raster_vs_vector.map((row) => Math.abs(row.difference)),
      ),
      lineHalfWidth: extraction.line_half_width,
      plottedRange: extraction.plotted_range,
      uncertaintyD: entry.uncertaintyD,
    },
    characteristic: {
      logH: column(characteristic, "log_exposure_lux_s"),
      density: ["r", "g", "b"].map((channel) =>
        column(characteristic, `density_status_m_${channel}`),
      ),
    },
    spectral: {
      wavelengths: column(spectral, "wavelength_nm"),
      minimumDensity: column(spectral, "minimum_density"),
      midscaleNeutralDensity: column(spectral, "midscale_neutral_density"),
    },
    comparison: {
      date: report.date,
      verdict: report.verdict,
      rules: report.rules,
      channels: report.channels,
      meterClosure: report.meter_closure,
      diagnosticOffsetLogE: report.diagnostic_best_shared_offset_log_e,
      diagnosticRmsAfterOffset: report.diagnostic_rms_after_offset,
      logH: report.points.map((point) => point.log_h),
      kodak: [0, 1, 2].map((c) => report.points.map((point) => point.kodak[c])),
      profile: [0, 1, 2].map((c) => report.points.map((point) => point.profile[c])),
    },
  };
}

const index = [];
const stocks = [];
const researchById = {};
for (const file of readdirSync(join(dataDir, "profiles"))
  .filter((name) => name.endsWith(".json"))
  .sort()) {
  const {
    info,
    data,
    metadata = {},
  } = JSON.parse(readFileSync(join(dataDir, "profiles", file), "utf8"));
  const id = info.stock;
  const summary = {
    id,
    name: info.name,
    manufacturer: info.name.split(" ")[0],
    kind: kindOf(info),
    isBlackAndWhite: info.channel_model === "bw",
    source: sourceOf(metadata),
    targetPrint: info.target_print ?? null,
    datasheet: datasheets[id] ?? null,
    hasResearch: id in research,
  };
  index.push(summary);
  if (summary.hasResearch) researchById[id] = researchFor(research[id]);
  const development = info.channel_model === "bw" ? developmentIndex(data) : null;
  stocks.push({
    ...summary,
    credit: metadata.copyright ?? "",
    license: metadata.license ?? "",
    changes: CHANGES,
    dataSource: metadata.datasource ?? "",
    referenceIlluminant: info.reference_illuminant ?? null,
    viewingIlluminant: info.viewing_illuminant ?? null,
    // "filming" stocks expose the scene; "printing" stocks (papers and print films) expose a negative.
    stage: info.stage ?? "filming",
    support: info.support ?? "film",
    developmentMinutes: development === null ? null : data.development_time[development],
    densitometer: info.densitometer ?? null,
    densityMinimum: densityMinimum(info, data),
    wavelengths: round(data.wavelengths),
    logSensitivity: round(data.log_sensitivity),
    channelDensity: round(data.channel_density),
    baseDensity: round(
      atDevelopment(data.base_density, development)?.map((row) =>
        Array.isArray(row) ? row[0] : row,
      ) ?? null,
    ),
    midscaleNeutralDensity: round(data.midscale_neutral_density ?? null),
    logExposure: round(data.log_exposure),
    densityCurves: round(atDevelopment(data.density_curves, development)),
    engine: engineData(info, data, development, neutralFilters),
  });
}

/** Upstream's changelog (Negs' changes to spektrafilm's data) plus a section for this site's. */
function changelog() {
  const upstream = readFileSync(join(dataDir, "CHANGELOG.txt"), "utf8").trimEnd();
  return `${upstream}

Changes made by film-spectral-data
==================================

The stocks/*.json files here are derived from the profiles above. ${CHANGES}
Each file's \`changes\` field repeats this. Values are otherwise as in the profiles.
`;
}

/** Writes one data tree, built beside the target and swapped in so a failed export keeps the last good one. */
function writeTree(finalDir, isPublic) {
  const outDir = `${finalDir}.tmp`;
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "stocks"), { recursive: true });
  mkdirSync(join(outDir, "licenses"), { recursive: true });
  // The published catalogue: datasheet readings await a rights decision, engine data is unreleased.
  const shown = (summary) => (isPublic ? { ...summary, hasResearch: false } : summary);
  writeFileSync(join(outDir, "index.json"), JSON.stringify(index.map(shown)));
  for (const stock of stocks) {
    // JSON.stringify drops the undefined engine block.
    const content = isPublic ? shown({ ...stock, engine: undefined }) : stock;
    writeFileSync(join(outDir, "stocks", `${stock.id}.json`), JSON.stringify(content));
  }
  if (!isPublic) {
    mkdirSync(join(outDir, "research"), { recursive: true });
    for (const [id, report] of Object.entries(researchById))
      writeFileSync(join(outDir, "research", `${id}.json`), JSON.stringify(report));
  }
  for (const name of LICENCE_FILES) {
    if (existsSync(join(dataDir, name)))
      copyFileSync(join(dataDir, name), join(outDir, "licenses", name));
  }
  writeFileSync(join(outDir, "licenses", "CHANGELOG.txt"), changelog());
  rmSync(finalDir, { recursive: true, force: true });
  renameSync(outDir, finalDir);
}

writeTree(PUBLIC_DIR, true);
writeTree(LOCAL_DIR, false);
exportSpectra();

const missing = index.filter((stock) => !stock.datasheet).map((stock) => stock.id);
console.log(
  `exported ${index.length} stocks to ${PUBLIC_DIR} and ${LOCAL_DIR}; ${missing.length} without a datasheet link`,
);
const unknown = Object.keys(datasheets).filter((id) => !index.some((stock) => stock.id === id));
if (unknown.length) console.warn("datasheets.json has unknown ids:", unknown.join(", "));
const unknownResearch = Object.keys(research).filter(
  (id) => !index.some((stock) => stock.id === id),
);
if (unknownResearch.length)
  throw new Error(`research.json has unknown ids: ${unknownResearch.join(", ")}`);
