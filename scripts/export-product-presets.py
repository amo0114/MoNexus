"""Export product/category covers as immutable 960×720 WebPs.

Usage:
  python3 scripts/export-product-presets.py --source <raw-dir> --version v2 --model gpt-image-2.6

For additional presets, pass --metadata with a JSON object mapping source
stems to {"label": "...", "description": "..."}. Include the full set of source
images in each version directory's export input. Use --force for unpublished
iterations only.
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
    "network_node": ("网络节点", "地球与发光轨道呈现全球专线"),
    "shared_account": ("共享账号", "双人头像与认证标记呈现团队合租"),
    "recharge_card": ("充值卡密", "预付卡与金币呈现礼品点卡"),
    "invite_code": ("邀请码", "火漆信封与入场券呈现邀请资格"),
    "api_quota": ("API 额度", "接口模块与分段额度条"),
    "learning_docs": ("学习资料", "展开的书本与灯泡呈现教程专栏"),
    "gaming": ("游戏娱乐", "游戏手柄与星芒呈现点券激活"),
    "design_assets": ("设计素材", "调色盘与画笔呈现创意资源"),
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if not VERSION_RE.fullmatch(args.version):
        raise ValueError(f"Invalid version: {args.version}")
    asset_root = ROOT / "public" / "assets" / "presets"
    destination = asset_root / args.version
    if destination.exists() and not args.force:
        raise FileExistsError(f"Refusing to overwrite immutable version {destination}. Choose a new --version.")

    presets = DEFAULT_PRESETS.copy()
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
            presets[preset_id] = (info["label"], info["description"])

    files = {}
    frontend = []
    provenance = []
    for preset_id, (label, description) in presets.items():
        source = args.source / f"{preset_id}.png"
        filename = f"preset_{preset_id}.webp"
        data, source_size, source_sha = export_cover(source)
        files[filename] = data
        url = f"/assets/presets/{args.version}/{filename}"
        frontend.append({"id": preset_id, "label": label, "url": url, "description": description, "style": "3d-fresh"})
        provenance.append({
            "id": preset_id,
            "source": source.name,
            "sourceSize": source_size,
            "sourceSha256": source_sha,
            "url": url,
            "width": SIZE[0],
            "height": SIZE[1],
            "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        })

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
