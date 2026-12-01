import type { ExamplePhoto } from "./examples.ts";
import type { EngineStock, FilmEngine } from "./live-engine.ts";
import { escapeHtml } from "./stock-list.ts";

/** local/engine/parity.json, written by scripts/engine-parity.mjs. */
export interface EngineParity {
  date: string;
  stocks: Record<string, { mean: number; p95: number; originalMean: number }>;
}

/** public/examples/pairs.json: the film and paper each stock's examples were rendered with. */
type Pairs = Record<string, { film: string; paper: string | null }>;

const MAX_EV = 3;
const EV_STEP = 0.1;

/** The Live section's markup (local only: `vp dev`, with local/ exported and the engine built); it does nothing until its button is pressed (see startLive). */
export function liveSection(
  stockId: string,
  stockName: string,
  photos: ExamplePhoto[],
  parity: EngineParity | null,
): string {
  const shown = photos.filter((photo) => photo.stocks.includes(stockId));
  const score = parity?.stocks[stockId];
  if (shown.length === 0 || !score) return "";
  const options = shown
    .map((photo) => `<option value="${photo.id}">${escapeHtml(photo.title)}</option>`)
    .join("");

  return `<section class="live" data-stock="${stockId}">
  <h2>Live render</h2>
  <p class="muted">Approximate: this site's own engine, colour only, with no grain, halation or sharpening.
  The still images further down are the reference renders. Its spectral table is by hanatos via
  <a href="https://github.com/andreavolpato/spektrafilm" target="_blank" rel="noopener">spektrafilm</a>
  (Andrea Volpato), <a href="data/licenses/SPEKTRAFILM_LICENSE.txt">CC BY-SA 4.0</a>, converted to raw float16.</p>
  <p class="live-score">Measured against the reference renders of these photos: mean ΔE00
  <strong>${score.mean.toFixed(2)}</strong>, 95% of pixels within ${score.p95.toFixed(2)}
  (the untouched original is ${score.originalMean.toFixed(2)} away). Around 1 is the smallest
  difference most people can see.</p>
  <button type="button" class="button live-start">Render live <span class="button-tag">5 MB</span></button>
  <p class="muted live-status" role="status" hidden></p>
  <div class="live-controls" hidden>
    <label>Photo <select class="select live-photo">${options}</select></label>
    <label class="live-exposure">Exposure <input class="live-ev" type="range" min="${-MAX_EV}" max="${MAX_EV}" step="${EV_STEP}" value="0">
      <output class="live-ev-value">0.0 EV</output></label>
  </div>
  <div class="live-compare" hidden>
    <div class="compare">
      <img class="live-original" alt="">
      <canvas class="compare-film live-canvas" role="img" aria-label="${escapeHtml(stockName)}, live render"></canvas>
      <input class="compare-range" type="range" min="0" max="100" value="50" aria-label="Compare original with the live ${escapeHtml(stockName)} render">
    </div>
    <div class="compare-sides"><span>Original</span><span>${escapeHtml(stockName)}, live</span></div>
  </div>
</section>`;
}

let engineLoading: Promise<FilmEngine> | null = null;

/** Loads the engine and its spectral table once per page. */
function loadEngine(): Promise<FilmEngine> {
  engineLoading ??= (async () => {
    const { FilmEngine } = await import("./live-engine.ts");
    const spectra = await fetch("local/engine/hanatos2025.f16").then((response) =>
      response.arrayBuffer(),
    );
    return FilmEngine.load(fetch("local/engine/film_engine.wasm"), spectra);
  })();
  engineLoading.catch(() => (engineLoading = null));
  return engineLoading;
}

const fetchJson = <T>(url: string): Promise<T> =>
  fetch(url).then((response) => {
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json() as Promise<T>;
  });

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${url}`));
    image.src = url;
  });
}

/** Pixels of an image at its own size. */
function pixelsOf(image: HTMLImageElement): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

/** Wires one Live section: loads the engine, then re-renders on every control change. */
export async function startLive(section: HTMLElement) {
  const stockId = section.dataset.stock!;
  const find = <T extends Element>(selector: string) => section.querySelector<T>(selector)!;
  const status = find<HTMLElement>(".live-status");
  const start = find<HTMLButtonElement>(".live-start");
  const controls = find<HTMLElement>(".live-controls");
  const canvas = find<HTMLCanvasElement>(".live-canvas");
  const comparison = find<HTMLElement>(".live-compare");
  const originalView = find<HTMLImageElement>(".live-original");
  const photoSelect = find<HTMLSelectElement>(".live-photo");
  const ev = find<HTMLInputElement>(".live-ev");
  const evValue = find<HTMLOutputElement>(".live-ev-value");

  start.disabled = true;
  status.textContent = "Loading the engine…";
  status.hidden = false;
  try {
    const [engine, pairs] = await Promise.all([
      loadEngine(),
      fetchJson<Pairs>("examples/pairs.json"),
    ]);
    const pair = pairs[stockId];
    if (!pair) throw new Error("No film and paper recorded for this stock");
    const [film, paper] = await Promise.all([
      fetchJson<EngineStock>(`local/data/stocks/${pair.film}.json`),
      pair.paper ? fetchJson<EngineStock>(`local/data/stocks/${pair.paper}.json`) : null,
    ]);

    let source: ImageData | null = null;
    let isScheduled = false;
    // While the slider is dragged, render drafts from a coarse table; the full one on release.
    let isDragging = false;
    const context = canvas.getContext("2d")!;

    const draw = () => {
      isScheduled = false;
      if (!source) return;
      // The examples' source frames are Rec. 2020 with the sRGB curve (scripts/render-examples.py).
      engine.prepare(film, paper, Number(ev.value), { inputSpace: "rec2020", draft: isDragging });
      const frame = new ImageData(new Uint8ClampedArray(source.data), source.width, source.height);
      engine.render(frame.data);
      context.putImageData(frame, 0, 0);
    };
    // Slider events can arrive faster than a table builds: draw at most once per frame.
    const schedule = () => {
      if (isScheduled) return;
      isScheduled = true;
      requestAnimationFrame(draw);
    };

    const loadPhoto = async () => {
      const folder = `examples/${photoSelect.value}`;
      const [sourceImage, originalImage] = await Promise.all([
        loadImage(`${folder}/source.jpg`),
        loadImage(`${folder}/original.jpg`),
      ]);
      source = pixelsOf(sourceImage);
      originalView.src = originalImage.src;
      originalView.alt = `${photoSelect.selectedOptions[0].text}, original`;
      canvas.width = source.width;
      canvas.height = source.height;
      schedule();
    };

    photoSelect.addEventListener("change", () => void loadPhoto());
    ev.addEventListener("input", () => {
      isDragging = true;
      const value = Number(ev.value);
      evValue.textContent = `${value > 0 ? "+" : ""}${value.toFixed(1)} EV`;
      schedule();
    });
    ev.addEventListener("change", () => {
      isDragging = false;
      schedule();
    });

    await loadPhoto();
    start.hidden = true;
    status.hidden = true;
    controls.hidden = false;
    comparison.hidden = false;
  } catch (error) {
    console.error(error);
    status.textContent = "The live render could not start. Try reloading.";
    start.disabled = false;
  }
}
