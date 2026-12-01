/**
 * The site's own film engine (engine/, Rust compiled to WebAssembly): packs stocks into its memory
 * and renders RGBA images through a film and paper. Shared by the Live view and
 * scripts/engine-parity.mjs, so the measured engine is the one the page runs.
 * Needs local/engine/film_engine.wasm and the spectral table local/engine/hanatos2025.f16 (not published).
 */

/** What scripts/export-profiles.mjs writes under `engine` in each stock's JSON. */
export interface EngineData {
  positive: boolean;
  /** Characteristic curve model: per layer, per sub-layer. */
  densityModel: { centers: number[][]; amplitudes: number[][]; sigmas: number[][] };
  adaptationWindow: number[] | null;
  couplers: { samelayer: number[]; rToGb: number[]; gToRb: number[]; bToRg: number[] };
  logExposure: number[];
  logSensitivity: (number | null)[][];
  channelDensity: (number | null)[][];
  baseDensity: (number | null)[] | null;
  /** Papers and print films: neutral enlarger filters (C, M, Y) per film id. */
  printFilters: Record<string, number[]> | null;
}

export interface EngineStock {
  id: string;
  referenceIlluminant: string | null;
  viewingIlluminant: string | null;
  engine: EngineData;
}

const SAMPLES = 81;
/** The engine's illuminant codes (engine/src/colour.rs); blackbodies are given in kelvin. */
const ILLUMINANT_CODES: Record<string, number> = {
  D50: 1,
  D55: 2,
  D65: 3,
  "TH-KG3": 4,
  T: 5,
  K75P: 6,
};
/** Enlarger filters when the database has none for a film and paper. */
const FALLBACK_FILTERS = [0, 50, 50];
const HEADER_LENGTH = 20;

export function illuminantCode(name: string | null, fallback: string): number {
  const key = name ?? fallback;
  const code = ILLUMINANT_CODES[key] ?? Number(key.match(/^BB(\d+)$/)?.[1]);
  if (!Number.isFinite(code)) throw new Error(`The engine does not know illuminant ${key}`);
  return code;
}

/** The packed layout engine/src/stock.rs documents. Missing values become NaN. */
export function packStock(stock: EngineStock): Float64Array {
  const engine = stock.engine;
  const model = engine.densityModel;
  const layers = model.centers.length;
  const flat = (rows: (number | null)[][]) => rows.flat().map((value) => value ?? Number.NaN);
  const base = engine.baseDensity ?? Array.from({ length: SAMPLES }, () => 0);
  const window = engine.adaptationWindow;
  const header = [
    layers,
    model.centers[0].length,
    engine.logExposure.length,
    engine.positive ? 1 : 0,
    illuminantCode(stock.referenceIlluminant, "D55"),
    illuminantCode(stock.viewingIlluminant, "D50"),
    window ? 1 : 0,
    ...(window ?? [0, 0, 0, 0]),
    ...engine.couplers.samelayer,
    ...engine.couplers.rToGb,
    ...engine.couplers.gToRb,
    ...engine.couplers.bToRg,
  ];
  if (header.length !== HEADER_LENGTH) throw new Error(`${stock.id}: malformed engine data`);
  return new Float64Array([
    ...header,
    ...flat(engine.logSensitivity),
    ...flat(engine.channelDensity),
    ...base.map((value) => value ?? Number.NaN),
    ...engine.logExposure,
    ...model.centers.flat(),
    ...model.amplitudes.flat(),
    ...model.sigmas.flat(),
  ]);
}

interface Exports {
  memory: WebAssembly.Memory;
  spectra(length: number): number;
  load_spectra(): number;
  input(length: number): number;
  pixels(length: number): number;
  load(slot: number): number;
  build(
    film: number,
    paper: number,
    cyan: number,
    magenta: number,
    yellow: number,
    ev: number,
    glare: number,
    space: number,
    draft: number,
  ): number;
  apply(length: number): void;
}

/**
 * How the input pixels are encoded. "srgb" (default) is ordinary sRGB. "rec2020" is ITU-R BT.2020
 * primaries with the sRGB curve: what the Negs helper's original previews hold, so the example
 * originals in public/examples are in it.
 */
export type InputSpace = "srgb" | "rec2020";

export interface RenderOptions {
  /**
   * Adds the mean viewing glare (0.03 % of white, a lift in the deepest shadows), as the Negs
   * renders have it. Default true.
   */
  glare?: boolean;
  inputSpace?: InputSpace;
  /** A coarser, much quicker table (17³ instead of 33³), for drafts while a slider moves. */
  draft?: boolean;
}

const FILM_SLOT = 0;
const PAPER_SLOT = 1;

export class FilmEngine {
  private readonly exports: Exports;
  private loaded: { film: EngineStock | null; paper: EngineStock | null } = {
    film: null,
    paper: null,
  };

  private constructor(exports: Exports) {
    this.exports = exports;
  }

  /** `spectra` is public/engine/hanatos2025.f16. */
  static async load(
    wasm: BufferSource | Promise<Response>,
    spectra: ArrayBuffer | Uint8Array,
  ): Promise<FilmEngine> {
    const { instance } =
      wasm instanceof Promise
        ? await WebAssembly.instantiateStreaming(wasm)
        : await WebAssembly.instantiate(wasm);
    const engine = new FilmEngine(instance.exports as unknown as Exports);
    const bytes = spectra instanceof Uint8Array ? spectra : new Uint8Array(spectra);
    const at = engine.exports.spectra(bytes.length / 2);
    new Uint8Array(engine.exports.memory.buffer, at, bytes.length).set(bytes);
    if (!engine.exports.load_spectra()) throw new Error("The engine could not read the spectra");
    return engine;
  }

  private write(slot: number, stock: EngineStock) {
    const packed = packStock(stock);
    const at = this.exports.input(packed.length);
    new Float64Array(this.exports.memory.buffer, at, packed.length).set(packed);
    if (!this.exports.load(slot)) throw new Error(`The engine could not read ${stock.id}`);
  }

  /**
   * Builds the lookup table for a film, printed on `paper` unless it is null (slides). Calling it
   * again with the same stocks and only a new exposure reuses their calibration.
   */
  prepare(
    film: EngineStock,
    paper: EngineStock | null,
    exposureEv: number,
    options: RenderOptions = {},
  ) {
    if (this.loaded.film !== film) this.write(FILM_SLOT, film);
    if (paper && this.loaded.paper !== paper) this.write(PAPER_SLOT, paper);
    this.loaded = { film, paper: paper ?? this.loaded.paper };
    const [cyan, magenta, yellow] = paper?.engine.printFilters?.[film.id] ?? FALLBACK_FILTERS;
    const built = this.exports.build(
      FILM_SLOT,
      paper ? PAPER_SLOT : -1,
      cyan,
      magenta,
      yellow,
      exposureEv,
      (options.glare ?? true) ? 1 : 0,
      options.inputSpace === "rec2020" ? 1 : 0,
      options.draft ? 1 : 0,
    );
    if (!built) throw new Error("The engine could not build this film");
  }

  /** Renders RGBA pixels (sRGB) in place through the last prepared film. */
  render(rgba: Uint8ClampedArray | Uint8Array) {
    const count = rgba.length / 4;
    const at = this.exports.pixels(count);
    const view = new Uint8Array(this.exports.memory.buffer, at, rgba.length);
    view.set(rgba);
    this.exports.apply(count);
    rgba.set(new Uint8Array(this.exports.memory.buffer, at, rgba.length));
  }
}
