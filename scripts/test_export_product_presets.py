"""Unit tests for scripts/export-product-presets.py (P2-1, E01-E14).

All tests run strictly in temporary directories and never mutate repository
assets or manifests under public/assets/presets/, src/data/, or docs/assets/.
"""
from __future__ import annotations

import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPT_PATH = REPO_ROOT / "scripts" / "export-product-presets.py"


def load_exporter():
    spec = importlib.util.spec_from_file_location("export_product_presets", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_png(path: Path, size: tuple[int, int] = (960, 720), color: tuple[int, int, int] = (40, 120, 220)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path, format="PNG")


def make_webp(path: Path, size: tuple[int, int] = (960, 720), color: tuple[int, int, int] = (30, 80, 160)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path, format="WEBP", quality=80)


class ExportProductPresetsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load_exporter()
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _seed_workspace(self, include_manifest: bool = True, include_blueprint_assets: bool = True, include_v4_assets: bool = True) -> Path:
        repo_manifest = json.loads((REPO_ROOT / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        presets_root = self.tmp_root / "public" / "assets" / "presets"
        presets_root.mkdir(parents=True, exist_ok=True)
        (self.tmp_root / "docs" / "assets").mkdir(parents=True, exist_ok=True)
        (self.tmp_root / "src" / "data").mkdir(parents=True, exist_ok=True)

        for entry in repo_manifest:
            style = entry["style"]
            if style == "3d-fresh" and include_v4_assets:
                make_webp(self.tmp_root / "public" / entry["url"].lstrip("/"), (960, 720), (80, 150, 220))
                if entry.get("darkUrl"):
                    make_webp(self.tmp_root / "public" / entry["darkUrl"].lstrip("/"), (960, 720), (20, 30, 60))
            elif style == "tech-blueprint" and include_blueprint_assets:
                make_webp(self.tmp_root / "public" / entry["url"].lstrip("/"), (800, 600), (235, 240, 248))
                make_webp(self.tmp_root / "public" / entry["darkUrl"].lstrip("/"), (800, 600), (15, 22, 36))
            elif style == "tech-dark":
                make_webp(self.tmp_root / "public" / entry["url"].lstrip("/"), (960, 720), (12, 16, 28))

        if include_manifest:
            manifest_path = self.tmp_root / "src" / "data" / "productPresets.json"
            manifest_path.write_text(json.dumps(repo_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        return self.tmp_root

    def _seed_source_pngs(self, directory: Path, ids: list[str], color: tuple[int, int, int] = (90, 160, 210)) -> Path:
        directory.mkdir(parents=True, exist_ok=True)
        for preset_id in ids:
            make_png(directory / f"{preset_id}.png", (960, 720), color)
        return directory

    def test_E01_E02_reads_current_32_item_manifest_and_returns_only_14_fresh_base_presets(self) -> None:
        manifest_path = REPO_ROOT / "src" / "data" / "productPresets.json"
        entries = self.mod.read_manifest(manifest_path)
        self.assertEqual(len(entries), 32)
        base_presets = self.mod.read_base_presets(manifest_path)
        self.assertEqual(len(base_presets), 14)
        self.assertTrue(all(e["style"] == "3d-fresh" for e in base_presets.values()))
        self.assertNotIn("bp_network_node", base_presets)
        self.assertNotIn("ai_token", base_presets)

    def test_E03_E06_E14_export_without_base_manifest_preserves_blueprints_legacy_order_and_assets(self) -> None:
        self._seed_workspace()
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_light", list(self.mod.DEFAULT_PRESETS.keys()))
        bp_asset = self.tmp_root / "public" / "assets" / "presets" / "blueprint-v1" / "preset_bp_network_node.webp"
        bp_bytes_before = bp_asset.read_bytes()
        bp_prov = self.tmp_root / "docs" / "assets" / "product-presets-blueprint-v1.json"
        bp_prov.write_text('{"sentinel": true}\n', encoding="utf-8")

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            self.mod.main(["--source", str(src_dir), "--version", "v5", "--model", "test-model"])

        out = json.loads((self.tmp_root / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        self.assertEqual(len(out), 32)
        self.assertEqual([e["style"] for e in out[:14]], ["3d-fresh"] * 14)
        self.assertEqual([e["style"] for e in out[14:28]], ["tech-blueprint"] * 14)
        self.assertEqual([e["style"] for e in out[28:]], ["tech-dark"] * 4)
        self.assertEqual(out[0]["url"], "/assets/presets/v5/preset_network_node.webp")
        self.assertEqual(out[14]["id"], "bp_network_node")
        self.assertEqual(out[14]["darkUrl"], "/assets/presets/blueprint-v1/preset_bp_network_node_dark.webp")
        self.assertEqual(out[14]["colorFamily"], "azure-cyan")
        self.assertEqual(bp_asset.read_bytes(), bp_bytes_before)
        self.assertEqual(bp_prov.read_text(encoding="utf-8"), '{"sentinel": true}\n')

    def test_E04_old_3d_only_base_manifest_still_preserves_current_blueprints(self) -> None:
        self._seed_workspace()
        full_manifest = json.loads((self.tmp_root / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        old_3d_only = [e for e in full_manifest if e["style"] != "tech-blueprint"]
        old_manifest_path = self.tmp_root / "old-v3-manifest.json"
        old_manifest_path.write_text(json.dumps(old_3d_only, ensure_ascii=False, indent=2), encoding="utf-8")
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_partial", ["network_node"])

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            self.mod.main([
                "--source", str(src_dir),
                "--version", "v5",
                "--model", "test-model",
                "--base-manifest", str(old_manifest_path),
            ])

        out = json.loads((self.tmp_root / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        self.assertEqual(len(out), 32)
        self.assertEqual(sum(1 for e in out if e["style"] == "tech-blueprint"), 14)

    def test_E05_mixed_base_manifest_does_not_regenerate_non_target_styles(self) -> None:
        self._seed_workspace()
        base_manifest = self.tmp_root / "src" / "data" / "productPresets.json"
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_one", ["network_node"])

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            self.mod.main([
                "--source", str(src_dir),
                "--version", "v5",
                "--model", "test-model",
                "--base-manifest", str(base_manifest),
            ])

        v5_files = {p.name for p in (self.tmp_root / "public" / "assets" / "presets" / "v5").iterdir()}
        self.assertFalse(any(name.startswith("preset_bp_") for name in v5_files))
        self.assertFalse(any("ai_token" in name for name in v5_files))

    def test_E07_partial_dark_source_inherits_missing_dark_covers_from_base_manifest(self) -> None:
        self._seed_workspace()
        base_manifest = self.tmp_root / "src" / "data" / "productPresets.json"
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_light", ["network_node"])
        # Provide dark PNG for ONLY network_node; remaining 13 must inherit from v4 darkUrl.
        dark_dir = self._seed_source_pngs(self.tmp_root / "raw_dark", ["network_node"], (10, 15, 25))

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            self.mod.main([
                "--source", str(src_dir),
                "--dark-source", str(dark_dir),
                "--version", "v5",
                "--model", "test-model",
                "--base-manifest", str(base_manifest),
            ])

        out = json.loads((self.tmp_root / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        fresh = [e for e in out if e["style"] == "3d-fresh"]
        self.assertEqual(len(fresh), 14)
        self.assertTrue(all(e.get("darkUrl", "").startswith("/assets/presets/v5/preset_") for e in fresh))
        prov = json.loads((self.tmp_root / "docs" / "assets" / "product-presets-v5.json").read_text(encoding="utf-8"))
        by_id = {p["id"]: p for p in prov["presets"]}
        self.assertIn("darkSource", by_id["network_node"])
        self.assertIn("darkCarriedFrom", by_id["shared_account"])

    def test_E08_E09_E10_rejects_invalid_duplicates_unknown_styles_traversal_without_mutating_manifest(self) -> None:
        self._seed_workspace()
        manifest_path = self.tmp_root / "src" / "data" / "productPresets.json"
        original_bytes = manifest_path.read_bytes()
        valid_entries = json.loads(original_bytes.decode("utf-8"))

        bad_cases = [
            # Duplicate ID within manifest
            [*valid_entries, copy.deepcopy(valid_entries[0])],
            # Unknown style
            [{**valid_entries[0], "style": "neon-vapor"}],
            # Path traversal
            [{**valid_entries[0], "url": "/assets/presets/v4/../../secret.webp"}],
            # URL / ID mismatch
            [{**valid_entries[0], "url": "/assets/presets/v4/preset_other.webp"}],
            # Blueprint missing darkUrl
            [{k: v for k, v in valid_entries[14].items() if k != "darkUrl"}],
        ]

        for idx, payload in enumerate(bad_cases):
            bad_path = self.tmp_root / f"bad-{idx}.json"
            bad_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            with self.assertRaises(ValueError, msg=f"case {idx} should fail"):
                self.mod.read_manifest(bad_path)

        # Cross-style ID collision via --metadata must fail before touching frontend JSON.
        meta_path = self.tmp_root / "collision-meta.json"
        meta_path.write_text(
            json.dumps({"bp_network_node": {"label": "冲突", "description": "跨风格冲突"}}, ensure_ascii=False),
            encoding="utf-8",
        )
        src_dir = self._seed_source_pngs(
            self.tmp_root / "raw_collision",
            [*self.mod.DEFAULT_PRESETS.keys(), "bp_network_node"],
        )
        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with self.assertRaises(ValueError):
                self.mod.main([
                    "--source", str(src_dir),
                    "--version", "v5",
                    "--model", "test-model",
                    "--metadata", str(meta_path),
                ])

        self.assertEqual(manifest_path.read_bytes(), original_bytes)
        self.assertFalse((self.tmp_root / "public" / "assets" / "presets" / "v5").exists())

    def test_E11_E12_immutable_version_guard_and_force_override(self) -> None:
        self._seed_workspace()
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_v4", list(self.mod.DEFAULT_PRESETS.keys()))

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with self.assertRaises(FileExistsError):
                self.mod.main(["--source", str(src_dir), "--version", "v4", "--model", "test-model"])

            # --force succeeds in temp workspace for unpublished local iteration.
            self.mod.main(["--source", str(src_dir), "--version", "v4", "--model", "test-model", "--force"])

        out = json.loads((self.tmp_root / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        self.assertEqual(len(out), 32)

    def test_E13_legacy_tech_dark_covers_above_120kb_are_accepted(self) -> None:
        self._seed_workspace()
        # Copy real repository legacy tech-dark WebPs (two of which exceed 120,000 bytes).
        for legacy_id in self.mod.LEGACY_PRESETS:
            src_legacy = REPO_ROOT / "public" / "assets" / "presets" / f"preset_{legacy_id}.webp"
            dst_legacy = self.tmp_root / "public" / "assets" / "presets" / f"preset_{legacy_id}.webp"
            shutil.copy2(src_legacy, dst_legacy)

        src_dir = self._seed_source_pngs(self.tmp_root / "raw_legacy_check", list(self.mod.DEFAULT_PRESETS.keys()))
        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            self.mod.main(["--source", str(src_dir), "--version", "v5", "--model", "test-model"])

        out = json.loads((self.tmp_root / "src" / "data" / "productPresets.json").read_text(encoding="utf-8"))
        self.assertEqual(len(out), 32)

    def test_P2_03_rejects_light_and_dark_output_filename_collision_before_write(self) -> None:
        self._seed_workspace()
        base_manifest = self.tmp_root / "src" / "data" / "productPresets.json"
        original_bytes = base_manifest.read_bytes()
        meta_path = self.tmp_root / "dark-collision-meta.json"
        meta_path.write_text(
            json.dumps({"network_node_dark": {"label": "撞名", "description": "与暗色文件撞名"}}, ensure_ascii=False),
            encoding="utf-8",
        )
        src_dir = self._seed_source_pngs(
            self.tmp_root / "raw_dark_collision",
            [*self.mod.DEFAULT_PRESETS.keys(), "network_node_dark"],
        )

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with self.assertRaisesRegex(ValueError, "Output filename collision"):
                self.mod.main([
                    "--source", str(src_dir),
                    "--version", "v5",
                    "--model", "test-model",
                    "--base-manifest", str(base_manifest),
                    "--metadata", str(meta_path),
                ])

        self.assertEqual(base_manifest.read_bytes(), original_bytes)
        self.assertFalse((self.tmp_root / "public" / "assets" / "presets" / "v5").exists())

    def test_P2_04_preserves_custom_metadata_and_extension_fields_from_base_manifest(self) -> None:
        self._seed_workspace()
        manifest_path = self.tmp_root / "src" / "data" / "productPresets.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest[0]["label"] = "自定义网络节点"
        manifest[0]["extra"] = {"badge": "v4-custom"}
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        src_dir = self._seed_source_pngs(self.tmp_root / "raw_custom", ["network_node"])
        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            self.mod.main([
                "--source", str(src_dir),
                "--version", "v5",
                "--model", "test-model",
                "--base-manifest", str(manifest_path),
            ])

        out = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(out[0]["id"], "network_node")
        self.assertEqual(out[0]["label"], "自定义网络节点")
        self.assertEqual(out[0]["extra"], {"badge": "v4-custom"})
        self.assertEqual(out[0]["url"], "/assets/presets/v5/preset_network_node.webp")

    def test_P2_05_rolls_back_staged_dir_and_provenance_on_write_failure(self) -> None:
        self._seed_workspace()
        manifest_path = self.tmp_root / "src" / "data" / "productPresets.json"
        original_manifest = manifest_path.read_bytes()
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_fail", list(self.mod.DEFAULT_PRESETS.keys()))

        real_write_json = self.mod.write_json

        # 1) Fail when writing frontend manifest -> staged v5 dir and provenance must both roll back.
        def fail_on_frontend(path: Path, payload: object) -> None:
            if path.name == "productPresets.json":
                raise OSError("simulated disk full on frontend manifest")
            real_write_json(path, payload)

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with mock.patch.object(self.mod, "write_json", side_effect=fail_on_frontend):
                with self.assertRaises(OSError):
                    self.mod.main(["--source", str(src_dir), "--version", "v5", "--model", "test-model"])

        self.assertEqual(manifest_path.read_bytes(), original_manifest)
        self.assertFalse((self.tmp_root / "public" / "assets" / "presets" / "v5").exists())
        self.assertFalse((self.tmp_root / "docs" / "assets" / "product-presets-v5.json").exists())
        # No leftover hidden staging dirs
        leftovers = [p.name for p in (self.tmp_root / "public" / "assets" / "presets").iterdir() if p.name.startswith(".v5")]
        self.assertEqual(leftovers, [])

        # 2) Fail during --force overwrite of v4 -> original v4 assets & provenance are restored intact.
        v4_file = self.tmp_root / "public" / "assets" / "presets" / "v4" / "preset_network_node.webp"
        original_v4_bytes = v4_file.read_bytes()
        v4_prov = self.tmp_root / "docs" / "assets" / "product-presets-v4.json"
        v4_prov.write_text('{"original": true}\n', encoding="utf-8")

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with mock.patch.object(self.mod, "write_json", side_effect=fail_on_frontend):
                with self.assertRaises(OSError):
                    self.mod.main(["--source", str(src_dir), "--version", "v4", "--model", "test-model", "--force"])

        self.assertEqual(v4_file.read_bytes(), original_v4_bytes)
        self.assertEqual(v4_prov.read_text(encoding="utf-8"), '{"original": true}\n')
        self.assertEqual(manifest_path.read_bytes(), original_manifest)

    def test_P1_02_refuses_concurrent_version_overwrite_without_force(self) -> None:
        self._seed_workspace()
        manifest_path = self.tmp_root / "src" / "data" / "productPresets.json"
        original_manifest = manifest_path.read_bytes()
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_race", list(self.mod.DEFAULT_PRESETS.keys()))
        v5_dir = self.tmp_root / "public" / "assets" / "presets" / "v5"
        sentinel_file = v5_dir / "sentinel.txt"

        real_merge = self.mod.merge_frontend_presets

        def race_create_v5(*args, **kwargs):
            # Simulate another exporter creating v5 after initial check, before commit lock.
            v5_dir.mkdir(parents=True, exist_ok=True)
            sentinel_file.write_text("do-not-overwrite", encoding="utf-8")
            return real_merge(*args, **kwargs)

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with mock.patch.object(self.mod, "merge_frontend_presets", side_effect=race_create_v5):
                with self.assertRaises(FileExistsError):
                    self.mod.main(["--source", str(src_dir), "--version", "v5", "--model", "test-model"])

        self.assertEqual(sentinel_file.read_text(encoding="utf-8"), "do-not-overwrite")
        self.assertEqual(manifest_path.read_bytes(), original_manifest)
        leftovers = [p.name for p in (self.tmp_root / "public" / "assets" / "presets").iterdir() if p.name.startswith(".v5")]
        self.assertEqual(leftovers, [])

    def test_P2_02_read_prior_provenance_error_leaves_no_staging_directory(self) -> None:
        self._seed_workspace()
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_perm", list(self.mod.DEFAULT_PRESETS.keys()))
        v4_prov = self.tmp_root / "docs" / "assets" / "product-presets-v4.json"
        v4_prov.write_text('{"locked": true}\n', encoding="utf-8")

        real_read_bytes = Path.read_bytes

        def fail_on_prior_prov(path_self: Path) -> bytes:
            if path_self == v4_prov:
                raise PermissionError("simulated read permission denied")
            return real_read_bytes(path_self)

        with mock.patch.object(self.mod, "ROOT", self.tmp_root):
            with mock.patch.object(Path, "read_bytes", autospec=True, side_effect=fail_on_prior_prov):
                with self.assertRaises(PermissionError):
                    self.mod.main(["--source", str(src_dir), "--version", "v4", "--model", "test-model", "--force"])

        leftovers = [p.name for p in (self.tmp_root / "public" / "assets" / "presets").iterdir() if p.name.startswith(".v4")]
        self.assertEqual(leftovers, [])

    def test_P1_concurrent_processes_with_different_tmpdirs_preserve_all_three_artifacts(self) -> None:
        self._seed_workspace()
        src_dir = self._seed_source_pngs(self.tmp_root / "raw_two_proc", list(self.mod.DEFAULT_PRESETS.keys()))
        tmp_a = self.tmp_root / "tmp_a"
        tmp_b = self.tmp_root / "tmp_b"
        tmp_a.mkdir()
        tmp_b.mkdir()

        runner = (
            "import importlib.util, pathlib, sys;"
            "spec = importlib.util.spec_from_file_location('exp', sys.argv[1]);"
            "mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod);"
            "mod.ROOT = pathlib.Path(sys.argv[2]);"
            "mod.main(['--source', sys.argv[3], '--version', 'v5', '--model', 'test-model'])"
        )
        env_a = {**os.environ, "TMPDIR": str(tmp_a), "PYTHONDONTWRITEBYTECODE": "1"}
        env_b = {**os.environ, "TMPDIR": str(tmp_b), "PYTHONDONTWRITEBYTECODE": "1"}

        proc_a = subprocess.Popen(
            [sys.executable, "-B", "-c", runner, str(SCRIPT_PATH), str(self.tmp_root), str(src_dir)],
            env=env_a,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        proc_b = subprocess.Popen(
            [sys.executable, "-B", "-c", runner, str(SCRIPT_PATH), str(self.tmp_root), str(src_dir)],
            env=env_b,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        out_a, err_a = proc_a.communicate(timeout=30)
        out_b, err_b = proc_b.communicate(timeout=30)

        codes = sorted([proc_a.returncode, proc_b.returncode])
        self.assertEqual(codes, [0, 1], f"expected one winner and one FileExistsError loser: A=({proc_a.returncode},{err_a}) B=({proc_b.returncode},{err_b})")

        # All three outputs from the winning process must exist and remain completely consistent.
        v5_dir = self.tmp_root / "public" / "assets" / "presets" / "v5"
        v5_prov = self.tmp_root / "docs" / "assets" / "product-presets-v5.json"
        manifest_path = self.tmp_root / "src" / "data" / "productPresets.json"
        self.assertTrue(v5_dir.is_dir())
        self.assertEqual(len(list(v5_dir.glob("*.webp"))), 14)
        self.assertTrue(v5_prov.is_file(), "winning provenance file must not be unlinked by loser")
        prov_data = json.loads(v5_prov.read_text(encoding="utf-8"))
        self.assertEqual(prov_data["version"], "v5")
        self.assertEqual(len(prov_data["presets"]), 14)
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(len(manifest_data), 32)
        self.assertEqual(manifest_data[0]["url"], "/assets/presets/v5/preset_network_node.webp")
        # Zero leftover lock or staging artifacts in presets root.
        hidden = [p.name for p in (self.tmp_root / "public" / "assets" / "presets").iterdir() if p.name.startswith(".")]
        self.assertEqual(hidden, [])


if __name__ == "__main__":
    unittest.main()
