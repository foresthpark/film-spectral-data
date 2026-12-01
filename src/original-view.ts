import { CHANNEL_NAMES, LAYER_COLORS, NEUTRAL_COLORS } from "./colors.ts";
import { lineChart } from "./line-chart.ts";
import { escapeHtml } from "./stock-list.ts";
import type { Research } from "./types.ts";

/** What the manufacturer published, read from its datasheet, in the datasheet's own units. */
export function originalView({ source, extraction, characteristic, spectral }: Research): string {
  const range = extraction.plottedRange.R;
  const facts: [string, string][] = [
    [
      "Document",
      `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener">${escapeHtml(source.title)}</a>`,
    ],
    ["Publication", `${escapeHtml(source.publication)}, revised ${escapeHtml(source.revision)}`],
    ["Publisher", escapeHtml(source.publisher)],
    ["Page", String(source.page)],
    ["Exposure", escapeHtml(source.exposure)],
    ["Densitometer", escapeHtml(source.densitometer)],
    ["Process", escapeHtml(source.processing)],
    ["PDF SHA-256", `<code class="hash">${escapeHtml(source.sha256)}</code>`],
  ];

  return `<section class="research">
  <p class="muted">Curves read from the manufacturer's datasheet. Nothing here comes from the simulation profile.
  The values are typical for the product, not one emulsion batch.</p>
  <div class="charts">
    <dl class="facts">${facts.map(([term, value]) => `<div><dt>${term}</dt><dd>${value}</dd></div>`).join("")}</dl>
    ${lineChart({
      title: "Characteristic curves (datasheet)",
      xLabel: "Log exposure (lux-seconds)",
      yLabel: `${source.densitometer} density, base included`,
      x: characteristic.logH,
      series: characteristic.density.map((values, channel) => ({
        label: CHANNEL_NAMES[channel],
        color: LAYER_COLORS[channel],
        values,
      })),
    })}
    ${lineChart({
      title: "Spectral density (datasheet)",
      xLabel: "Wavelength (nm)",
      yLabel: "Diffuse spectral density",
      x: spectral.wavelengths,
      series: [
        { label: "Minimum density", color: NEUTRAL_COLORS.base, values: spectral.minimumDensity },
        {
          label: "Midscale neutral",
          color: NEUTRAL_COLORS.midGrey,
          values: spectral.midscaleNeutralDensity,
        },
      ],
    })}
  </div>
  <section class="notes">
    <h2>How it was read</h2>
    <ul>
      <li>${escapeHtml(extraction.method)}. The two readings agree within ${extraction.rasterVsVectorMaxD.toFixed(4)} D.</li>
      <li>Kodak's printed line is ±${extraction.lineHalfWidth.density.toFixed(3)} D tall and
      ±${extraction.lineHalfWidth.log_exposure.toFixed(3)} log E wide. Combined uncertainty is about
      ±${extraction.uncertaintyD} D. That limit comes from the drawing, not the reading.</li>
      <li>Plotted range: log H ${range[0]} to ${range[1]}. Nothing is extended past it.</li>
      <li>Made by ${escapeHtml(extraction.madeBy)}. The PDF is not hosted here; the reading only accepts the file with the hash above.</li>
    </ul>
  </section>
</section>`;
}
