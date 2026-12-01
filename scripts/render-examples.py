# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pillow", "rawpy", "tifffile"]
# ///
"""Renders each example photo through every stock, for the side-by-side examples on stock pages.

Run: uv run scripts/render-examples.py [--helper PATH] [--data DIR] [--exposure locked|stock-auto] [--only STOCK_ID ...]
Reads data/examples.json, downloads the raws into examples-cache/ (gitignored), and writes
public/examples/<photo>/original.jpg (sRGB, for display), <photo>/source.jpg (the same frame in the
helper's Rec. 2020 with the sRGB curve, the input for the site's own engine), <photo>/<stock>.jpg and
public/examples/index.json.
Rendering uses the Negs engine helper with Film Bridge's settings (upstream spektrafilm parity).
Exposure: "locked" (default) renders every stock at the EV Portra 400 meters for the photo, so stocks
compare at one exposure; "stock-auto" meters each stock on its own. index.json records the mode and the
EV of every render. --only merges into the existing index.json and needs the same mode as it.
Helper diagnostics go to examples-cache/helper.log. Exits nonzero if any render failed.
Also writes pairs.json: the film and paper each stock was rendered with.
--no-grain --out DIR renders grain-free references (for measuring the site's own engine) into DIR instead.
Derived images keep the source photo's licence (CC BY-SA photos stay CC BY-SA).
"""

import argparse
import json
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import rawpy
import tifffile
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PLUGIN = ROOT.parent / "spektrafilm-c1-plugin"
CACHE = ROOT / "examples-cache"
OUT = ROOT / "public/examples"
WORKING_LONG_EDGE = 2400  # decoded input size: plenty for the output and quick to render
OUTPUT_LONG_EDGE = 1200
JPEG_QUALITY = 82
METERING_FILM, METERING_PAPER = "kodak_portra_400", "kodak_portra_endura"
EXPOSURE_MODES = ("locked", "stock-auto")


def start_helper(helper, data, log):
    process = subprocess.Popen([helper, "--data-dir", data], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=log, text=True)
    state = {"id": 0}

    def call(command):
        state["id"] += 1
        process.stdin.write(json.dumps({"id": state["id"], **command}) + "\n")
        process.stdin.flush()
        reply = json.loads(process.stdout.readline())
        if "error" in reply:
            raise RuntimeError(reply["error"])
        return reply["result"]

    return call, process


def film_bridge_params(defaults, is_slide, locked_ev=None, grain=True):
    """Film Bridge's settings (mac/Sources/FilmBridge/Look.swift), which match upstream spektrafilm.
    Without locked_ev the engine meters (auto exposure); with it, exposure is fixed at that EV."""
    overrides = {
        "io.input_interpretation": {"mode": "manual"},
        "io.input_color_space": "ProPhoto RGB",
        "io.input_cctf_decoding": True,
        "io.output_color_space": "sRGB",
        "io.output_cctf_encoding": True,
        "io.scan_film": is_slide,
        "workflow.route": "input > film > scan" if is_slide else "input > film > print > scan",
        "enlarger.print_exposure_compensation": False,
        "settings.spectral_boundary": "upstream",
        "settings.output_adaptation": "direct",
        "settings.use_enlarger_lut": False,
        "settings.use_scanner_lut": False,
        "settings.use_fast_stats": False,
        "camera.auto_exposure": locked_ev is None,
        "camera.auto_exposure_method": "center_weighted",
        "camera.exposure_compensation_ev": locked_ev or 0.0,
        "camera.film_format_mm": 36.0,
        "film_render.grain.active": grain,
    }
    params = json.loads(json.dumps(defaults))
    for path, value in overrides.items():
        *parents, leaf = path.split(".")
        node = params
        for name in parents:
            node = node[name]
        if leaf not in node:  # the helper silently ignores unknown fields, so fail loudly instead
            raise KeyError(f"helper params have no field {path}")
        node[leaf] = value
    return params


