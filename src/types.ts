/** Written by scripts/export-profiles.mjs. */
export type Kind = "Negative" | "Cine negative" | "Slide" | "Print paper";

export interface Datasheet {
  url: string;
  title: string;
}

export interface StockSummary {
  id: string;
  name: string;
  manufacturer: string;
  kind: Kind;
  isBlackAndWhite: boolean;
  source: "spektrafilm" | "Negs" | "Fotufilm";
  targetPrint: string | null;
  datasheet: Datasheet | null;
  /** True when data/research.json lists measured datasheet curves for this stock. */
  hasResearch: boolean;
}

/** Per-wavelength or per-exposure rows; one column per layer (three for colour, one for B&W). null is no data. */
export type Columns = (number | null)[][];

export interface Stock extends StockSummary {
  credit: string;
  license: string;
  /** How this site changed the profile data (CC BY-SA asks that changes be indicated). */
  changes: string;
  dataSource: string;
  referenceIlluminant: string | null;
  densitometer: string | null;
  /** Base density per channel as the densitometer reads it, derived from baseDensity. null if unknown. */
  densityMinimum: number[] | null;
  wavelengths: number[];
  logSensitivity: Columns;
  channelDensity: Columns;
  baseDensity: (number | null)[] | null;
  midscaleNeutralDensity: (number | null)[] | null;
  logExposure: number[];
  densityCurves: Columns;
  viewingIlluminant: string | null;
  /** "filming" stocks expose the scene; "printing" stocks (papers and print films) expose a negative. */
  stage: "filming" | "printing";
  support: "film" | "paper";
  /** B&W only: the development time the curves and base are for (the profile's default). */
  developmentMinutes: number | null;
}

export type Verdict = "pass" | "fail" | "inconclusive";

export interface ChannelScore {
  rms: number;
  max_abs: number;
  worst_log_h: number;
  worst_signed: number;
  pass: boolean;
}

/** Three channels, red, green and blue, in that order. */
export type Rgb<T> = [T, T, T];

/**
 * Grain Bridge's datasheet measurements and its newest comparison report for one stock, copied by
 * scripts/export-profiles.mjs. The extraction and scoring happen there; the site only shows them.
 */
export interface Research {
  source: {
    title: string;
    publication: string;
    revision: string;
    publisher: string;
    page: number;
    url: string;
    exposure: string;
    densitometer: string;
    processing: string;
    sha256: string;
  };
  extraction: {
    madeBy: string;
    method: string;
    rasterVsVectorMaxD: number;
    lineHalfWidth: { density: number; log_exposure: number };
    plottedRange: Record<"R" | "G" | "B", [number, number]>;
    uncertaintyD: number;
  };
  /** Kodak's characteristic curves: Status M density per channel, log exposure in lux-seconds. */
  characteristic: { logH: number[]; density: Rgb<number[]> };
  spectral: {
    wavelengths: number[];
    minimumDensity: (number | null)[];
    midscaleNeutralDensity: (number | null)[];
  };
  comparison: {
    date: string;
    verdict: Verdict;
    rules: { anchor_log_h_ref: number; max_rms_d: number; max_abs_d: number; assumption: string };
    channels: Record<"R" | "G" | "B", ChannelScore>;
    meterClosure: {
      kodak_base_spectrum_status_m: Rgb<number>;
      kodak_curves_base: Rgb<number>;
      difference: Rgb<number>;
      within_limit: boolean;
    };
    diagnosticOffsetLogE: number;
    diagnosticRmsAfterOffset: Record<"R" | "G" | "B", number>;
    /** Every scored point: Kodak's reading and the profile read through Status M at the same log H. */
    logH: number[];
    kodak: Rgb<number[]>;
    profile: Rgb<number[]>;
  };
}
