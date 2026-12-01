import { CHANNEL_NAMES, LAYER_COLORS } from "./colors.ts";
import { lineChart, type Series } from "./line-chart.ts";
import { escapeHtml } from "./stock-list.ts";
import type { Research } from "./types.ts";

type Comparison = Research["comparison"];
const CHANNEL_KEYS = ["R", "G", "B"] as const;

const signed = (value: number, digits = 3) => (value >= 0 ? "+" : "") + value.toFixed(digits);

/**
 * The verdict as a sentence. A failed meter closure means the channel scores can't tell the
 * profile from the meter's own error, so it comes first, whatever the scores say.
 */
export function verdictText(comparison: Comparison): string {
  const closure = comparison.meterClosure.difference.map((value) => signed(value)).join(", ");
  if (comparison.verdict === "inconclusive")
    return `Inconclusive. The densitometer data misses Kodak's own base density by ${closure} D (R, G, B), more than the ±${comparison.rules.max_abs_d / 2} D allowed, so the scores below can't be trusted as a verdict on the profile.`;
  const failed = CHANNEL_KEYS.filter((key) => !comparison.channels[key].pass);
  if (comparison.verdict === "fail")
    return `Fail. ${failed.join(", ")} miss the frozen tolerance (RMS ≤ ${comparison.rules.max_rms_d} D, largest error ≤ ${comparison.rules.max_abs_d} D).`;
  return `Pass. Every channel is within the frozen tolerance (RMS ≤ ${comparison.rules.max_rms_d} D, largest error ≤ ${comparison.rules.max_abs_d} D), and the meter closes within ±${comparison.rules.max_abs_d / 2} D.`;
}

/** Kodak's datasheet against the profile, read the same way Kodak read the film. */
export function differenceView({ comparison, source }: Research): string {
  const { rules } = comparison;
  const overlay: Series[] = CHANNEL_KEYS.flatMap((_, channel) => [
    {
      label: `${CHANNEL_NAMES[channel]}, datasheet`,
      color: LAYER_COLORS[channel],
      values: comparison.kodak[channel],
    },
    {
      label: `${CHANNEL_NAMES[channel]}, profile`,
      color: LAYER_COLORS[channel],
      values: comparison.profile[channel],
      isDashed: true,
    },
  ]);
  const residuals: Series[] = CHANNEL_KEYS.map((_, channel) => ({
    label: CHANNEL_NAMES[channel],
    color: LAYER_COLORS[channel],
    values: comparison.profile[channel].map((value, i) => value - comparison.kodak[channel][i]),
  }));
  const scoreRows = CHANNEL_KEYS.map((key, channel) => {
    const score = comparison.channels[key];
    return `<tr><th scope="row">${CHANNEL_NAMES[channel]}</th><td>${score.rms.toFixed(4)}</td><td>${score.max_abs.toFixed(4)}</td>
      <td>${signed(score.worst_log_h, 2)}</td><td>${score.pass ? "Within" : "Outside"}</td>
      <td>${comparison.diagnosticRmsAfterOffset[key].toFixed(4)}</td></tr>`;
  }).join("");
  const closure = comparison.meterClosure;
  const closureRows = CHANNEL_KEYS.map(
    (_, channel) =>
      `<tr><th scope="row">${CHANNEL_NAMES[channel]}</th><td>${closure.kodak_base_spectrum_status_m[channel].toFixed(3)}</td>
      <td>${closure.kodak_curves_base[channel].toFixed(3)}</td><td>${signed(closure.difference[channel])}</td></tr>`,
  ).join("");

  return `<section class="research">
  <p class="verdict verdict-${comparison.verdict}"><strong>${verdictText(comparison)}</strong></p>
  <p class="muted">The profile's dye amounts and dye spectra are turned into the total spectral density of the developed
  negative and read through ${escapeHtml(source.densitometer)}, then compared with the datasheet at every 0.05 log H step.
  Rules frozen before any result was seen: profile log exposure 0 sits at Kodak's Log H Ref ${rules.anchor_log_h_ref},
  no fitted offsets. Assumption: ${escapeHtml(rules.assumption)}. Report from ${escapeHtml(comparison.date)}.</p>
  <div class="charts">
    ${lineChart({
      title: "Datasheet and profile",
      xLabel: "Log exposure (lux-seconds)",
      yLabel: `${source.densitometer} density`,
      x: comparison.logH,
      series: overlay,
    })}
    ${lineChart({
      title: "Profile minus datasheet",
      xLabel: "Log exposure (lux-seconds)",
      yLabel: "Density difference",
      x: comparison.logH,
      series: residuals,
      referenceLines: [
        { value: rules.max_abs_d, label: `+${rules.max_abs_d} largest allowed` },
        { value: 0, label: "0" },
        { value: -rules.max_abs_d, label: `−${rules.max_abs_d} largest allowed` },
      ],
    })}
  </div>
  <section class="notes">
    <h2>Scores</h2>
    <div class="table-scroll"><table>
      <thead><tr><th>Channel</th><th>RMS (D)</th><th>Largest (D)</th><th>At log H</th>
      <th>Tolerance</th><th>RMS after shared offset (diagnostic)</th></tr></thead>
      <tbody>${scoreRows}</tbody>
    </table></div>
    <p class="muted">Diagnostic only, never scored: the best single exposure shift for all three channels is
    ${signed(comparison.diagnosticOffsetLogE)} log E. Errors that stay after it are in the curves' shape, not the film speed.</p>
    <h2>Meter closure</h2>
    <p class="muted">Before trusting the scores, the same ${escapeHtml(source.densitometer)} data reads Kodak's own minimum density
    spectrum and should give back the base Kodak's curves start from.</p>
    <div class="table-scroll"><table>
      <thead><tr><th>Channel</th><th>Base spectrum read (D)</th><th>Curves' base (D)</th><th>Difference (D)</th></tr></thead>
      <tbody>${closureRows}</tbody>
    </table></div>
  </section>
</section>`;
}