def prepare_input(photo):
    """Downloads the raw once and decodes it to a ProPhoto (gamma 1.8) 16-bit TIFF at the working size."""
    CACHE.mkdir(exist_ok=True)
    raw_path = CACHE / f"{photo['id']}.raw"
    tiff_path = CACHE / f"{photo['id']}.tif"
    if not raw_path.exists():
        print(f"downloading {photo['id']}", flush=True)
        request = urllib.request.Request(photo["rawUrl"], headers={"User-Agent": "film-spectral-data"})
        with urllib.request.urlopen(request) as response:
            raw_path.write_bytes(response.read())
    if not tiff_path.exists():
        with rawpy.imread(str(raw_path)) as raw:
            rgb = raw.postprocess(output_color=rawpy.ColorSpace.ProPhoto, gamma=(1.8, 16), output_bps=16,
                                  no_auto_bright=True, use_camera_wb=True).astype(np.float64)
        # Average whole blocks down to about the working size (box filter; plenty for 1200 px output).
        factor = max(1, round(max(rgb.shape[:2]) / WORKING_LONG_EDGE))
        h, w = (rgb.shape[0] // factor) * factor, (rgb.shape[1] // factor) * factor
        small = rgb[:h, :w].reshape(h // factor, factor, w // factor, factor, 3).mean(axis=(1, 3))
        tifffile.imwrite(tiff_path, np.round(small).astype(np.uint16))
    return tiff_path


def save_jpeg(call, reply, frame, path):
    rgba = np.frombuffer(frame.read_bytes(), dtype=np.uint8).reshape(reply["height"], reply["width"], 4)
    image = Image.fromarray(rgba[..., :3].copy())
    image.thumbnail((OUTPUT_LONG_EDGE, OUTPUT_LONG_EDGE), Image.LANCZOS)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, quality=JPEG_QUALITY, optimize=True, progressive=True)


# The helper's "original" frames are Rec. 2020 primaries with the sRGB transfer curve (it reports
# "Rec. 2020 (sRGB transfer)"), not sRGB. Both spaces have a D65 white, so linear Rec. 2020 goes to
# linear sRGB through XYZ with no adaptation (colour-science's Rec. 2020 matrix, IEC 61966-2-1's sRGB).
REC2020_TO_XYZ = np.array([[0.636958048301291, 0.144616903586208, 0.168880975164172],
                           [0.262700212011267, 0.677998071518871, 0.059301716469862],
                           [0.0, 0.028072693049087, 1.060985057710791]])
SRGB_TO_XYZ = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
REC2020_TO_SRGB = np.linalg.inv(SRGB_TO_XYZ) @ REC2020_TO_XYZ


def decode(encoded):
    return np.where(encoded <= 0.04045, encoded / 12.92, ((encoded + 0.055) / 1.055) ** 2.4)


def encode(linear):
    linear = np.clip(linear, 0, 1)
    encoded = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)
    return (encoded * 255 + 0.5).astype(np.uint8)


def exposed(rgba_rec2020, ev):
    """The helper's original frame brightened by ev stops in linear light, as Film Bridge shows it.
    Returns (sRGB for display, Rec. 2020 with the sRGB curve as the site's own engine reads it)."""
    linear = decode(rgba_rec2020[..., :3].astype(np.float64) / 255) * 2**ev
    return encode(linear @ REC2020_TO_SRGB.T), encode(linear)


