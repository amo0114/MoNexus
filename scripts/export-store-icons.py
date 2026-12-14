"""Export versioned 3D category icons into public/assets/icons/<version>/.

Usage (full export or incremental pack upgrade):
  python3 scripts/export-store-icons.py --source <raw-png-dir> --version v1
  python3 scripts/export-store-icons.py --source <new-png-dir> --version v2 --base-manifest src/data/categoryIcons.json

Design invariants:
- Never overwrite an already-published version directory unless --force is given
  (nginx serves /assets/ with 1-year immutable Cache-Control).
- Default `--cutout transparent` removes the studio pastel circular backdrop
  and floor cast shadow via hue-aligned flood-fill + edge color unmixing so
  naked 3D icons float cleanly across all 4 MoNexus themes (light/dark/soft/ink)
  and inside colored active pills. Sources that already carry a transparent
  alpha channel are trimmed and normalized directly.
- `--cutout circle` preserves the fitted circular backdrop with an anti-aliased
  transparent outer edge.
- Writes 144px (mobile 44-48px @ 3x) and 64px (desktop 22-28px @ 2x) WebPs,
  src/data/categoryIcons.json (single source of truth for storefront + admin),
  and docs/assets/category-icons-<version>.json (sha256 provenance manifest).
"""
from __future__ import annotations

import argparse
from collections import deque
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageSequence

ROOT = Path(__file__).resolve().parents[1]
ICON_KEY_RE = re.compile(r"^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$")
VERSION_RE = re.compile(r"^v[0-9]+(?:\.[0-9]+)*$")

DEFAULT_LABELS: dict[str, str] = {
    "all": "全部",
    "network-node": "网络节点",
    "shared-account": "共享账号",
    "team-privilege": "团队特权",
    "recharge-card": "充值卡密",
    "invite-code": "邀请码",
    "ai-compute": "AI 算力",
    "cloud-service": "云服务",
    "dev-tools": "开发工具",
    "learning-docs": "学习资料",
    "gaming": "游戏娱乐",
    "membership": "会员权益",
    "api-quota": "API 额度",
    "design-assets": "设计素材",
    "general-box": "通用好物",
}

DEFAULT_ORDER = [
    "all",
    "network-node",
    "shared-account",
    "team-privilege",
    "recharge-card",
    "invite-code",
    "ai-compute",
    "cloud-service",
    "dev-tools",
    "learning-docs",
    "gaming",
    "membership",
    "api-quota",
    "design-assets",
    "general-box",
]

DEFAULT_ALIASES: dict[str, str] = {
    "network": "network-node",
    "user-round": "shared-account",
    "credit-card": "recharge-card",
    "file-text": "invite-code",
    "book": "learning-docs",
    "gamepad2": "gaming",
    "package": "general-box",
}

DEFAULT_CATEGORY_CODES: dict[str, str] = {
    "network-node": "network-node",
    "shared-account": "shared-account",
    "team-privilege": "team-privilege",
    "recharge-card": "recharge-card",
    "invite-code": "invite-code",
    "ai-compute": "ai-compute",
    "cloud-service": "cloud-service",
    "dev-tools": "dev-tools",
    "learning-docs": "learning-docs",
    "gaming": "gaming",
    "membership": "membership",
    "api-quota": "api-quota",
    "design-assets": "design-assets",
    "general-box": "general-box",
}

DEFAULT_UI_LABELS: dict[str, str] = {
    "checkin-calendar": "每日签到",
    "leaderboard-trophy": "积分排行",
    "empty-search": "暂无搜索结果",
    "empty-box": "空列表",
    "empty-login": "登录解锁",
    "empty-notifications": "消息通知",
    "empty-wallet": "充值钱包",
    "empty-support": "客服工单",
    "empty-review": "评价反馈",
    "empty-analytics": "经营数据",
    "invite-gift": "邀请有礼",
    "merchant-shop": "商家入驻",
    "empty-announcements": "暂无公告",
    "order-success": "兑换成功",
    "order-provisioning": "开通中",
    "order-refunded": "已退款",
    "status-forbidden": "无权访问",
    "recharge-success": "充值成功",
    "seller-platform": "平台自营",
    "seller-partner": "平台合作伙伴",
    "nexudot": "纽粒",
}

DEFAULT_UI_ORDER = [
    "checkin-calendar",
    "leaderboard-trophy",
    "empty-search",
    "empty-box",
    "empty-login",
    "empty-notifications",
    "empty-wallet",
    "empty-support",
    "empty-review",
    "empty-analytics",
    "invite-gift",
    "merchant-shop",
    "empty-announcements",
    "order-success",
    "order-provisioning",
    "order-refunded",
    "status-forbidden",
    "recharge-success",
    "seller-platform",
    "seller-partner",
    "nexudot",
]


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def has_native_transparency(im: Image.Image) -> bool:
    if "A" not in im.getbands():
        return False
    rgba = im.convert("RGBA")
    w, h = rgba.size
    corners = [rgba.getpixel(pt)[3] for pt in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))]
    return all(alpha < 16 for alpha in corners)


