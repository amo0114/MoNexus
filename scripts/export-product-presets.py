"""Export 3D fresh product/category covers as immutable 960×720 WebPs.

Usage:
  python3 scripts/export-product-presets.py --source <raw-dir> --version <new-version> --model gpt-image-2.6

After exporting, run scripts/export-store-preset-thumbnails.py to refresh optional
mobile candidates. The frontend keeps serving the original for unlisted images.

For additional presets, pass --metadata with a JSON object mapping source
stems to {"label": "...", "description": "..."}. Pass --base-manifest with a
previous productPresets.json to carry WebPs for presets without a new source
PNG. Existing non-target styles (`tech-blueprint` and `tech-dark`) in the
repository manifest are validated and preserved untouched. Use --force for
unpublished iterations only.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import copy
import fcntl
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
SIZE = (960, 720)
BLUEPRINT_SIZE = (800, 600)
MAX_BYTES = 120_000
VERSION_RE = re.compile(r"v[0-9]+(?:\.[0-9]+)*")
BLUEPRINT_VERSION_RE = re.compile(r"blueprint-v[0-9]+(?:\.[0-9]+)*")
ID_RE = re.compile(r"[a-z0-9]+(?:_[a-z0-9]+)*")
ALLOWED_STYLES = ("3d-fresh", "tech-blueprint", "tech-dark")
DEFAULT_PRESETS = {
    "network_node": ("网络节点", "地球与中继卫星微缩场景呈现全球专线", "azure-cyan"),
    "shared_account": ("共享账号", "双人头像与认证通行卡片呈现团队合租", "cobalt-lavender"),
    "recharge_card": ("充值卡密", "预付卡、金币堆与礼结呈现礼品点卡", "emerald-gold"),
    "invite_code": ("邀请码", "火漆信封、二维码与金钥匙呈现邀请资格", "cobalt-lavender"),
    "api_quota": ("API 额度", "接口终端与能量燃料槽呈现调用额度", "violet-indigo"),
    "learning_docs": ("学习资料", "珊瑚书本、灵感灯泡与笔记呈现教程专栏", "coral-warm"),
    "gaming": ("游戏娱乐", "游戏手柄、金币与骰子呈现点券激活", "berry-violet"),
    "design_assets": ("设计素材", "调色盘、色卡与几何体呈现创意资源", "berry-violet"),
    "team_privilege": ("团队特权", "翡翠绿金边票券与金钥匙呈现团队特权", "emerald-gold"),
    "general_box": ("通用好物", "珊瑚橙购物袋与礼盒呈现精选数字商品", "coral-warm"),
    "ai_compute": ("AI 算力", "立体智算芯片与能量电池呈现 AI 算力", "violet-indigo"),
    "cloud_service": ("云服务", "白云、服务器机架与云容器呈现部署服务", "azure-cyan"),
    "membership": ("会员权益", "翡翠金冠、丝带与黑金卡呈现会员尊享权益", "emerald-gold"),
    "dev_toolbox": ("开发工具", "立体扳手、齿轮与代码卡片呈现效率资源", "azure-cyan"),
}
LEGACY_PRESETS = {
    "ai_token": ("AI 算力与模型", "AI 模型调用与算力抽象科技背景"),
    "cloud_license": ("云原生与架构", "云原生部署与软件架构概念背景"),
    "membership_pass": ("数字会员与权益", "数字会员与社群权益概念背景"),
    "dev_tools": ("开发者与工具箱", "开发者代码与工具箱概念背景"),
}


@contextmanager
def export_lock(asset_root: Path):
    asset_root.mkdir(parents=True, exist_ok=True)
    # Lock the shared presets directory descriptor directly: leaves zero lock
    # files in the repository and works across processes regardless of TMPDIR.
    dir_fd = os.open(asset_root, os.O_RDONLY)
    try:
        fcntl.flock(dir_fd, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(dir_fd, fcntl.LOCK_UN)
    finally:
        os.close(dir_fd)


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(serialized)
        os.replace(tmp_path, path)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise


def resolve_preset_asset_path(url: str) -> Path:
    if not isinstance(url, str) or not url.startswith("/assets/presets/") or ".." in url.split("/"):
        raise ValueError(f"Invalid preset asset URL: {url}")
    presets_root = (ROOT / "public" / "assets" / "presets").resolve()
    candidate = (ROOT / "public" / url.lstrip("/")).resolve()
    try:
        candidate.relative_to(presets_root)
    except ValueError as exc:
        raise ValueError(f"Preset asset path escapes presets directory: {url}") from exc
    return candidate


def validate_manifest_entry(entry: object) -> str:
    if not isinstance(entry, dict):
        raise ValueError("Manifest entries must be objects")
    style = entry.get("style")
    if style not in ALLOWED_STYLES:
        raise ValueError(f"Invalid preset style in manifest entry: {entry}")
    if not all(
        isinstance(entry.get(field), str) and entry[field].strip()
        for field in ("id", "label", "description", "url")
    ):
        raise ValueError(f"Invalid manifest entry fields: {entry}")
    preset_id = entry["id"]
    if not ID_RE.fullmatch(preset_id):
        raise ValueError(f"Invalid preset ID: {preset_id}")
    url = entry["url"]
    dark_url = entry.get("darkUrl")

    if style == "3d-fresh":
        if preset_id in LEGACY_PRESETS:
            raise ValueError(f"Reserved legacy ID used in 3d-fresh preset: {preset_id}")
        if not re.fullmatch(rf"/assets/presets/{VERSION_RE.pattern}/preset_{re.escape(preset_id)}\.webp", url):
            raise ValueError(f"Invalid 3d-fresh preset URL: {url}")
        if dark_url is not None:
            if not isinstance(dark_url, str) or not re.fullmatch(
                rf"/assets/presets/{VERSION_RE.pattern}/preset_{re.escape(preset_id)}_dark\.webp",
                dark_url,
            ):
                raise ValueError(f"Invalid 3d-fresh darkUrl: {dark_url}")
    elif style == "tech-blueprint":
        if preset_id in LEGACY_PRESETS:
            raise ValueError(f"Reserved legacy ID used in tech-blueprint preset: {preset_id}")
        if not re.fullmatch(rf"/assets/presets/{BLUEPRINT_VERSION_RE.pattern}/preset_{re.escape(preset_id)}\.webp", url):
            raise ValueError(f"Invalid tech-blueprint preset URL: {url}")
        if not isinstance(dark_url, str) or not re.fullmatch(
            rf"/assets/presets/{BLUEPRINT_VERSION_RE.pattern}/preset_{re.escape(preset_id)}_dark\.webp",
            dark_url,
        ):
            raise ValueError(f"Invalid tech-blueprint darkUrl: {dark_url}")
    elif style == "tech-dark":
        if preset_id not in LEGACY_PRESETS:
            raise ValueError(f"Unknown legacy tech-dark preset ID: {preset_id}")
        expected_url = f"/assets/presets/preset_{preset_id}.webp"
        if url != expected_url:
            raise ValueError(f"Invalid tech-dark preset URL: {url}")
        if dark_url is not None:
            raise ValueError(f"Unexpected darkUrl on tech-dark preset: {preset_id}")

    return style


def read_manifest(path: Path) -> list[dict[str, object]]:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, list):
        raise ValueError(f"Manifest must be a productPresets.json array: {path}")
    seen_ids: set[str] = set()
    validated: list[dict[str, object]] = []
    for entry in manifest:
        validate_manifest_entry(entry)
        preset_id = entry["id"]
        if preset_id in seen_ids:
            raise ValueError(f"Duplicate preset ID in manifest: {preset_id}")
        seen_ids.add(preset_id)
        validated.append(copy.deepcopy(entry))
    return validated


def read_base_presets(path: Path) -> dict[str, dict[str, object]]:
    entries = read_manifest(path)
    return {
        str(entry["id"]): entry
        for entry in entries
        if entry["style"] == "3d-fresh"
    }


def export_cover(path: Path) -> tuple[bytes, tuple[int, int], str]:
    source = path.read_bytes()
    with Image.open(BytesIO(source)) as original:
        cover = ImageOps.fit(ImageOps.exif_transpose(original).convert("RGB"), SIZE, Image.Resampling.LANCZOS)
        for quality in range(92, 39, -4):
            output = BytesIO()
            cover.save(output, format="WEBP", quality=quality, method=6)
            if output.tell() < MAX_BYTES:
                return output.getvalue(), original.size, hashlib.sha256(source).hexdigest()
    raise ValueError(f"{path.name} could not be encoded below {MAX_BYTES} bytes")


def read_base_cover(url: str) -> bytes:
    data = resolve_preset_asset_path(url).read_bytes()
    with Image.open(BytesIO(data)) as cover:
        if cover.format != "WEBP" or cover.size != SIZE or len(data) >= MAX_BYTES:
            raise ValueError(f"Base preset must be a {SIZE[0]}×{SIZE[1]} WebP below {MAX_BYTES} bytes: {url}")
    return data


def validate_blueprint_entry_assets(entry: dict[str, object]) -> None:
    for field in ("url", "darkUrl"):
        url = str(entry[field])
        data = resolve_preset_asset_path(url).read_bytes()
        with Image.open(BytesIO(data)) as cover:
            if cover.format != "WEBP" or cover.size != BLUEPRINT_SIZE or len(data) >= MAX_BYTES:
                raise ValueError(
                    f"Blueprint preset must be a {BLUEPRINT_SIZE[0]}×{BLUEPRINT_SIZE[1]} WebP below {MAX_BYTES} bytes: {url}"
                )


def validate_legacy_entry_asset(entry: dict[str, object]) -> None:
    url = str(entry["url"])
    data = resolve_preset_asset_path(url).read_bytes()
    with Image.open(BytesIO(data)) as cover:
        if cover.format != "WEBP":
            raise ValueError(f"Legacy preset must be a valid WebP: {url}")


def collect_preserved_entries(
    current_manifest_entries: list[dict[str, object]],
    base_manifest_entries: list[dict[str, object]],
    asset_root: Path,
) -> list[dict[str, object]]:
    preserved_by_style: dict[str, list[dict[str, object]]] = {
        "tech-blueprint": [],
        "tech-dark": [],
    }
    seen_ids: set[str] = set()

    for source_entries in (current_manifest_entries, base_manifest_entries):
        for entry in source_entries:
            style = str(entry["style"])
            if style not in preserved_by_style:
                continue
            preset_id = str(entry["id"])
            if preset_id in seen_ids:
                continue
            seen_ids.add(preset_id)
            preserved_by_style[style].append(copy.deepcopy(entry))

    for preset_id, (label, description) in LEGACY_PRESETS.items():
        if preset_id in seen_ids:
            continue
        filename = f"preset_{preset_id}.webp"
        if not (asset_root / filename).is_file():
            raise FileNotFoundError(f"Legacy preset is missing: {filename}")
        seen_ids.add(preset_id)
        preserved_by_style["tech-dark"].append({
            "id": preset_id,
            "label": label,
            "url": f"/assets/presets/{filename}",
            "description": description,
            "style": "tech-dark",
        })

    for entry in preserved_by_style["tech-blueprint"]:
        validate_blueprint_entry_assets(entry)
    for entry in preserved_by_style["tech-dark"]:
        validate_legacy_entry_asset(entry)

    return [*preserved_by_style["tech-blueprint"], *preserved_by_style["tech-dark"]]


def merge_frontend_presets(
    generated_fresh: list[dict[str, object]],
    preserved_entries: list[dict[str, object]],
) -> list[dict[str, object]]:
    blueprints = [copy.deepcopy(e) for e in preserved_entries if e.get("style") == "tech-blueprint"]
    legacy = [copy.deepcopy(e) for e in preserved_entries if e.get("style") == "tech-dark"]
    for entry in preserved_entries:
        if entry.get("style") not in ("tech-blueprint", "tech-dark"):
            raise ValueError(f"Unexpected preserved preset style: {entry}")

    merged = [*generated_fresh, *blueprints, *legacy]
    seen_ids: set[str] = set()
    for entry in merged:
        preset_id = str(entry["id"])
        if preset_id in seen_ids:
            raise ValueError(f"Cross-style duplicate preset ID: {preset_id}")
        seen_ids.add(preset_id)
    return merged


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--dark-source", type=Path, help="Optional directory of matching Dark Mode 4:3 cover PNGs (<id>.png).")
    parser.add_argument("--version", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--base-manifest", type=Path)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)

    if not VERSION_RE.fullmatch(args.version):
        raise ValueError(f"Invalid version: {args.version}")
    asset_root = ROOT / "public" / "assets" / "presets"
    destination = asset_root / args.version
    if destination.exists() and not args.force:
        raise FileExistsError(f"Refusing to overwrite immutable version {destination}. Choose a new --version.")

    frontend_manifest_path = ROOT / "src" / "data" / "productPresets.json"
    current_manifest_entries = read_manifest(frontend_manifest_path) if frontend_manifest_path.is_file() else []
    base_manifest_entries = read_manifest(args.base_manifest) if args.base_manifest else []

    presets = DEFAULT_PRESETS.copy()
    base_presets = {
        str(entry["id"]): entry
        for entry in base_manifest_entries
        if entry["style"] == "3d-fresh"
    }
    for preset_id, entry in base_presets.items():
        presets[preset_id] = (
            str(entry["label"]),
            str(entry["description"]),
            str(entry["colorFamily"]) if isinstance(entry.get("colorFamily"), str) else None,
        )
    if args.metadata:
        metadata = json.loads(args.metadata.read_text(encoding="utf-8"))
        if not isinstance(metadata, dict):
            raise ValueError("--metadata must be a JSON object keyed by preset ID")
        for preset_id, info in metadata.items():
            if not ID_RE.fullmatch(preset_id) or preset_id in LEGACY_PRESETS:
                raise ValueError(f"Invalid or reserved preset ID: {preset_id}")
            if not isinstance(info, dict) or not all(
                isinstance(info.get(field), str) and info[field].strip()
                for field in ("label", "description")
            ):
                raise ValueError(f"Preset {preset_id} requires a label and description")
            existing_color = presets.get(preset_id, (None, None, None))[2]
            color_family = info["colorFamily"] if "colorFamily" in info else existing_color
            presets[preset_id] = (info["label"], info["description"], color_family)

    preserved_entries = collect_preserved_entries(current_manifest_entries, base_manifest_entries, asset_root)

    files: dict[str, bytes] = {}
    generated_fresh: list[dict[str, object]] = []
    provenance: list[dict[str, object]] = []
    for preset_id, (label, description, color_family) in presets.items():
        source = args.source / f"{preset_id}.png"
        filename = f"preset_{preset_id}.webp"
        if filename in files:
            raise ValueError(f"Output filename collision: {filename}")
        if not source.exists() and preset_id in base_presets:
            base_url = str(base_presets[preset_id]["url"])
            data = read_base_cover(base_url)
            origin: dict[str, object] = {"carriedFrom": base_url}
        else:
            data, source_size, source_sha = export_cover(source)
            origin = {"source": source.name, "sourceSize": source_size, "sourceSha256": source_sha}
        files[filename] = data
        url = f"/assets/presets/{args.version}/{filename}"

        dark_url: str | None = None
        dark_meta: dict[str, object] = {}
        dark_source = (args.dark_source / f"{preset_id}.png") if args.dark_source else None
        base_dark_url = base_presets.get(preset_id, {}).get("darkUrl")
        if dark_source is not None and dark_source.exists():
            dark_filename = f"preset_{preset_id}_dark.webp"
            if dark_filename in files:
                raise ValueError(f"Output filename collision: {dark_filename}")
            dark_data, dark_size, dark_sha = export_cover(dark_source)
            files[dark_filename] = dark_data
            dark_url = f"/assets/presets/{args.version}/{dark_filename}"
            dark_meta = {
                "darkSource": dark_source.name,
                "darkSourceSize": dark_size,
                "darkSourceSha256": dark_sha,
                "darkUrl": dark_url,
                "darkBytes": len(dark_data),
                "darkSha256": hashlib.sha256(dark_data).hexdigest(),
            }
        elif isinstance(base_dark_url, str) and base_dark_url.strip():
            dark_filename = f"preset_{preset_id}_dark.webp"
            if dark_filename in files:
                raise ValueError(f"Output filename collision: {dark_filename}")
            dark_data = read_base_cover(base_dark_url)
            files[dark_filename] = dark_data
            dark_url = f"/assets/presets/{args.version}/{dark_filename}"
            dark_meta = {
                "darkCarriedFrom": base_dark_url,
                "darkUrl": dark_url,
                "darkBytes": len(dark_data),
                "darkSha256": hashlib.sha256(dark_data).hexdigest(),
            }

        frontend_entry: dict[str, object] = (
            copy.deepcopy(base_presets[preset_id]) if preset_id in base_presets else {}
        )
        frontend_entry.update({
            "id": preset_id,
            "label": label,
            "url": url,
            "description": description,
            "style": "3d-fresh",
        })
        if dark_url:
            frontend_entry["darkUrl"] = dark_url
        else:
            frontend_entry.pop("darkUrl", None)
        if color_family:
            frontend_entry["colorFamily"] = color_family
        else:
            frontend_entry.pop("colorFamily", None)
        generated_fresh.append(frontend_entry)

        prov_entry: dict[str, object] = {
            "id": preset_id,
            **({"colorFamily": color_family} if color_family else {}),
            **origin,
            "url": url,
            "width": SIZE[0],
            "height": SIZE[1],
            "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            **dark_meta,
        }
        provenance.append(prov_entry)

    frontend = merge_frontend_presets(generated_fresh, preserved_entries)

    asset_root.mkdir(parents=True, exist_ok=True)
    prov_path = ROOT / "docs" / "assets" / f"product-presets-{args.version}.json"

    with export_lock(asset_root):
        if destination.exists() and not args.force:
            raise FileExistsError(
                f"Refusing to overwrite immutable version {destination}. Choose a new --version."
            )

        prior_prov_bytes = prov_path.read_bytes() if prov_path.is_file() else None
        staging_dir = Path(tempfile.mkdtemp(prefix=f".{args.version}.staging.", dir=asset_root))
        backup_dir: Path | None = None
        destination_committed = False
        prov_written = False

        try:
            for filename, data in files.items():
                (staging_dir / filename).write_bytes(data)

            write_json(prov_path, {
                "version": args.version,
                "model": args.model,
                "presets": provenance,
            })
            prov_written = True

            if destination.exists():
                if not args.force:
                    raise FileExistsError(
                        f"Refusing to overwrite immutable version {destination}. Choose a new --version."
                    )
                backup_dir = Path(tempfile.mkdtemp(prefix=f".{args.version}.backup.", dir=asset_root))
                backup_dir.rmdir()
                os.replace(destination, backup_dir)

            os.replace(staging_dir, destination)
            destination_committed = True

            write_json(frontend_manifest_path, frontend)
        except BaseException:
            if destination_committed and destination.exists():
                shutil.rmtree(destination, ignore_errors=True)
            if backup_dir is not None and backup_dir.exists() and not destination.exists():
                os.replace(backup_dir, destination)
            if staging_dir.exists():
                shutil.rmtree(staging_dir, ignore_errors=True)
            if prov_written:
                if prior_prov_bytes is None:
                    prov_path.unlink(missing_ok=True)
                else:
                    prov_path.write_bytes(prior_prov_bytes)
            raise
        else:
            if backup_dir is not None and backup_dir.exists():
                shutil.rmtree(backup_dir, ignore_errors=True)

    print(f"Exported {len(files)} presets ({sum(map(len, files.values())):,} bytes) to {destination}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1)
