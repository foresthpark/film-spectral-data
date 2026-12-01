import { BW_COLOR, DYE_COLORS, LAYER_COLORS, NEUTRAL_COLORS } from "./colors.ts";
import { differenceView } from "./difference-view.ts";
import { examples, type ExamplePhoto } from "./examples.ts";
import { lineChart, type Series } from "./line-chart.ts";
import { liveSection, type EngineParity } from "./live-view.ts";
import { originalView } from "./original-view.ts";
import { escapeHtml } from "./stock-list.ts";
import type { Columns, Research, Stock, StockSummary } from "./types.ts";

export type Tab = "original" | "simulation" | "difference" | "examples";
const TAB_LABELS: Record<Tab, string> = {
  original: "Original measurements",
  simulation: "Simulation profile",
  difference: "Difference",
  examples: "Examples",
};
// How far below the peak a sensitivity curve is drawn; datasheets show about 3 log units.
const SENSITIVITY_RANGE_LOG = 3.5;
const SOURCE_NOTES: Record<StockSummary["source"], string> = {
  spektrafilm: "Profile from spektrafilm by Andrea Volpato, built from manufacturer data.",
  Negs: "Profile prepared by Negs from the manufacturer's datasheet, with spektrafilm's method.",
  Fotufilm: "Profile from Fotufilm by MUAStudio, converted for Negs.",
};
const LICENCE_FILE: Record<StockSummary["source"], string> = {
  spektrafilm: "SPEKTRAFILM_LICENSE.txt",
  Negs: "SPEKTRAFILM_LICENSE.txt",
  Fotufilm: "FOTUFILM_LICENSE.txt",
};

/** The tabs this stock has: the datasheet ones only where measured data exists. */
export function tabsFor(stock: StockSummary, photos: ExamplePhoto[]): Tab[] {
  const hasExamples = photos.some((photo) => photo.stocks.includes(stock.id));
  return [
    ...(stock.hasResearch ? (["original"] as const) : []),
    "simulation",
    ...(stock.hasResearch ? (["difference"] as const) : []),
    ...(hasExamples ? (["examples"] as const) : []),
  ];
}

export function stockDetail(
  stock: Stock,
  stocks: StockSummary[],
  photos: ExamplePhoto[],
  tab: Tab,
  research: Research | null,
  parity: EngineParity | null,
): string {
  const targetPrint = stocks.find((candidate) => candidate.id === stock.targetPrint);
  const facts: [string, string][] = [
    ["Manufacturer", escapeHtml(stock.manufacturer)],
    ["Kind", stock.kind + (stock.isBlackAndWhite ? ", black and white" : "")],
    [
      "Prints on",
      targetPrint ? `<a href="#/${targetPrint.id}">${escapeHtml(targetPrint.name)}</a>` : "-",
    ],
    ["Measured under", escapeHtml(stock.referenceIlluminant ?? "-")],
    ["Densitometer", escapeHtml(densitometerName(stock.densitometer))],
    [
      "Base density (derived)",
      stock.densityMinimum ? stock.densityMinimum.map((value) => value.toFixed(2)).join(", ") : "-",
    ],
    ...(stock.developmentMinutes === null
      ? []
      : ([["Development shown", `${stock.developmentMinutes} min (profile default)`]] as [
          string,
          string,
        ][])),
    ["Profile id", `<code>${stock.id}</code>`],
  ];

  return `<article class="stock">
  <header>
    <p class="eyebrow">${stock.kind}</p>
    <h1>${escapeHtml(stock.name)}</h1>
    ${datasheetButton(stock)}
  </header>
  ${tabBar(stock, tabsFor(stock, photos), tab)}
  ${tabBody(stock, photos, tab, research, facts, parity)}
  <footer class="credit">
    <p>${SOURCE_NOTES[stock.source]}</p>
    <p>${escapeHtml(stock.credit)}</p>
    <p>${escapeHtml(stock.changes)} <a href="data/licenses/CHANGELOG.txt">Changes</a></p>
    <p>${escapeHtml(stock.license)} <a href="data/licenses/${LICENCE_FILE[stock.source]}">Licence and notices</a></p>
  </footer>
</article>`;
}

function tabBar(stock: StockSummary, tabs: Tab[], current: Tab): string {
  const links = tabs
    .map((tab) => {
      const active = tab === current ? ' aria-current="page"' : "";
      return `<a href="#/${stock.id}/${tab}"${active}>${TAB_LABELS[tab]}</a>`;
    })
    .join("");
  return `<nav class="tabs" aria-label="Stock views">${links}</nav>`;
}

