# Film spectral data

A small static website that shows the spectral data behind 89 film and paper stocks, with example photos rendered through each one and a link to the manufacturer's original datasheet.

For each stock it shows:

- **Simulation profile:** the profile's own curves in its native units. Spectral sensitivity is drawn the way datasheets draw it (peak at 0, top 3.5 log units). The layer response is dye amount per layer, which is not a densitometer reading. Spectral dye density shows each dye, plus the base and a mid-grey patch.
- **Examples:** four raw photos, original and film side by side.
- **Datasheet:** a link to the original PDF where one could be found (70 of 89).

## Local only

`vp dev` reads `local/data` instead of `public/data` and shows two things the published site does not. Both stay out of the public site and the repository (`local/` and `engine/` are gitignored) until their rights questions are settled; see `docs/licensing-handoff.md`.

- **Live render** on the Examples tab: this project's own film engine (`engine/`, Rust compiled to WebAssembly) renders the example photo in the browser, with an exposure slider and the engine's measured difference from the reference renders. Needs `vp run build-engine`.

Stocks with measured datasheet curves (Kodak Portra 400 and 160) also show, locally:

- **Original measurements:** the manufacturer's curves as read from its datasheet, in its own units (lux-seconds, Status M density), with the source, page and reading uncertainty.
- **Difference:** the datasheet against the profile read the same way, the residuals, the scores against rules frozen before the result was seen, and the verdict. Portra 400's verdict is inconclusive: the densitometer data does not reproduce Kodak's own base density, so the scores can't be trusted yet.

Routes are `#/<stock-id>` (the simulation profile) and `#/<stock-id>/simulation|examples`, plus `original|difference` locally.

## Where the data comes from

