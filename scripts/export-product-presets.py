"""Export product/category covers as immutable 960×720 WebPs.

Usage:
  python3 scripts/export-product-presets.py --source <raw-dir> --version <new-version> --model gpt-image-2.6

For additional presets, pass --metadata with a JSON object mapping source
stems to {"label": "...", "description": "..."}. Pass --base-manifest with a
previous productPresets.json to copy WebPs for presets without a new source
PNG. Use --force for unpublished iterations only.
"""
from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import sys

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
SIZE = (960, 720)
MAX_BYTES = 120_000
VERSION_RE = re.compile(r"v[0-9]+(?:\.[0-9]+)*")
ID_RE = re.compile(r"[a-z0-9]+(?:_[a-z0-9]+)*")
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


def write_json(path: Path, payload: object) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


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


def read_base_presets(path: Path) -> dict[str, dict[str, str]]:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, list):
        raise ValueError("--base-manifest must be a productPresets.json array")
    presets = {}
    for entry in manifest:
        if not isinstance(entry, dict):
            raise ValueError("--base-manifest entries must be objects")
        if entry.get("style") == "tech-dark":
            continue
        if entry.get("style") != "3d-fresh" or not all(
            isinstance(entry.get(field), str) and entry[field].strip()
            for field in ("id", "label", "description", "url")
        ):
            raise ValueError(f"Invalid --base-manifest entry: {entry}")
        preset_id = entry["id"]
        if not ID_RE.fullmatch(preset_id) or preset_id in LEGACY_PRESETS or preset_id in presets:
            raise ValueError(f"Invalid, duplicate or reserved base preset ID: {preset_id}")
        if not re.fullmatch(rf"/assets/presets/{VERSION_RE.pattern}/preset_{preset_id}\.webp", entry["url"]):
            raise ValueError(f"Invalid base preset URL: {entry['url']}")
        presets[preset_id] = entry
    return presets


def read_base_cover(url: str) -> bytes:
    data = (ROOT / "public" / url.lstrip("/")).read_bytes()
    with Image.open(BytesIO(data)) as cover:
        if cover.format != "WEBP" or cover.size != SIZE or len(data) >= MAX_BYTES:
            raise ValueError(f"Base preset must be a {SIZE[0]}×{SIZE[1]} WebP below {MAX_BYTES} bytes: {url}")
    return data


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--dark-source", type=Path, help="Optional directory of matching Dark Mode 4:3 cover PNGs (<id>.png).")
    parser.add_argument("--version", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--base-manifest", type=Path)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if not VERSION_RE.fullmatch(args.version):
        raise ValueError(f"Invalid version: {args.version}")
    asset_root = ROOT / "public" / "assets" / "presets"
    destination = asset_root / args.version
    if destination.exists() and not args.force:
        raise FileExistsError(f"Refusing to overwrite immutable version {destination}. Choose a new --version.")

    presets = DEFAULT_PRESETS.copy()
    base_presets = read_base_presets(args.base_manifest) if args.base_manifest else {}
    for preset_id, entry in base_presets.items():
        presets.setdefault(preset_id, (entry["label"], entry["description"], entry.get("colorFamily")))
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
            presets[preset_id] = (info["label"], info["description"], info.get("colorFamily"))

    files = {}
    frontend = []
    provenance = []
    for preset_id, (label, description, color_family) in presets.items():
        source = args.source / f"{preset_id}.png"
        filename = f"preset_{preset_id}.webp"
        if not source.exists() and preset_id in base_presets:
            base_url = base_presets[preset_id]["url"]
            data = read_base_cover(base_url)
            origin = {"carriedFrom": base_url}
        else:
            data, source_size, source_sha = export_cover(source)
            origin = {"source": source.name, "sourceSize": source_size, "sourceSha256": source_sha}
        files[filename] = data
        url = f"/assets/presets/{args.version}/{filename}"

        dark_url: str | None = None
        dark_meta: dict[str, object] = {}
        if args.dark_source:
            dark_source = args.dark_source / f"{preset_id}.png"
            if dark_source.exists():
                dark_filename = f"preset_{preset_id}_dark.webp"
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
        elif preset_id in base_presets and isinstance(base_presets[preset_id].get("darkUrl"), str):
            base_dark_url = base_presets[preset_id]["darkUrl"]
            dark_filename = f"preset_{preset_id}_dark.webp"
            dark_data = read_base_cover(base_dark_url)
            files[dark_filename] = dark_data
            dark_url = f"/assets/presets/{args.version}/{dark_filename}"
            dark_meta = {
                "darkCarriedFrom": base_dark_url,
                "darkUrl": dark_url,
                "darkBytes": len(dark_data),
                "darkSha256": hashlib.sha256(dark_data).hexdigest(),
            }

        frontend_entry: dict[str, object] = {
            "id": preset_id,
            "label": label,
            "url": url,
            "description": description,
            "style": "3d-fresh",
        }
        if dark_url:
            frontend_entry["darkUrl"] = dark_url
        if color_family:
            frontend_entry["colorFamily"] = color_family
        frontend.append(frontend_entry)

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

    for preset_id, (label, description) in LEGACY_PRESETS.items():
        filename = f"preset_{preset_id}.webp"
        if not (asset_root / filename).is_file():
            raise FileNotFoundError(f"Legacy preset is missing: {filename}")
        frontend.append({
            "id": preset_id,
            "label": label,
            "url": f"/assets/presets/{filename}",
            "description": description,
            "style": "tech-dark",
        })

    destination.mkdir(parents=True, exist_ok=args.force)
    for filename, data in files.items():
        (destination / filename).write_bytes(data)
    write_json(ROOT / "src" / "data" / "productPresets.json", frontend)
    write_json(ROOT / "docs" / "assets" / f"product-presets-{args.version}.json", {
        "version": args.version,
        "model": args.model,
        "presets": provenance,
    })
    print(f"Exported {len(files)} presets ({sum(map(len, files.values())):,} bytes) to {destination}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1)
