import "./style.css";
import type { ExamplePhoto } from "./examples.ts";
import { stockDetail, tabsFor, type Tab } from "./stock-detail.ts";
import { stockGrid } from "./stock-grid.ts";
import { stockList } from "./stock-list.ts";
import type { Research, Stock, StockSummary } from "./types.ts";
import type { EngineParity } from "./live-view.ts";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
<aside class="sidebar">
  <a class="site-title" href="#/">Film spectral data</a>
  <input class="search" type="search" placeholder="Search stocks" aria-label="Search stocks">
  <details class="browse">
    <summary>Browse all stocks</summary>
    <nav class="stock-nav"></nav>
  </details>
</aside>
<main class="content"></main>`;
const search = app.querySelector<HTMLInputElement>(".search")!;
const nav = app.querySelector<HTMLElement>(".stock-nav")!;
const browse = app.querySelector<HTMLDetailsElement>(".browse")!;
// Matches the mobile breakpoint in style.css. On phones the list folds away so the stock shows first.
const phone = matchMedia("(max-width: 760px)");
const content = app.querySelector<HTMLElement>(".content")!;

// `vp dev` reads local/data, which adds what is not published: datasheet readings and the live engine.
// Production builds read the public catalogue only, and Vite drops the dev-only code below.
const IS_LOCAL = import.meta.env.DEV;
const DATA = IS_LOCAL ? "local/data" : "data";

const stocks: StockSummary[] = await fetch(`${DATA}/index.json`).then((response) =>
  response.json(),
);
// Example renders are optional: the site still works before scripts/render-examples.py has run.
const photos: ExamplePhoto[] = await fetch("examples/index.json")
  .then((response) => (response.ok ? response.json() : []))
  .catch(() => []);
// The live engine's measured accuracy; local only, and optional like the examples.
const parity: EngineParity | null = IS_LOCAL
  ? await fetch("local/engine/parity.json")
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
  : null;
const loaded = new Map<string, Stock>();
const loadedResearch = new Map<string, Research>();

/** The route is #/<stock-id> or #/<stock-id>/<tab>; a bare stock id opens the simulation profile. */
function route(): { id: string | null; tab: Tab } {
  const [id, tab] = decodeURIComponent(location.hash.replace(/^#\/?/, "")).split("/");
  const stock = stocks.find((candidate) => candidate.id === id);
  if (!stock) return { id: null, tab: "simulation" };
  const tabs = tabsFor(stock, photos);
  return { id, tab: tabs.includes(tab as Tab) ? (tab as Tab) : "simulation" };
}

function selectedId(): string | null {
  return route().id;
}

async function fetchJson<T>(cache: Map<string, T>, id: string, url: string): Promise<T> {
  const cached = cache.get(id);
  if (cached) return cached;
  const value: T = await fetch(url).then((response) => response.json());
  cache.set(id, value);
  return value;
}

function renderNav() {
  nav.innerHTML = stockList(stocks, search.value, selectedId());
}

/** Shows a message instead of leaving the previous page up when a render throws. */
async function showContent() {
  try {
    await renderContent();
  } catch (error) {
    console.error(error);
    content.innerHTML = `<p class="empty">This page could not be shown. Try reloading.</p>`;
  }
}

async function renderContent() {
  const { id, tab } = route();
  const requested = location.hash;
  if (!id) {
    content.innerHTML = welcome() + stockGrid(stocks, search.value, photos);
    document.title = "Film spectral data";
    return;
  }
  const stock = await fetchJson(loaded, id, `${DATA}/stocks/${id}.json`);
  const research = stock.hasResearch
    ? await fetchJson(loadedResearch, id, `${DATA}/research/${id}.json`)
    : null;
  // A newer click or tab change may have landed while this one loaded.
  if (location.hash !== requested) return;
  content.innerHTML = stockDetail(stock, stocks, photos, tab, research, parity);
  document.title = `${stock.name} · Film spectral data`;
}

function welcome(): string {
  const counts = (["spektrafilm", "Negs", "Fotufilm"] as const)
    .map((source) => `${stocks.filter((stock) => stock.source === source).length} from ${source}`)
    .join(", ");
  return `<header class="welcome">
  <h1>Film spectral data</h1>
  <p>Spectral sensitivity, characteristic curves and dye densities for ${stocks.length} film and paper stocks
  (${counts}). Each is shown below on the same photo. Pick one for its data and original datasheet.</p>
  <p class="muted">The profiles are licensed under CC BY-SA 4.0. Each stock page credits who made it.</p>
</header>`;
}

function syncBrowse() {
  browse.open = !phone.matches;
}

search.addEventListener("input", () => {
  renderNav();
  if (selectedId()) {
    if (phone.matches) browse.open = true;
  } else {
    void showContent();
  }
});
window.addEventListener("hashchange", () => {
  syncBrowse();
  renderNav();
  void showContent();
});
phone.addEventListener("change", syncBrowse);
if (IS_LOCAL)
  content.addEventListener("click", (event) => {
    const button = (event.target as Element).closest(".live-start");
    if (!button) return;
    const section = button.closest<HTMLElement>(".live")!;
    void import("./live-view.ts").then(({ startLive }) => startLive(section));
  });
// Before/after sliders: the range input moves the split between original and film.
content.addEventListener("input", (event) => {
  const range = event.target;
  if (!(range instanceof HTMLInputElement) || !range.matches(".compare-range")) return;
  range.closest<HTMLElement>(".compare")!.style.setProperty("--split", `${range.value}%`);
});
syncBrowse();
renderNav();
await showContent();
