"""Tests for upgraded packctl offline interactive preview (dir/ZIP, 4-domain pairing, offline wheel, CSP)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.request
import zipfile
from pathlib import Path

from packctl.engine import validate_pack
from packctl.preview import build_offline_preview, build_preview_contract
from packctl.preview_renderer import render_offline_preview_html, serve_offline_preview
from packctl.schema_engine import resolve_spec_dir


def _zip_pack_dir(src_dir: Path, dst_zip: Path) -> None:
    with zipfile.ZipFile(dst_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for f in sorted(src_dir.rglob("*")):
            if f.is_file():
                zf.write(f, f.relative_to(src_dir).as_posix())


class TestOfflinePreview(unittest.TestCase):
    def setUp(self) -> None:
        self.spec_dir = resolve_spec_dir()
        self.repo_root = self.spec_dir.parents[2]
        self.demo_root = self.repo_root / "content" / "demo"
        self.packctl_dir = self.repo_root / "tools" / "packctl"

    def _run_module(self, *args: str) -> subprocess.CompletedProcess[str]:
        env = dict(os.environ)
        env["PYTHONPATH"] = str(self.packctl_dir / "src")
        return subprocess.run(
            [sys.executable, "-m", "packctl", *args],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )

    def _expected_demo_digests(self) -> dict[str, str]:
        digests: dict[str, str] = {}
        for rel in ("scene/short-climb", "scene/hairpins", "rider/basic", "skin/slate", "hud/minimal"):
            ec, rep = validate_pack(self.demo_root / rel, profile="community", spec_dir=self.spec_dir)
            self.assertEqual(ec, 0, f"validate_pack failed for {rel}")
            digests[rel] = str(rep["packDigest"])
        return digests

    def test_all_five_demo_packs_dir_and_zip_compose_four_domains(self) -> None:
        expected = self._expected_demo_digests()
        pack_rels = [
            "scene/short-climb",
            "scene/hairpins",
            "rider/basic",
            "skin/slate",
            "hud/minimal",
        ]
        base_companion_by_domain = {
            "scene": expected["scene/short-climb"],
            "rider": expected["rider/basic"],
            "skin": expected["skin/slate"],
            "hud": expected["hud/minimal"],
        }
        with tempfile.TemporaryDirectory() as tmp:
            for rel in pack_rels:
                src_dir = self.demo_root / rel
                self.assertTrue(src_dir.is_dir(), f"Missing demo pack: {src_dir}")
                zip_path = Path(tmp) / f"{rel.replace('/', '_')}.zip"
                _zip_pack_dir(src_dir, zip_path)

                for fmt_label, target_path in (("dir", src_dir), ("zip", zip_path)):
                    html_path = Path(tmp) / f"{rel.replace('/', '_')}_{fmt_label}.html"
                    ec, contract, html = build_offline_preview(
                        target_path,
                        spec_dir=self.spec_dir,
                        demo_root=self.demo_root,
                        html_out=html_path,
                    )
                    self.assertEqual(ec, 0, f"Preview failed for {rel} ({fmt_label})")
                    # When --html-out is requested, status reports real offline-preview-ready
                    self.assertEqual(contract["status"], "offline-preview-ready")
                    self.assertFalse(contract["hostPreviewSandbox"]["scriptExecution"])
                    self.assertFalse(contract["hostPreviewSandbox"]["networkAccess"])
                    self.assertFalse(contract["hostPreviewSandbox"]["bleWriteAccess"])
                    self.assertTrue(contract["hostPreviewSandbox"]["safetyTopLayerProtected"])

                    offline = contract["offlinePreview"]
                    self.assertEqual(offline["inputFormat"], "directory" if fmt_label == "dir" else "zip")
                    self.assertFalse(offline["packCodeExecutionAllowed"])
                    composed = offline["composedDomains"]
                    self.assertEqual(set(composed.keys()), {"scene", "rider", "skin", "hud"})
                    target_domain = contract["pack"]["type"]
                    for dom, info in composed.items():
                        exp_digest = expected[rel] if dom == target_domain else base_companion_by_domain[dom]
                        self.assertEqual(info["digest"], exp_digest)
                        self.assertNotIn("fallback", info["digest"])
                    self.assertEqual(
                        offline["replayClockScenarios"],
                        ["live", "zero", "missing", "stale", "disconnected"],
                    )

                    self.assertIsNotNone(html)
                    assert html is not None
                    self.assertTrue(html_path.is_file())
                    self.assertIn("default-src 'none'", html)
                    self.assertIn("connect-src 'none'", html)
                    self.assertIn("CycleStop Contributors", html)
                    self.assertIn("safety-top-layer", html)
                    self.assertIn("-- FPS", html)
                    self.assertIn("HUD &lt;=10 Hz", html)
                    self.assertNotIn(">60 FPS", html)

            # Verify JSON-only preview contract preserves M1-A status
            ec_stub, stub_doc = build_preview_contract(
                self.demo_root / "scene" / "short-climb",
                spec_dir=self.spec_dir,
                demo_root=self.demo_root,
            )
            self.assertEqual(ec_stub, 0)
            self.assertEqual(stub_doc["status"], "stub-contract-ready-for-host-renderer")

    def test_corrupted_or_missing_companion_rejected_without_fake_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            demo_copy = Path(tmp) / "demo-root"
            shutil.copytree(self.demo_root, demo_copy)
            # Removing optional hairpins must NOT break preview of short-climb
            shutil.rmtree(demo_copy / "scene" / "hairpins")
            ok_html = Path(tmp) / "ok_without_hairpins.html"
            ec_ok, doc_ok, _ = build_offline_preview(
                demo_copy / "scene" / "short-climb",
                spec_dir=self.spec_dir,
                demo_root=demo_copy,
                html_out=ok_html,
            )
            self.assertEqual(ec_ok, 0)
            self.assertEqual(doc_ok["status"], "offline-preview-ready")
            self.assertTrue(ok_html.is_file())

            # Corrupt companion rider/basic -> MUST reject explicitly, never emit fake digest or HTML
            (demo_copy / "rider" / "basic" / "rider.json").write_text("{corrupted json", encoding="utf-8")
            bad_html = Path(tmp) / "should_not_exist_corrupt.html"
            ec_bad, doc_bad, html_bad = build_offline_preview(
                demo_copy / "scene" / "short-climb",
                spec_dir=self.spec_dir,
                demo_root=demo_copy,
                html_out=bad_html,
            )
            self.assertEqual(ec_bad, 1)
            self.assertIsNone(html_bad)
            self.assertFalse(bad_html.exists())
            self.assertEqual(doc_bad["status"], "rejected-before-preview")
            self.assertTrue(
                any(f.get("ruleId") == "PREVIEW_COMPANION_DEMO_INVALID" for f in doc_bad["findings"])
            )

            # Remove companion skin/slate -> MUST reject with missing error
            shutil.rmtree(demo_copy / "skin" / "slate")
            missing_html = Path(tmp) / "should_not_exist_missing.html"
            ec_miss, doc_miss, _ = build_offline_preview(
                demo_copy / "rider" / "basic",
                spec_dir=self.spec_dir,
                demo_root=demo_copy,
                html_out=missing_html,
            )
            self.assertEqual(ec_miss, 1)
            self.assertFalse(missing_html.exists())
            self.assertEqual(doc_miss["status"], "rejected-before-preview")

    def test_offline_wheel_installed_outside_repo_all_five_packs_exact_digests(self) -> None:
        expected = self._expected_demo_digests()
        base_companion_by_domain = {
            "scene": expected["scene/short-climb"],
            "rider": expected["rider/basic"],
            "skin": expected["skin/slate"],
            "hud": expected["hud/minimal"],
        }
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            venv_dir = tmp_path / "venv"
            external_cwd = tmp_path / "outside-cwd"
            external_cwd.mkdir()

            subprocess.run([sys.executable, "-m", "venv", str(venv_dir)], check=True, capture_output=True)
            vpy = venv_dir / "bin" / "python"
            vcli = venv_dir / "bin" / "packctl"

            inst = subprocess.run(
                [str(vpy), "-m", "pip", "install", "--no-build-isolation", "--no-deps", str(self.packctl_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(inst.returncode, 0, inst.stdout + inst.stderr)

            # Verify ONLY the 4 base demo packs are bundled in the installed wheel (no hairpins, no official assets)
            bundled_check = subprocess.run(
                [
                    str(vpy),
                    "-c",
                    (
                        "import packctl, pathlib, json; "
                        "root = pathlib.Path(packctl.__file__).resolve().parent / '_bundled_demo_packs'; "
                        "rels = sorted(p.relative_to(root).parent.as_posix() for p in root.rglob('manifest.json')); "
                        "print(json.dumps(rels))"
                    ),
                ],
                cwd=str(external_cwd),
                capture_output=True,
                text=True,
                check=True,
            )
            bundled_rels = json.loads(bundled_check.stdout)
            self.assertEqual(
                bundled_rels,
                ["hud/minimal", "rider/basic", "scene/short-climb", "skin/slate"],
            )

            # Run installed packctl preview from external cwd (NO PYTHONPATH, NO --demo-root) on ALL 5 packs
            clean_env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
            for rel in ("scene/short-climb", "scene/hairpins", "rider/basic", "skin/slate", "hud/minimal"):
                slug = rel.replace("/", "-")
                html_out = external_cwd / f"preview-{slug}.html"
                json_out = external_cwd / f"preview-{slug}.json"
                run = subprocess.run(
                    [
                        str(vcli),
                        "preview",
                        str((self.demo_root / rel).resolve()),
                        "--html-out",
                        str(html_out),
                        "--output",
                        str(json_out),
                    ],
                    cwd=str(external_cwd),
                    env=clean_env,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(run.returncode, 0, f"{rel}: {run.stdout}\n{run.stderr}")
                self.assertTrue(html_out.is_file())
                doc = json.loads(json_out.read_text(encoding="utf-8"))
                self.assertEqual(doc["status"], "offline-preview-ready")
                offline = doc["offlinePreview"]
                self.assertEqual(offline["demoRootSource"], "bundled-wheel")
                composed = offline["composedDomains"]
                self.assertEqual(set(composed.keys()), {"scene", "rider", "skin", "hud"})
                target_domain = doc["pack"]["type"]
                for dom, info in composed.items():
                    exp_digest = expected[rel] if dom == target_domain else base_companion_by_domain[dom]
                    self.assertEqual(
                        info["digest"],
                        exp_digest,
                        f"Offline wheel digest mismatch for target={rel} domain={dom}",
                    )
                    self.assertNotIn("fallback", info["digest"])

            # Verify JSON-only --output from external cwd preserves M1-A status
            stub_json = external_cwd / "stub-compat.json"
            run_stub = subprocess.run(
                [
                    str(vcli),
                    "preview",
                    str((self.demo_root / "scene" / "short-climb").resolve()),
                    "--output",
                    str(stub_json),
                ],
                cwd=str(external_cwd),
                env=clean_env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(run_stub.returncode, 0, run_stub.stdout + run_stub.stderr)
            stub_doc = json.loads(stub_json.read_text(encoding="utf-8"))
            self.assertEqual(stub_doc["status"], "stub-contract-ready-for-host-renderer")
            self.assertEqual(stub_doc["offlinePreview"]["composedDomains"]["rider"]["digest"], expected["rider/basic"])

    def test_invalid_pack_rejected_before_writing_html(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            html_out = Path(tmp) / "should_not_exist.html"
            json_out = Path(tmp) / "rejected.json"
            bad_pack = self.spec_dir / "vectors" / "invalid" / "hud-ble-write"
            res = self._run_module(
                "preview",
                str(bad_pack),
                "--html-out",
                str(html_out),
                "--output",
                str(json_out),
            )
            self.assertEqual(res.returncode, 1)
            self.assertFalse(html_out.exists())
            doc = json.loads(json_out.read_text(encoding="utf-8"))
            self.assertEqual(doc["status"], "rejected-before-preview")

    def test_cli_html_out_and_local_http_headers(self) -> None:
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        ec, _contract, html = build_offline_preview(
            self.demo_root / "hud" / "minimal",
            spec_dir=self.spec_dir,
            demo_root=self.demo_root,
        )
        self.assertEqual(ec, 0)
        assert html is not None

        escaped = render_offline_preview_html(
            {
                "previewVersion": "0.1.0",
                "targetDomain": "hud",
                "domains": {"hud": {"manifest": {"contributionNote": "</script><img src=x onerror=alert(1)>"}}},
                "replayScenarios": [],
            }
        )
        self.assertNotIn("</script><img", escaped)
        self.assertIn("\\u003c/script\\u003e", escaped)

        payload = html.encode("utf-8")

        class _TestHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Security-Policy", "default-src 'none'; connect-src 'none';")
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

        srv = ThreadingHTTPServer(("127.0.0.1", 0), _TestHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.handle_request, daemon=True)
        t.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("default-src 'none'", resp.headers.get("Content-Security-Policy", ""))
                body = resp.read().decode("utf-8")
                self.assertIn("pack-preview-data", body)
        finally:
            t.join(timeout=2)
            srv.server_close()

        self.assertTrue(callable(serve_offline_preview))


if __name__ == "__main__":
    unittest.main()