function tabBody(
  stock: Stock,
  photos: ExamplePhoto[],
  tab: Tab,
  research: Research | null,
  facts: [string, string][],
  parity: EngineParity | null,
): string {
  if (tab === "examples") {
    // The live engine is local only (vp dev); production builds drop it.
    const live = import.meta.env.DEV ? liveSection(stock.id, stock.name, photos, parity) : "";
    return live + examples(stock.id, stock.name, stock.kind === "Print paper", photos);
  }
  if (tab === "original" && research) return originalView(research);
  if (tab === "difference" && research) return differenceView(research);
  return `<p class="muted">The simulation profile's own curves, in its native units. These are model parameters, not
  densitometer readings: a datasheet's curves are not directly comparable with them.</p>
  <div class="charts">
    <dl class="facts">${facts.map(([term, value]) => `<div><dt>${term}</dt><dd>${value}</dd></div>`).join("")}</dl>
    ${charts(stock)}
  </div>`;
}

/** Profiles store densitometers as ids like "status_M"; show "Status M". */
function densitometerName(id: string | null): string {
  if (!id) return "-";
  const name = id.replace(/_/g, " ");
  return name[0].toUpperCase() + name.slice(1);
}

/** A small arrow out of a box: the link opens another site. */
const EXTERNAL_ICON = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 2H2v8h8V7M7 2h3v3M10 2 5.5 6.5"/></svg>`;

function datasheetButton(stock: Stock): string {
  if (!stock.datasheet) return `<p class="no-datasheet">No datasheet found for this stock.</p>`;
  // Manufacturer sheets are copyrighted, so the site links to where they are already hosted.
  const host = new URL(stock.datasheet.url).hostname.replace(/^www\./, "");
  return `<a class="button" href="${escapeHtml(stock.datasheet.url)}" target="_blank" rel="noopener">
    Original datasheet <span class="button-tag">PDF ${EXTERNAL_ICON}</span></a>
    <p class="datasheet-note">${escapeHtml(stock.datasheet.title)}. Hosted by ${escapeHtml(host)}, not by this site.</p>`;
}

/**
 * Profiles store sensitivity in spektrafilm's own relative units (about 3 log units below a Kodak
 * datasheet) and extrapolate the tails far past the measured range. Datasheets plot only the top
 * few log units, so shift the peak to 0 and end each curve once it falls that far below.
 */
function datasheetView(series: Series[]): Series[] {
  const peak = Math.max(
    ...series.flatMap((line) => line.values).filter((v): v is number => v !== null),
  );
  return series.map((line) => ({
    ...line,
    values: line.values.map((value) =>
      value === null || value - peak < -SENSITIVITY_RANGE_LOG ? null : value - peak,
    ),
  }));
}

function charts(stock: Stock): string {
  const isBw = stock.logSensitivity[0]?.length === 1;
  const layers = (columns: Columns, names: string[], colors: string[]): Series[] =>
    names.map((label, column) => ({
      label,
      color: colors[column],
      values: columns.map((row) => row[column] ?? null),
    }));
  const layerNames = isBw
    ? ["Silver"]
    : ["Red-sensitive layer", "Green-sensitive layer", "Blue-sensitive layer"];
  const layerColors = isBw ? [BW_COLOR] : LAYER_COLORS;
  const dyeSeries = layers(
    stock.channelDensity,
    isBw ? ["Silver"] : ["Cyan dye", "Magenta dye", "Yellow dye"],
    isBw ? [BW_COLOR] : DYE_COLORS,
  );
  // B&W profiles store two base values per wavelength with no documented meaning, so only a plain
  // spectrum is drawn rather than guessing which column is the base.
  const isPlainSpectrum = stock.baseDensity?.every(
    (value) => typeof value === "number" || value === null,
  );
  if (stock.baseDensity && isPlainSpectrum)
    dyeSeries.push({
      label: "Base",
      color: NEUTRAL_COLORS.base,
      values: stock.baseDensity,
      isDashed: true,
    });
  if (stock.midscaleNeutralDensity) {
    dyeSeries.push({
      label: "Mid-grey",
      color: NEUTRAL_COLORS.midGrey,
      values: stock.midscaleNeutralDensity,
      isDashed: true,
    });
  }

  return [
    lineChart({
      title: "Spectral sensitivity",
      xLabel: "Wavelength (nm)",
      yLabel: "Log sensitivity, peak shifted to 0 (display only)",
      x: stock.wavelengths,
      series: datasheetView(layers(stock.logSensitivity, layerNames, layerColors)),
    }),
    lineChart({
      title: "Layer response",
      xLabel: "Log exposure (relative, mid-grey = 0)",
      yLabel: "Dye amount per layer (model)",
      x: stock.logExposure,
      series: layers(stock.densityCurves, layerNames, layerColors),
    }),
    lineChart({
      title: "Spectral dye density",
      xLabel: "Wavelength (nm)",
      yLabel: "Density",
      x: stock.wavelengths,
      series: dyeSeries,
    }),
  ].join("");
}