def render_photo(call, scratch, photo, stocks, defaults, only, mode, out, grain, pairs):
    tiff = prepare_input(photo)
    frame = scratch / "frame.rgba"
    out_dir = out / photo["id"]
    # Per-photo brightness change on top of metering, like Film Bridge's exposure slider.
    adjustment = photo.get("exposureEV", 0.0)
    long_edge = max(Image.open(tiff).size)
    base = {"input": str(tiff), "limit_preview": True, "preview_path": str(frame),
            "interactive_scale": min(1.0, OUTPUT_LONG_EDGE / long_edge)}

    # The original at the exposure the film renders are metered to (Portra 400 as the reference).
    metering = call({"command": "render", **base, "film": METERING_FILM, "paper": METERING_PAPER,
                     "params": film_bridge_params(defaults, False)})
    ev = metering["film_histogram"]["ev"]
    reply = call({"command": "original", **base, "params": film_bridge_params(defaults, False)})
    rgba = np.frombuffer(frame.read_bytes(), dtype=np.uint8).reshape(reply["height"], reply["width"], 4)
    display, source = exposed(rgba, ev + adjustment)
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, pixels in (("original", display), ("source", source)):
        image = Image.fromarray(pixels)
        image.thumbnail((OUTPUT_LONG_EDGE, OUTPUT_LONG_EDGE), Image.LANCZOS)
        image.save(out_dir / f"{name}.jpg", quality=JPEG_QUALITY, optimize=True, progressive=True)

    rendered, failed = {}, []
    for stock in stocks.values():
        if only and stock["id"] not in only:
            continue
        film, paper = (METERING_FILM, stock["id"]) if stock["paper"] else (stock["id"], stock["target_print"])
        is_slide = stocks[film]["positive"]
        if paper is None:
            paper = next(s["id"] for s in stocks.values() if s["paper"] and not s["cine_print"] and not s["bw"])
        try:
            if mode == "stock-auto":  # meter with this film
                metered = call({"command": "render", **base, "film": film, "paper": paper,
                                "params": film_bridge_params(defaults, is_slide, grain=grain)})["film_histogram"]["ev"]
            else:  # the EV the original is shown at
                metered = ev
            stock_ev = metered + adjustment
            reply = call({"command": "render", **base, "film": film, "paper": paper,
                          "params": film_bridge_params(defaults, is_slide, stock_ev, grain)})
            save_jpeg(call, reply, frame, out_dir / f"{stock['id']}.jpg")
            pairs[stock["id"]] = {"film": film, "paper": None if is_slide else paper}
            rendered[stock["id"]] = round(stock_ev, 3)
        except RuntimeError as error:
            failed.append(f"{stock['id']}: {error}")
        print(f"{photo['id']} {len(rendered) + len(failed)}/{len(stocks)} {stock['id']}", flush=True)
    return rendered, failed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--helper", default=PLUGIN / "vendor/negs/target/release/spektrafilm-native")
    parser.add_argument("--data", default=PLUGIN / "vendor/negs/data")
    parser.add_argument("--exposure", choices=EXPOSURE_MODES, default="locked")
    parser.add_argument("--only", nargs="*", default=[], help="render only these stock ids")
    parser.add_argument("--no-grain", action="store_true", help="grain off, for references")
    parser.add_argument("--out", type=Path, default=OUT, help="output folder (default public/examples)")
    args = parser.parse_args()

    photos = json.loads((ROOT / "data/examples.json").read_text())
    index_path = args.out / "index.json"
    previous = {}
    if args.only and index_path.exists():
        previous = {photo["id"]: photo for photo in json.loads(index_path.read_text())}
        # Renders from before the mode was recorded were all metered per stock.
        modes = {photo.get("exposureMode", "stock-auto") for photo in previous.values()}
        if modes != {args.exposure}:
            sys.exit(f"index.json was rendered with exposure {modes}; rerun all stocks to switch to {args.exposure}")

    CACHE.mkdir(exist_ok=True)
    index, problems, pairs = [], [], {}
    with open(CACHE / "helper.log", "w") as log:
        call, process = start_helper(str(args.helper), str(args.data), log)
        try:
            catalog = call({"command": "catalog"})
            stocks = {s["id"]: s for s in catalog["profiles"]}
            with tempfile.TemporaryDirectory() as scratch:
                for photo in photos:
                    rendered, failed = render_photo(call, Path(scratch), photo, stocks, catalog["defaults"],
                                                    set(args.only), args.exposure, args.out, not args.no_grain, pairs)
                    problems += [f"{photo['id']} {line}" for line in failed]
                    # A partial run keeps every earlier render it did not redo, including ones that failed now.
                    # Renders from before EVs were recorded stay listed, without an EV.
                    earlier = previous.get(photo["id"], {})
                    evs = earlier.get("ev", {}) | rendered
                    stocks_shown = sorted(set(earlier.get("stocks", [])) | set(evs))
                    index.append({key: photo[key] for key in photo if key != "rawUrl"}
                                 | {"exposureMode": args.exposure, "ev": evs, "stocks": stocks_shown})
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                process.kill()
    temporary = index_path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(index, indent=1))
    temporary.replace(index_path)
    pairs_path = args.out / "pairs.json"
    previous_pairs = json.loads(pairs_path.read_text()) if args.only and pairs_path.exists() else {}
    pairs_path.write_text(json.dumps(previous_pairs | pairs, indent=1, sort_keys=True))
    print(f"wrote {index_path}; failures: {problems or 'none'}")
    if problems:
        sys.exit(1)


if __name__ == "__main__":
    main()
