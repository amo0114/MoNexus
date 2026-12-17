"""Generate optional local 640×480 WebPs for the current official preset covers.

Uses the same Pillow toolchain as export-product-presets.py. No network or
uploads. Run after changing src/data/productPresets.json. Unlisted images and
images that do not shrink remain on the original, as do desktop and detail.
"""
import argparse
from io import BytesIO
import json
from pathlib import Path
import re

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
MANIFEST = ROOT / "src/data/productPresets.json"
INDEX = ROOT / "src/data/storePresetThumbnails.json"
PRESET_ROOT = "/assets/presets/"
THUMB_ROOT = "assets/preset-thumbnails/640"
PATH = re.compile(r"/assets/presets/(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*/)?preset_[a-z0-9_]+\.webp")
DIMENSIONS = (640, 480)


def candidate(url: str) -> tuple[Path, Path]:
    if not PATH.fullmatch(url):
        raise ValueError(f"Non-canonical local preset: {url!r}")
    source = PUBLIC / url.removeprefix("/")
    target = PUBLIC / THUMB_ROOT / url.removeprefix(PRESET_ROOT)
    if not source.resolve().is_relative_to((PUBLIC / PRESET_ROOT.lstrip("/")).resolve()):
        raise ValueError("Source must stay in the presets directory")
    if not target.resolve().is_relative_to((PUBLIC / THUMB_ROOT).resolve()):
        raise ValueError("Output must stay in the local thumbnail directory")
    return source, target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify the saved index and files without writing")
    check = parser.parse_args().check
    manifest = json.loads(MANIFEST.read_text())
    urls = sorted({item[key] for item in manifest for key in ("url", "darkUrl") if item.get(key)})
    reference = json.loads(INDEX.read_text()) if check else {}
    if set(reference) - set(urls):
        raise ValueError("Index includes a URL not present in the current preset manifest")
    output = {}

    for url in urls:
        source, target = candidate(url)
        with Image.open(source) as image:
            width, height = image.size
            if check and url in reference:
                if reference[url] != width or width <= DIMENSIONS[0] or width * 3 != height * 4:
                    raise ValueError(f"Invalid source width for {url}")
                with Image.open(target) as small:
                    if small.format != "WEBP" or small.size != DIMENSIONS:
                        raise ValueError(f"Invalid thumbnail for {url}")
                if target.stat().st_size >= source.stat().st_size:
                    raise ValueError(f"Thumbnail does not save bytes for {url}")
                output[url] = width
            elif width > DIMENSIONS[0] and width * 3 == height * 4:
                data = BytesIO()
                image.resize(DIMENSIONS, Image.Resampling.LANCZOS).save(data, format="WEBP", quality=82, method=6)
                if data.tell() >= source.stat().st_size:
                    continue
                if check:
                    raise ValueError(f"Missing eligible thumbnail in index for {url}")
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data.getvalue())
                output[url] = width

    if not check:
        INDEX.write_text(json.dumps(output, indent=2, sort_keys=True) + "\n")
    if not output or (check and output != reference):
        raise ValueError("Thumbnail index is empty or does not match")
    print(f"{len(output)}/{len(urls)} current preset images have verified smaller candidates")


if __name__ == "__main__":
    main()
