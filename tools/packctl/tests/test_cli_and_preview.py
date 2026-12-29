"""End-to-end CLI subprocess tests, preview stub tests, and offline wheel install verification."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from packctl.schema_engine import resolve_spec_dir


class TestCliAndOfflineInstall(unittest.TestCase):
    def setUp(self) -> None:
        self.spec_dir = resolve_spec_dir()
        self.repo_root = self.spec_dir.parents[2]
        self.packctl_dir = self.repo_root / "tools" / "packctl"
        self.vectors = self.spec_dir / "vectors"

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

    def test_cli_validate_exit_codes_0_1_2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rep0 = Path(tmp) / "r0.json"
            p0 = self._run_module(
                "validate",
                str(self.vectors / "valid" / "hud-minimal.zip"),
                "--profile",
                "community",
                "--report",
                str(rep0),
            )
            self.assertEqual(p0.returncode, 0, p0.stdout + p0.stderr)
            self.assertEqual(json.loads(rep0.read_text(encoding="utf-8"))["verdict"], "PASS")

            rep2 = Path(tmp) / "r2.json"
            p2 = self._run_module(
                "validate",
                str(self.vectors / "valid" / "scene-minimal"),
                "--profile",
                "official",
                "--report",
                str(rep2),
            )
            self.assertEqual(p2.returncode, 2, p2.stdout + p2.stderr)
            self.assertEqual(json.loads(rep2.read_text(encoding="utf-8"))["verdict"], "MISSING_EVIDENCE")

            rep1 = Path(tmp) / "r1.json"
            p1 = self._run_module(
                "validate",
                str(self.vectors / "invalid" / "hud-ble-write"),
                "--profile",
                "community",
                "--report",
                str(rep1),
            )
            self.assertEqual(p1.returncode, 1, p1.stdout + p1.stderr)
            self.assertEqual(json.loads(rep1.read_text(encoding="utf-8"))["verdict"], "REJECT")

    def test_cli_preview_stub_valid_and_invalid(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_ok = Path(tmp) / "preview_ok.json"
            res_ok = self._run_module("preview", str(self.vectors / "valid" / "rider-minimal.zip"), "--output", str(out_ok))
            self.assertEqual(res_ok.returncode, 0, res_ok.stdout + res_ok.stderr)
            doc = json.loads(out_ok.read_text(encoding="utf-8"))
            self.assertEqual(doc["status"], "stub-contract-ready-for-host-renderer")
            self.assertFalse(doc["hostPreviewSandbox"]["bleWriteAccess"])

            out_bad = Path(tmp) / "preview_bad.json"
            res_bad = self._run_module("preview", str(self.vectors / "invalid" / "path-traversal.zip"), "--output", str(out_bad))
            self.assertEqual(res_bad.returncode, 1)
            self.assertEqual(json.loads(out_bad.read_text(encoding="utf-8"))["status"], "rejected-before-preview")

    def test_reproducible_offline_venv_install_and_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            venv_dir = Path(tmp) / "venv"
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
            self.assertTrue(vcli.is_file())

            # Run installed console script from outside repo without PYTHONPATH!
            rep_file = Path(tmp) / "installed_report.json"
            run = subprocess.run(
                [
                    str(vcli),
                    "validate",
                    str(self.vectors / "valid" / "scene-minimal.zip"),
                    "--profile",
                    "official",
                    "--evidence",
                    str(self.vectors / "evidence" / "scene-minimal.official-evidence.json"),
                    "--trust-ledger",
                    str(self.vectors / "evidence" / "trusted-ledger.json"),
                    "--report",
                    str(rep_file),
                ],
                cwd=tmp,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertEqual(json.loads(rep_file.read_text(encoding="utf-8"))["verdict"], "PASS")


if __name__ == "__main__":
    unittest.main()