def center_trim_rgba(im: Image.Image, fill_ratio: float = 0.88) -> Image.Image:
    rgba = im.convert("RGBA")
    arr = np.asarray(rgba)
    fys, fxs = np.where(arr[:, :, 3] > 20)
    if len(fys) == 0:
        raise ValueError("Foreground mask is empty after transparency trim")
    min_x, max_x = int(fxs.min()), int(fxs.max())
    min_y, max_y = int(fys.min()), int(fys.max())
    bw, bh = max_x - min_x + 1, max_y - min_y + 1
    side = int(round(max(bw, bh) / fill_ratio))
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    crop = rgba.crop((min_x, min_y, max_x + 1, max_y + 1))
    sq.paste(crop, ((side - bw) // 2, (side - bh) // 2), crop)
    return sq


def cutout_transparent_subject(im: Image.Image) -> tuple[Image.Image, dict]:
    """Remove studio white + pastel circular backdrop & floor shadow while preserving highlights."""
    if has_native_transparency(im):
        trimmed = center_trim_rgba(im, fill_ratio=0.88)
        return trimmed, {"cutoutMode": "native-alpha"}

    rgb = np.asarray(im.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape

    non_white = np.any(rgb < 246.0, axis=2)
    ys, xs = np.where(non_white)
    if len(ys) == 0:
        raise ValueError("Source image is blank white")
    cy = (ys.min() + ys.max()) / 2.0
    cx = (xs.min() + xs.max()) / 2.0
    r_circle = min((xs.max() - xs.min()) / 2.0, (ys.max() - ys.min()) / 2.0)

    yy, xx = np.mgrid[0:h, 0:w]
    dist = np.hypot(xx - cx, yy - cy)

    # Fit smooth quadratic pastel surface C_bg(x, y) from the outer annulus of the backdrop circle
    # so both diagonal and radial gradients inside the disc are modeled accurately.
    ring_mask = (dist >= r_circle * 0.89) & (dist <= r_circle * 0.965)
    ring_rgb = rgb[ring_mask]
    med_bg = np.median(ring_rgb, axis=0)
    ring_dists = np.linalg.norm(ring_rgb - med_bg, axis=1)
    good = ring_dists < np.percentile(ring_dists, 82) + 8.0
    ry = yy[ring_mask][good] / h
    rx = xx[ring_mask][good] / w
    rc = ring_rgb[good]

    a_mat = np.stack([rx, ry, rx * rx, rx * ry, ry * ry, np.ones_like(rx)], axis=1)
    coeffs, _, _, _ = np.linalg.lstsq(a_mat, rc, rcond=None)
    xn = xx / w
    yn = yy / h
    bg_plane = (
        coeffs[0][None, None, :] * xn[:, :, None]
        + coeffs[1][None, None, :] * yn[:, :, None]
        + coeffs[2][None, None, :] * (xn * xn)[:, :, None]
        + coeffs[3][None, None, :] * (xn * yn)[:, :, None]
        + coeffs[4][None, None, :] * (yn * yn)[:, :, None]
        + coeffs[5][None, None, :]
    )

    diff_bg = np.linalg.norm(rgb - bg_plane, axis=2)
    bg_lum = bg_plane.mean(axis=2)
    px_lum = rgb.mean(axis=2)
    lum_ratio = px_lum / (bg_lum + 1e-6)

    # Zero-mean chromaticity alignment: cast shadows share the pastel hue vector, whereas
    # neutral white/silver highlights and contrasting clay colors do not.
    bg_vec = bg_plane - bg_lum[:, :, None]
    px_vec = rgb - px_lum[:, :, None]
    bg_vnorm = np.linalg.norm(bg_vec, axis=2) + 1e-6
    px_vnorm = np.linalg.norm(px_vec, axis=2) + 1e-6
    hue_cos = np.sum(bg_vec * px_vec, axis=2) / (bg_vnorm * px_vnorm)
    chroma_ratio = px_vnorm / bg_vnorm

    gx = np.abs(np.diff(rgb, axis=1, prepend=rgb[:, :1, :])).max(axis=2)
    gy = np.abs(np.diff(rgb, axis=0, prepend=rgb[:1, :, :])).max(axis=2)
    grad = np.maximum(gx, gy)

    is_outer = dist > r_circle * 0.985
    is_rim = (dist >= r_circle * 0.95) & (dist <= r_circle * 1.02)
    # Require flat gradient + tight hue alignment on the pastel disc so same-hue curved
    # metallic pins (ai-compute) and glowing rings (network-node) are never eaten.
    is_pastel = (diff_bg < 11.0) & (grad < 3.8) & (hue_cos > 0.986)
    # Soft outer fade-in of cast shadows (lum 0.85..1.02) bridges smoothly from is_pastel
    # into is_shadow with tight hue (>0.988) and chroma ([0.75, 1.38]) so mint clips
    # (chr=1.46), lavender metal pins (hue<=0.980), and bright cyan rings stay untouched.
    is_shadow_fade = (
        (lum_ratio >= 0.85)
        & (lum_ratio <= 1.02)
        & (hue_cos > 0.988)
        & (chroma_ratio >= 0.75)
        & (chroma_ratio <= 1.38)
        & (grad < 5.0)
    )
    # Cast shadow on the pastel disc: strictly darker than bg_plane (lum_ratio <= 0.94),
    # tightly hue-locked (hue_cos > 0.972), and smooth (grad < 8.5).
    is_shadow = (
        (lum_ratio >= 0.36)
        & (lum_ratio <= 0.94)
        & (hue_cos > 0.972)
        & (chroma_ratio >= 0.65)
        & (chroma_ratio <= 1.95)
        & (grad < 8.5)
    )
    # Soft outer glow halo (e.g. warm lightbulb aura on learning-docs): ultra-low gradient
    # (< 3.0) so crisp glowing rings (network-node) and white clouds stay untouched.
    min_ch = rgb.min(axis=2)
    max_ch = rgb.max(axis=2)
    chroma = max_ch - min_ch
    is_soft_glow = (
        (grad < 3.0)
        & (min_ch > 192.0)
        & (chroma >= 28.0)
        & (chroma < 58.0)
        & (diff_bg < 42.0)
        & (lum_ratio >= 0.93)
    )
    bg_cand = is_outer | is_rim | is_pastel | is_shadow_fade | is_shadow | is_soft_glow

    # 4-connected flood-fill from image border.
    bg_mask = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg_cand[y, x] and not bg_mask[y, x]:
                bg_mask[y, x] = True
                queue.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg_cand[y, x] and not bg_mask[y, x]:
                bg_mask[y, x] = True
                queue.append((y, x))

    while queue:
        y, x = queue.popleft()
        if y > 0 and bg_cand[y - 1, x] and not bg_mask[y - 1, x]:
            bg_mask[y - 1, x] = True
            queue.append((y - 1, x))
        if y + 1 < h and bg_cand[y + 1, x] and not bg_mask[y + 1, x]:
            bg_mask[y + 1, x] = True
            queue.append((y + 1, x))
        if x > 0 and bg_cand[y, x - 1] and not bg_mask[y, x - 1]:
            bg_mask[y, x - 1] = True
            queue.append((y, x - 1))
        if x + 1 < w and bg_cand[y, x + 1] and not bg_mask[y, x + 1]:
            bg_mask[y, x + 1] = True
            queue.append((y, x + 1))

    # Peel stubborn tight ground-contact shadows (up to 10px inward from current bg_mask)
    # restricted to the lower half (yn > 0.56) where floor shadows sit, plus a tight 2px
    # pastel fringe peel around the entire silhouette to remove anti-aliased backdrop halos.
    pastel_fringe_peel = (diff_bg < 16.0) & (hue_cos > 0.985)
    for _ in range(3):
        dilated = bg_mask.copy()
        dilated[1:, :] |= bg_mask[:-1, :]
        dilated[:-1, :] |= bg_mask[1:, :]
        dilated[:, 1:] |= bg_mask[:, :-1]
        dilated[:, :-1] |= bg_mask[:, 1:]
        add = dilated & (~bg_mask) & pastel_fringe_peel
        if not np.any(add):
            break
        bg_mask |= add

    deep_shadow_peel = (
        (yn > 0.62)
        & (lum_ratio >= 0.28)
        & (lum_ratio <= 0.90)
        & (hue_cos > 0.92)
        & (chroma_ratio >= 0.65)
        & (chroma_ratio <= 2.15)
        & (grad < 14.0)
    )
    for _ in range(22):
        dilated = bg_mask.copy()
        dilated[1:, :] |= bg_mask[:-1, :]
        dilated[:-1, :] |= bg_mask[1:, :]
        dilated[:, 1:] |= bg_mask[:, :-1]
        dilated[:, :-1] |= bg_mask[:, 1:]
        add = dilated & (~bg_mask) & deep_shadow_peel
        if not np.any(add):
            break
        bg_mask |= add

    # Punch enclosed backdrop openings (orbital ring gaps, wrench eyelet, palette thumbhole,
    # calendar ring holes, lanyard slot, tote handle gaps, key bow gap, 4-tile center gap)
    # including deeply shadowed holes. Component-level filters separate genuine openings
    # (either crisp unshadowed pastel >= 350px with min_diff < 4.0 & hue > 0.9994, or
    # flat shadowed backdrop >= 1000px with lum <= 0.92 & grad <= 2.0) from tiny same-hue
    # highlights on rings, clips, and avatar seams.
    inner_seed = (~bg_mask) & (
        ((diff_bg < 6.0) & (grad < 6.0) & (hue_cos > 0.995) & (chroma_ratio >= 0.85))
        | (
            (lum_ratio >= 0.36)
            & (lum_ratio <= 1.005)
            & (hue_cos > 0.9965)
            & (chroma_ratio >= 0.85)
            & (chroma_ratio <= 1.42)
            & (grad < 5.0)
        )
    )
    hole_cand = (~bg_mask) & (
        (lum_ratio >= 0.34)
        & (lum_ratio <= 1.005)
        & (hue_cos > 0.975)
        & (chroma_ratio >= 0.85)
        & (chroma_ratio <= 1.46)
    )
    visited = np.zeros((h, w), dtype=bool)
    hole_seeds: list[tuple[int, int]] = []
    ys_h, xs_h = np.where(inner_seed)
    for sy, sx in zip(ys_h.tolist(), xs_h.tolist()):
        if visited[sy, sx]:
            continue
        comp: list[tuple[int, int]] = []
        hq: deque[tuple[int, int]] = deque([(sy, sx)])
        visited[sy, sx] = True
        while hq:
            y, x = hq.popleft()
            comp.append((y, x))
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and inner_seed[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    hq.append((ny, nx))
        area = len(comp)
        if area < 220 or area > 35_000:
            continue
        c_ys = np.fromiter((p[0] for p in comp), dtype=np.int32)
        c_xs = np.fromiter((p[1] for p in comp), dtype=np.int32)
        min_d = float(diff_bg[c_ys, c_xs].min())
        med_hue = float(np.median(hue_cos[c_ys, c_xs]))
        med_chr = float(np.median(chroma_ratio[c_ys, c_xs]))
        med_lum = float(np.median(lum_ratio[c_ys, c_xs]))
        med_grad = float(np.median(grad[c_ys, c_xs]))
        is_unshadowed_hole = (
            min_d < 4.0
            and med_hue > 0.9994
            and 0.90 <= med_chr <= 1.15
            and med_lum <= 1.005
        )
        is_shadowed_hole = (
            area >= 1000
            and med_hue > 0.997
            and 0.85 <= med_chr <= 1.40
            and med_lum <= 0.92
            and med_grad <= 2.0
        )
        if is_unshadowed_hole or is_shadowed_hole:
            hole_seeds.extend(comp)

    if hole_seeds:
        hq = deque()
        for y, x in hole_seeds:
            if not bg_mask[y, x]:
                bg_mask[y, x] = True
                hq.append((y, x))
        while hq:
            y, x = hq.popleft()
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and hole_cand[ny, nx] and not bg_mask[ny, nx]:
                    bg_mask[ny, nx] = True
                    hq.append((ny, nx))

    # Drop tiny dust specs (< 250px) and detached faint rim/backdrop crescents (mean diff_bg < 28).
    fg_mask = ~bg_mask
    visited_fg = np.zeros((h, w), dtype=bool)
    ys_f, xs_f = np.where(fg_mask)
    for sy, sx in zip(ys_f.tolist(), xs_f.tolist()):
        if visited_fg[sy, sx]:
            continue
        comp = []
        fq: deque[tuple[int, int]] = deque([(sy, sx)])
        visited_fg[sy, sx] = True
        while fq:
            y, x = fq.popleft()
            comp.append((y, x))
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and fg_mask[ny, nx] and not visited_fg[ny, nx]:
                    visited_fg[ny, nx] = True
                    fq.append((ny, nx))
        if len(comp) < 250:
            for y, x in comp:
                bg_mask[y, x] = True
        elif len(comp) < 8000:
            c_ys = np.fromiter((p[0] for p in comp), dtype=np.int32)
            c_xs = np.fromiter((p[1] for p in comp), dtype=np.int32)
            if float(diff_bg[c_ys, c_xs].mean()) < 28.0:
                for y, x in comp:
                    bg_mask[y, x] = True

    fg_u8 = np.where(bg_mask, 0, 255).astype(np.uint8)
    eroded = Image.fromarray(fg_u8, mode="L").filter(ImageFilter.MinFilter(3))
    alpha_img = eroded.filter(ImageFilter.GaussianBlur(radius=1.1))
    alpha = np.asarray(alpha_img, dtype=np.float32) / 255.0

    out_rgb = rgb.copy()
    edge = (alpha > 0.05) & (alpha < 0.98)
    a_safe = np.maximum(alpha[edge], 0.20)[:, None]
    unmixed = (rgb[edge] - (1.0 - alpha[edge])[:, None] * bg_plane[edge]) / a_safe
    out_rgb[edge] = np.clip(unmixed, 0, 255)
    out_rgb[alpha <= 0.02] = 0

    rgba = np.dstack([out_rgb.astype(np.uint8), np.clip(alpha * 255.0, 0, 255).astype(np.uint8)])
    trimmed = center_trim_rgba(Image.fromarray(rgba, mode="RGBA"), fill_ratio=0.88)
    return trimmed, {"cutoutMode": "transparent", "detectedCircleRatio": round(2.0 * r_circle / w, 4)}


def cutout_circle_badge(im: Image.Image) -> tuple[Image.Image, dict]:
    """Preserve the fitted circular backdrop with a crisp anti-aliased transparent outer margin."""
    rgba = im.convert("RGBA")
    arr = np.asarray(rgba)
    non_white = (arr[:, :, 3] > 16) & np.any(arr[:, :, :3] < 246, axis=2)
    ys, xs = np.where(non_white)
    if len(ys) == 0:
        raise ValueError("Unable to detect non-white circular badge bounds")
    h, w = arr.shape[:2]
    cx = (xs.min() + xs.max()) / 2.0
    cy = (ys.min() + ys.max()) / 2.0
    radius = min((xs.max() - xs.min()) / 2.0, (ys.max() - ys.min()) / 2.0)
    safe_r = radius * 0.988
    cropped = rgba.crop((
        int(round(cx - safe_r)),
        int(round(cy - safe_r)),
        int(round(cx + safe_r)),
        int(round(cy + safe_r)),
    ))
    ss = 576
    circle_px = int(round(ss * 0.94))
    offset = (ss - circle_px) // 2
    resized = cropped.resize((circle_px, circle_px), Image.Resampling.LANCZOS)
    mask = Image.new("L", (circle_px, circle_px), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, circle_px - 1, circle_px - 1], fill=255)
    resized.putalpha(mask)
    canvas = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    canvas.paste(resized, (offset, offset), resized)
    return canvas, {"cutoutMode": "circle", "detectedCircleRatio": round(2.0 * radius / w, 4)}


def render_icon_variants(
    raw_path: Path,
    out_root: Path,
    url_prefix: str,
    version: str,
    key: str,
    cutout_mode: str,
    sizes: tuple[tuple[int, int], ...] = ((144, 90), (64, 88)),
) -> dict:
    im = Image.open(raw_path)
    w, h = im.size
    if cutout_mode == "circle":
        prepared, extra_meta = cutout_circle_badge(im)
    else:
        prepared, extra_meta = cutout_transparent_subject(im)

    assets: list[dict] = []
    urls: dict[int, str] = {}
    for side, quality in sizes:
        final = prepared.resize((side, side), Image.Resampling.LANCZOS)
        url = f"{url_prefix}/{version}/{side}/{key}.webp"
        dest = out_root / url.lstrip("/")
        dest.parent.mkdir(parents=True, exist_ok=True)
        final.save(dest, format="WEBP", quality=quality, method=6)

        check = Image.open(dest).convert("RGBA")
        corners = [check.getpixel(pt)[3] for pt in ((0, 0), (side - 1, 0), (0, side - 1), (side - 1, side - 1))]
        if any(alpha != 0 for alpha in corners):
            raise AssertionError(f"Non-transparent corners in {dest}: {corners}")

        raw_bytes = dest.read_bytes()
        urls[side] = url
        assets.append({
            "url": url,
            "width": side,
            "sha256": sha256_bytes(raw_bytes),
            "bytes": len(raw_bytes),
        })

    return {
        "key": key,
        "source": raw_path.name,
        "sourceSize": [w, h],
        **extra_meta,
        "sourceSha256": sha256_bytes(raw_path.read_bytes()),
        "urls": urls,
        "assets": assets,
    }


def copy_existing_variant(prev_url: str, url_prefix: str, new_version: str, side: int, key: str) -> dict:
    src = ROOT / "public" / prev_url.lstrip("/")
    if not src.exists():
        raise FileNotFoundError(f"Base manifest asset missing: {src}")
    url = f"{url_prefix}/{new_version}/{side}/{key}.webp"
    dest = ROOT / "public" / url.lstrip("/")
    dest.parent.mkdir(parents=True, exist_ok=True)
    if src.resolve() != dest.resolve():
        shutil.copy2(src, dest)
    raw_bytes = dest.read_bytes()
    return {
        "url": url,
        "width": side,
        "sha256": sha256_bytes(raw_bytes),
        "bytes": len(raw_bytes),
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export versioned MoNexus 3D icons.")
    parser.add_argument("--source", required=True, help="Directory of raw <key>.png or <key>.webp source icons.")
    parser.add_argument(
        "--source-64",
        help="Optional directory of simplified raw <key>.png/.webp icons used only for the small (64px) category variant.",
    )
    parser.add_argument(
        "--animated-source",
        help="Optional directory of pre-rendered Animated WebP pairs (<key>.webp at 192x192 and required <key>-96.webp at 96x96) for UI icons.",
    )
    parser.add_argument(
        "--kind",
        choices=["category", "ui"],
        default="category",
        help="Asset group: 'category' (storefront/admin categories) or 'ui' (checkin/leaderboard/empty-state icons).",
    )
    parser.add_argument("--version", default="v1", help="Target immutable version path (e.g. v1, v2).")
    parser.add_argument("--model", default="gpt-image-2.6", help="Generator model recorded in provenance metadata.")
    parser.add_argument(
        "--cutout",
        choices=["transparent", "circle"],
        default="transparent",
        help="Background mode: 'transparent' removes pastel circle backdrop (default); 'circle' keeps pastel disc.",
    )
    parser.add_argument(
        "--base-manifest",
        help="Optional previous manifest JSON to carry forward unchanged icons when adding/replacing a subset.",
    )
    parser.add_argument("--labels", help="Optional JSON file mapping icon keys to Chinese display labels.")
    parser.add_argument(
        "--force",
        action="store_true",
        help="Allow overwriting an existing version directory (never use for already-deployed immutable versions).",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    version = args.version.strip()
    if not VERSION_RE.fullmatch(version):
        raise ValueError(f"Invalid --version '{version}': expected pattern like v1 or v2.1")

    is_ui = args.kind == "ui"
    url_prefix = "/assets/ui-icons" if is_ui else "/assets/icons"
    sizes: tuple[tuple[int, int], ...] = ((192, 90), (96, 88)) if is_ui else ((144, 90), (64, 88))
    big_side, small_side = sizes[0][0], sizes[1][0]

    version_dir = ROOT / "public" / url_prefix.lstrip("/") / version
    if version_dir.exists() and any(version_dir.rglob("*.webp")) and not args.force:
        raise FileExistsError(
            f"Refusing to overwrite existing immutable icon version {version_dir}. "
            "Use a new --version (e.g. v2) or pass --force for unpublished local iterations."
        )

    source_dir = Path(args.source).expanduser().resolve()
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Source directory not found: {source_dir}")

    labels = dict(DEFAULT_UI_LABELS if is_ui else DEFAULT_LABELS)
    order = DEFAULT_UI_ORDER if is_ui else DEFAULT_ORDER
    if args.labels:
        custom_labels = json.loads(Path(args.labels).expanduser().read_text(encoding="utf-8"))
        if not isinstance(custom_labels, dict):
            raise ValueError("--labels JSON must be an object of key -> label")
        labels.update({str(k): str(v) for k, v in custom_labels.items()})

    base_icons: dict[str, dict] = {}
    aliases = dict(DEFAULT_ALIASES)
    defaults_by_code = dict(DEFAULT_CATEGORY_CODES)
    all_key = "all"
    if args.base_manifest:
        base_data = json.loads(Path(args.base_manifest).expanduser().read_text(encoding="utf-8"))
        if not is_ui:
            all_key = str(base_data.get("allKey", "all"))
            merged_aliases = dict(base_data.get("aliases", {}))
            merged_aliases.update(DEFAULT_ALIASES)
            aliases = merged_aliases
            merged_defaults = dict(base_data.get("defaultsByCategoryCode", {}))
            merged_defaults.update(DEFAULT_CATEGORY_CODES)
            defaults_by_code = merged_defaults
        for item in base_data.get("icons", []):
            base_icons[item["key"]] = item
            labels.setdefault(item["key"], item["label"])

    raw_files: dict[str, Path] = {}
    for candidate in sorted(source_dir.iterdir()):
        if not candidate.is_file() or candidate.suffix.lower() not in {".png", ".webp"}:
            continue
        key = candidate.stem
        if not ICON_KEY_RE.fullmatch(key):
            raise ValueError(f"Invalid icon filename '{candidate.name}': stem must match {ICON_KEY_RE.pattern}")
        raw_files[key] = candidate

    raw_small_files: dict[str, Path] = {}
    if args.source_64:
        if is_ui:
            raise ValueError("--source-64 is only supported for --kind category")
        source_small_dir = Path(args.source_64).expanduser().resolve()
        if not source_small_dir.is_dir():
            raise FileNotFoundError(f"Small-variant source directory not found: {source_small_dir}")
        for candidate in sorted(source_small_dir.iterdir()):
            if not candidate.is_file() or candidate.suffix.lower() not in {".png", ".webp"}:
                continue
            key = candidate.stem
            if not ICON_KEY_RE.fullmatch(key):
                raise ValueError(f"Invalid icon filename '{candidate.name}': stem must match {ICON_KEY_RE.pattern}")
            raw_small_files[key] = candidate

    raw_animated_files: dict[str, tuple[Path, Path]] = {}
    validated_animated_frames: dict[tuple[str, int], int] = {}
    if args.animated_source:
        if not is_ui:
            raise ValueError("--animated-source is only supported for --kind ui")
        anim_dir = Path(args.animated_source).expanduser().resolve()
        if not anim_dir.is_dir():
            raise FileNotFoundError(f"Animated source directory not found: {anim_dir}")
        small_only_stems: set[str] = set()
        for candidate in sorted(anim_dir.iterdir()):
            if not candidate.is_file() or candidate.suffix.lower() != ".webp":
                continue
            stem = candidate.stem
            if stem.endswith(f"-{small_side}"):
                base_stem = stem[: -(len(str(small_side)) + 1)]
                if not ICON_KEY_RE.fullmatch(base_stem):
                    raise ValueError(f"Invalid animated icon filename '{candidate.name}'")
                small_only_stems.add(base_stem)
                continue
            if not ICON_KEY_RE.fullmatch(stem):
                raise ValueError(f"Invalid animated icon filename '{candidate.name}'")
            small_candidate = anim_dir / f"{stem}-{small_side}.webp"
            if not small_candidate.is_file():
                raise FileNotFoundError(
                    f"Missing required {small_side}px animated WebP companion '{small_candidate.name}' for '{candidate.name}'"
                )
            raw_animated_files[stem] = (candidate, small_candidate)
        orphan_small = sorted(small_only_stems - set(raw_animated_files.keys()))
        if orphan_small:
            raise FileNotFoundError(
                f"Found -{small_side}.webp animated file(s) without matching {big_side}px '<key>.webp': {', '.join(orphan_small)}"
            )

    all_keys = sorted(
        set(base_icons.keys()) | set(raw_files.keys()) | set(raw_small_files.keys()),
        key=lambda k: (order.index(k) if k in order else len(order), k),
    )
    if not all_keys:
        raise ValueError(f"No .png or .webp icons found in {source_dir}")

    unknown_animated = sorted(set(raw_animated_files.keys()) - set(all_keys))
    if unknown_animated:
        raise ValueError(f"Animated WebP key(s) missing static source/base entry: {', '.join(unknown_animated)}")

    # Pre-validate all animated pairs before writing any files to public/.
    for key, (anim_big_src, anim_small_src) in raw_animated_files.items():
        for side, anim_src in ((big_side, anim_big_src), (small_side, anim_small_src)):
            with Image.open(anim_src) as anim_im:
                if not getattr(anim_im, "is_animated", False):
                    raise ValueError(f"Expected animated WebP for {anim_src}")
                if anim_im.size != (side, side):
                    raise ValueError(f"Animated WebP {anim_src} size {anim_im.size} != ({side}, {side})")
                for frame in ImageSequence.Iterator(anim_im):
                    rgba = frame.convert("RGBA")
                    corners = [rgba.getpixel(pt)[3] for pt in ((0, 0), (side - 1, 0), (0, side - 1), (side - 1, side - 1))]
                    if any(alpha != 0 for alpha in corners):
                        raise AssertionError(f"Non-transparent animated frame corners in {anim_src}: {corners}")
                validated_animated_frames[(key, side)] = anim_im.n_frames

    public_root = ROOT / "public"
    manifest_icons: list[dict] = []
    provenance_items: list[dict] = []
    total_bytes = 0

    for key in all_keys:
        if key in raw_files and key in raw_small_files:
            rendered_big = render_icon_variants(
                raw_files[key], public_root, url_prefix, version, key, args.cutout, (sizes[0],)
            )
            rendered_small = render_icon_variants(
                raw_small_files[key], public_root, url_prefix, version, key, args.cutout, (sizes[1],)
            )
            src_big = rendered_big["urls"][big_side]
            src_small = rendered_small["urls"][small_side]
            assets = [*rendered_big["assets"], *rendered_small["assets"]]
            provenance_items.append({
                "key": key,
                "label": labels.get(key, key),
                "model": args.model,
                "source": rendered_big["source"],
                "sourceSize": rendered_big["sourceSize"],
                "cutoutMode": rendered_big["cutoutMode"],
                **({"detectedCircleRatio": rendered_big["detectedCircleRatio"]} if "detectedCircleRatio" in rendered_big else {}),
                "sourceSha256": rendered_big["sourceSha256"],
                "source64": rendered_small["source"],
                "source64Size": rendered_small["sourceSize"],
                "source64CutoutMode": rendered_small["cutoutMode"],
                "source64Sha256": rendered_small["sourceSha256"],
                "assets": assets,
            })
        elif key in raw_files:
            rendered = render_icon_variants(raw_files[key], public_root, url_prefix, version, key, args.cutout, sizes)
            src_big = rendered["urls"][big_side]
            src_small = rendered["urls"][small_side]
            assets = rendered["assets"]
            provenance_items.append({
                "key": key,
                "label": labels.get(key, key),
                "model": args.model,
                "source": rendered["source"],
                "sourceSize": rendered["sourceSize"],
                "cutoutMode": rendered["cutoutMode"],
                **({"detectedCircleRatio": rendered["detectedCircleRatio"]} if "detectedCircleRatio" in rendered else {}),
                "sourceSha256": rendered["sourceSha256"],
                "assets": assets,
            })
        elif key in raw_small_files:
            if key not in base_icons:
                raise ValueError(f"--source-64 icon '{key}' has no 144px source or base manifest entry")
            prev = base_icons[key]
            big_key = f"src{big_side}"
            a_big = copy_existing_variant(prev[big_key], url_prefix, version, big_side, key)
            rendered_small = render_icon_variants(
                raw_small_files[key], public_root, url_prefix, version, key, args.cutout, (sizes[1],)
            )
            src_big = a_big["url"]
            src_small = rendered_small["urls"][small_side]
            assets = [a_big, *rendered_small["assets"]]
            provenance_items.append({
                "key": key,
                "label": labels.get(key, key),
                "carriedFrom": prev[big_key],
                "model64": args.model,
                "source64": rendered_small["source"],
                "source64Size": rendered_small["sourceSize"],
                "source64CutoutMode": rendered_small["cutoutMode"],
                "source64Sha256": rendered_small["sourceSha256"],
                "assets": assets,
            })
        else:
            prev = base_icons[key]
            big_key = f"src{big_side}"
            small_key = f"src{small_side}"
            a_big = copy_existing_variant(prev[big_key], url_prefix, version, big_side, key)
            a_small = copy_existing_variant(prev[small_key], url_prefix, version, small_side, key)
            src_big = a_big["url"]
            src_small = a_small["url"]
            assets = [a_big, a_small]
            provenance_items.append({
                "key": key,
                "label": labels.get(key, key),
                "carriedFrom": prev[big_key],
                "assets": assets,
            })

        total_bytes += sum(asset["bytes"] for asset in assets)
        if is_ui:
            entry: dict[str, object] = {
                "key": key,
                "label": labels.get(key, key),
                f"src{big_side}": src_big,
                f"src{small_side}": src_small,
            }
            if key in raw_animated_files:
                anim_big_src, anim_small_src = raw_animated_files[key]
                anim_assets: list[dict[str, object]] = []
                for side, anim_src in ((big_side, anim_big_src), (small_side, anim_small_src)):
                    n_frames = validated_animated_frames[(key, side)]
                    anim_url = f"{url_prefix}/{version}/animated/{side}/{key}.webp"
                    anim_dest = public_root / anim_url.lstrip("/")
                    anim_dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(anim_src, anim_dest)
                    anim_bytes = anim_dest.read_bytes()
                    total_bytes += len(anim_bytes)
                    entry[f"animatedSrc{side}"] = anim_url
                    anim_assets.append({
                        "url": anim_url,
                        "width": side,
                        "frames": n_frames,
                        "sha256": sha256_bytes(anim_bytes),
                        "bytes": len(anim_bytes),
                    })
                provenance_items[-1]["animatedAssets"] = anim_assets
            elif key in base_icons and base_icons[key].get(f"animatedSrc{big_side}"):
                for side in (big_side, small_side):
                    prev_anim_url = base_icons[key].get(f"animatedSrc{side}")
                    if not prev_anim_url:
                        continue
                    src_file = ROOT / "public" / str(prev_anim_url).lstrip("/")
                    anim_url = f"{url_prefix}/{version}/animated/{side}/{key}.webp"
                    anim_dest = public_root / anim_url.lstrip("/")
                    anim_dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src_file, anim_dest)
                    anim_bytes = anim_dest.read_bytes()
                    total_bytes += len(anim_bytes)
                    entry[f"animatedSrc{side}"] = anim_url
            manifest_icons.append(entry)
        else:
            manifest_icons.append({
                "key": key,
                "label": labels.get(key, key),
                "selectable": key != all_key,
                f"src{big_side}": src_big,
                f"src{small_side}": src_small,
            })

    if is_ui:
        frontend_manifest = {
            "version": version,
            "icons": manifest_icons,
        }
        provenance_manifest = {
            "version": version,
            "kind": "ui",
            "model": args.model,
            "cutoutMode": args.cutout,
            "icons": provenance_items,
        }
        write_json(ROOT / "src" / "data" / "uiIcons.json", frontend_manifest)
        write_json(ROOT / "docs" / "assets" / f"ui-icons-{version}.json", provenance_manifest)
    else:
        valid_keys = {item["key"] for item in manifest_icons}
        if all_key not in valid_keys:
            raise ValueError(f"allKey '{all_key}' is missing from exported icons: {sorted(valid_keys)}")
        aliases = {k: v for k, v in aliases.items() if v in valid_keys}
        defaults_by_code = {k: v for k, v in defaults_by_code.items() if v in valid_keys}
        frontend_manifest = {
            "version": version,
            "allKey": all_key,
            "icons": manifest_icons,
            "aliases": aliases,
            "defaultsByCategoryCode": defaults_by_code,
        }
        provenance_manifest = {
            "version": version,
            "kind": "category",
            "model": args.model,
            "cutoutMode": args.cutout,
            "icons": provenance_items,
        }
        write_json(ROOT / "src" / "data" / "categoryIcons.json", frontend_manifest)
        write_json(ROOT / "docs" / "assets" / f"category-icons-{version}.json", provenance_manifest)

    print(
        f"Exported {len(manifest_icons)} {args.kind} icons ({len(manifest_icons) * 2} WebPs, "
        f"{total_bytes:,} bytes total, cutout={args.cutout}) to public{url_prefix}/{version}/"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1)
