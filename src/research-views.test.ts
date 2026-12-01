import { describe, expect, it } from "vite-plus/test";
import { differenceView, verdictText } from "./difference-view.ts";
import { lineChart } from "./line-chart.ts";
import type { Research } from "./types.ts";

const passingChannel = { rms: 0.01, max_abs: 0.02, worst_log_h: 0, worst_signed: 0.02, pass: true };
const failingChannel = { ...passingChannel, pass: false };
// Synthetic: the real datasheet readings are not published (local/data only), so tests don't depend on them.
const portra = {
  source: { densitometer: "Status M" },
  comparison: {
    date: "2026-01-01",
    verdict: "inconclusive",
    rules: { anchor_log_h_ref: -1.44, max_rms_d: 0.03, max_abs_d: 0.06, assumption: "test" },
    channels: { R: passingChannel, G: passingChannel, B: failingChannel },
    meterClosure: {
      kodak_base_spectrum_status_m: [0.2, 0.6, 0.8],
      kodak_curves_base: [0.226, 0.623, 0.869],
      difference: [-0.026, -0.023, -0.069],
      within_limit: false,
    },
    diagnosticOffsetLogE: -0.1,
    diagnosticRmsAfterOffset: { R: 0.01, G: 0.01, B: 0.02 },
    logH: [-2, -1, 0],
    kodak: [0, 1, 2].map(() => [0.3, 0.8, 1.3]),
    profile: [0, 1, 2].map(() => [0.31, 0.82, 1.33]),
  },
} as unknown as Research;

describe("verdictText", () => {
  it("says inconclusive when the meter does not close, whatever the channels say", () => {
    const comparison = {
      ...portra.comparison,
      verdict: "inconclusive" as const,
      channels: { R: passingChannel, G: passingChannel, B: passingChannel },
    };
    expect(verdictText(comparison)).toMatch(/^Inconclusive\./);
    expect(verdictText(comparison)).toContain("-0.026, -0.023, -0.069");
  });

  it("names the failing channels", () => {
    const comparison = {
      ...portra.comparison,
      verdict: "fail" as const,
      channels: { R: passingChannel, G: failingChannel, B: failingChannel },
    };
    expect(verdictText(comparison)).toBe(
      "Fail. G, B miss the frozen tolerance (RMS ≤ 0.03 D, largest error ≤ 0.06 D).",
    );
  });

  it("shows an inconclusive report with no pass wording", () => {
    const html = differenceView(portra);
    expect(html).toContain("verdict-inconclusive");
    expect(html).not.toContain("verdict-pass");
  });
});

describe("lineChart", () => {
  it("draws a series on its own x grid", () => {
    const svg = lineChart({
      title: "t",
      xLabel: "x",
      yLabel: "y",
      x: [0, 10],
      series: [
        { label: "shared", color: "#000", values: [0, 1] },
        { label: "own", color: "#000", values: [0, 1], x: [5, 10] },
      ],
    });
    const paths = [...svg.matchAll(/<path d="M([\d.]+),/g)].map((match) => Number(match[1]));
    // The own-grid series starts halfway across the plot, not at the left edge.
    expect(paths[1]).toBeGreaterThan(paths[0]);
  });
});