The profiles are the spektrafilm-format JSON files shipped with the [Negs](https://github.com/noahhaasis/negs) engine. Each stock page credits who made its profile:

| Source      | Stocks | Made by                                                             | Licence      |
| ----------- | ------ | ------------------------------------------------------------------- | ------------ |
| spektrafilm | 33     | Andrea Volpato, from manufacturer data                              | CC BY-SA 4.0 |
| Negs        | 27     | Noah Haasis, from manufacturer datasheets with spektrafilm's method | CC BY-SA 4.0 |
| Fotufilm    | 29     | MUAStudio Inc., converted for Negs                                  | CC BY-SA 4.0 |

The full licence texts are copied to `public/data/licenses/` by the export script.

Some values on the site are derived, not measured:

- **Spectral sensitivity:** profiles store it in spektrafilm's own relative units and extrapolate the tails, so the site shifts the peak to 0 and cuts the curve 3.5 log units below it. The shapes match the datasheets; the absolute numbers do not.
- **Base density:** the "Base density (derived)" fact is calculated from the profile's base spectrum with standard Status M (negatives) or Status A (slides and papers) densitometer responsivities. For Kodak Portra 800 it comes out about 0.1 below the datasheet. It is no longer added to the layer response curves, since those are dye amounts, not densitometer readings.
- **Exposure axis:** the layer response uses relative log exposure, not the datasheet's lux-seconds.

The datasheet measurements and comparisons are made in the Grain Bridge repository (`reference/datasheets/`), which owns the extraction, the Status M meter and the scoring. `data/research.json` lists which stocks have them, and the export script copies the measured CSVs and the newest report into `local/data` only. The site does no scoring of its own.

## Datasheets

The site never hosts datasheet PDFs. They are copyrighted by their manufacturers, so each stock links to a copy that is already online. Links are listed in `data/datasheets.json`, and the stock page names the host. About 30 point to the manufacturer (Kodak, Fujifilm, Ilford). The rest, mostly discontinued stocks, point to archives such as [125px.com](https://125px.com). For Negs-built stocks, the link is the document the profile was made from.

Every link was checked to return a PDF when it was added. Links can break when hosts move files.

## Example photos

| Photo            | Camera       | Source                                                                         | Licence      |
| ---------------- | ------------ | ------------------------------------------------------------------------------ | ------------ |
| River valley     | Pentax K-1   | [raw.pixls.us](https://raw.pixls.us/)                                          | CC0 1.0      |
| Fruit still life | Canon EOS RP | [raw.pixls.us](https://raw.pixls.us/)                                          | CC0 1.0      |
| Mallow flower    | Canon EOS R7 | [raw.pixls.us](https://raw.pixls.us/)                                          | CC0 1.0      |
| Summer portrait  | Sony (ARW)   | [fwolny on discuss.pixls.us](https://discuss.pixls.us/t/summer-portrait/14077) | CC BY-SA 4.0 |

Each raw is rendered through every stock by the Negs engine with spektrafilm's model and upstream-parity settings. With `--exposure locked` (the default) every stock is rendered at the EV Portra 400 meters for the photo, so stocks compare at one exposure. With `--exposure stock-auto` each stock meters on its own. `public/examples/index.json` records the mode and the EV of each render. The published renders are locked; at that shared exposure every stock's mean brightness is 0.71 to 1.08 times the original's, slides included. Paper stocks are shown printing Kodak Portra 400. The original is a neutral rendering of the same raw at Portra 400's exposure. The portrait is brightened by 1 EV (`exposureEV` in `data/examples.json`) because it is backlit.

The renders of the portrait keep its CC BY-SA 4.0 licence and must credit fwolny.

## Development

The project uses [Vite+](https://viteplus.dev) (`vp`) and pnpm. See `AGENTS.md` for the toolchain.

```sh
vp install        # install dependencies
vp dev            # local dev server
vp check          # format, lint and type-check
vp run build      # type-check and build into dist/
```

## Updating the data

Both scripts read from the Negs data folder. By default that is the copy pinned in the sibling `spektrafilm-c1-plugin` repository (`../spektrafilm-c1-plugin/vendor/negs`).

**Spectral data**: writes `public/data/` (the published catalogue) and `local/data/` plus `local/engine/` (local only), each through a staging folder, so a failed export leaves the previous data in place. Set `FSD_PLUGIN_DIR` if the Grain Bridge repository is not at `../spektrafilm-c1-plugin`.

```sh
vp run export-data
# or with another Negs data folder:
node scripts/export-profiles.mjs /path/to/negs/data
```

**Example photos**: writes `public/examples/`. It needs [uv](https://docs.astral.sh/uv/) and a built `spektrafilm-native` helper. It downloads the raws once into `examples-cache/` (gitignored), which is about 100 MB.

```sh
uv run scripts/render-examples.py
uv run scripts/render-examples.py --only kodak_portra_400 kodak_ektar_100   # redo a few stocks, merged into index.json (same --exposure as it)
uv run scripts/render-examples.py --exposure stock-auto                      # each stock meters on its own
uv run scripts/render-examples.py --helper PATH --data DIR                    # other engine paths
```

The render script writes helper diagnostics to `examples-cache/helper.log` and exits nonzero if any render failed.

To add a datasheet link, add an entry to `data/datasheets.json` and rerun `vp run export-data`. To change the example photos, edit `data/examples.json` and rerun the render script.

## Deploying

`wrangler.jsonc` serves `dist/` as static assets on Cloudflare Workers.

```sh
vp run build
npx wrangler deploy
```

## Project layout

```
data/
  datasheets.json        stock id -> datasheet URL and title (hand-edited)
  examples.json          example photos: raw URL, credit, licence, exposure
  research.json          stock id -> Grain Bridge datasheet measurements and reports (hand-edited, local only)
scripts/
  export-profiles.mjs    profiles -> public/data/
  render-examples.py     raws -> public/examples/ through the Negs engine
src/
  main.ts                loads the data, routes #/<stock-id>/<tab>
  stock-list.ts          sidebar grouped by kind, with search
  stock-detail.ts        stock page: tabs, simulation profile charts, credits
  original-view.ts       Original measurements tab
  difference-view.ts     Difference tab and the verdict text
  colors.ts              channel and dye colours shared by the charts
  line-chart.ts          small SVG line chart, no dependencies
  examples.ts            original and film side by side
  types.ts               shapes written by the export script
public/
  data/                  generated: index.json, stocks/<id>.json, licenses/ (licences and CHANGELOG.txt)
  examples/              generated: <photo>/original.jpg (sRGB), <photo>/source.jpg (Rec. 2020, the
                         live engine's input), <photo>/<stock>.jpg, index.json, pairs.json
local/                   gitignored, read by vp dev only
  data/                  the public data plus research/<id>.json and each stock's engine block
  engine/                film_engine.wasm, the spectral table, parity.json
engine/                  gitignored: the film engine's Rust source
```

## Licence and credits

- **Profiles and spectral data:** CC BY-SA 4.0. spektrafilm by Andrea Volpato, Negs by Noah Haasis, Fotufilm by MUAStudio Inc. Adapted for this site: values rounded to 5 significant digits, restructured into the site's JSON, and black-and-white stocks reduced to their default development time. Each stock file says so in its `changes` field, and `public/data/licenses/CHANGELOG.txt` (upstream's changelog plus ours) records it, as spektrafilm's licence asks.
- **Example renders:** CC0 for the raw.pixls.us photos; CC BY-SA 4.0 for the portrait by fwolny.
- **Datasheets:** © their manufacturers. They are linked, not hosted.
- **Site code:** MIT (`LICENSE`). The film engine (`engine/`, local only) is not published; its provenance is in `engine/SOURCES.md`.
