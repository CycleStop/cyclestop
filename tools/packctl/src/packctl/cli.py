"""Command-line interface for CycleStop packctl."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import List, Optional

from . import POLICY_VERSION, VALIDATOR_VERSION
from .constants import EXIT_PASS
from .engine import validate_pack
from .preview import build_offline_preview
from .preview_renderer import serve_offline_preview


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="packctl",
        description="CycleStop Open Asset Pack v0.1 validator and offline preview CLI",
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"packctl {VALIDATOR_VERSION} (policy {POLICY_VERSION})",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_val = sub.add_parser("validate", help="Validate an asset pack directory or ZIP archive")
    p_val.add_argument("pack", type=Path, help="Path to asset pack directory or .zip archive")
    p_val.add_argument(
        "--profile",
        choices=["community", "official"],
        default="community",
        help="Validation profile (default: community)",
    )
    p_val.add_argument(
        "--evidence",
        type=Path,
        default=None,
        help="External official evidence JSON file (required for --profile official)",
    )
    p_val.add_argument(
        "--trust-ledger",
        type=Path,
        default=None,
        help="Out-of-band host/maintainer-pinned trust ledger anchoring evidenceSha256 and packDigest (required for release-grade official PASS)",
    )
    p_val.add_argument(
        "--report",
        type=Path,
        default=None,
        help="Write structured JSON validation report to this file",
    )
    p_val.add_argument(
        "--spec-dir",
        type=Path,
        default=None,
        help="Override directory containing spec/asset-packs/v0.1/*.schema.json",
    )

    p_prev = sub.add_parser(
        "preview",
        help="Validate pack and generate/serve trusted-host offline interactive preview",
    )
    p_prev.add_argument("pack", type=Path, help="Path to asset pack directory or .zip archive")
    p_prev.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Write preview contract JSON to file (defaults to stdout when neither --html-out nor --serve is given)",
    )
    p_prev.add_argument(
        "--html-out",
        type=Path,
        default=None,
        help="Write self-contained offline interactive preview HTML file",
    )
    p_prev.add_argument(
        "--demo-root",
        type=Path,
        default=None,
        help="Directory containing companion demo packs for the other 3 domains (defaults to content/demo if present)",
    )
    p_prev.add_argument(
        "--serve",
        action="store_true",
        help="Serve the offline interactive preview locally over HTTP (127.0.0.1)",
    )
    p_prev.add_argument(
        "--host",
        type=str,
        default="127.0.0.1",
        help="Bind host for --serve (default: 127.0.0.1)",
    )
    p_prev.add_argument(
        "--port",
        type=int,
        default=8765,
        help="Bind port for --serve (default: 8765)",
    )
    p_prev.add_argument(
        "--spec-dir",
        type=Path,
        default=None,
        help="Override directory containing spec/asset-packs/v0.1/*.schema.json",
    )

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    if args.command == "validate":
        exit_code, report = validate_pack(
            args.pack,
            profile=args.profile,
            evidence_path=args.evidence,
            trust_ledger_path=args.trust_ledger,
            spec_dir=args.spec_dir,
        )
        if args.report is not None:
            _write_json(args.report, report)
        summary = (
            f"packctl validate [{report['profile']}] verdict={report['verdict']} "
            f"exit={exit_code} digest={report.get('packDigest') or 'none'} "
            f"findings={len(report.get('findings', []))}"
        )
        print(summary)
        if args.report is None:
            print(json.dumps(report, indent=2, ensure_ascii=False))
        return exit_code

    if args.command == "preview":
        exit_code, contract, html = build_offline_preview(
            args.pack,
            spec_dir=args.spec_dir,
            demo_root=args.demo_root,
            html_out=args.html_out,
            serve=args.serve,
        )
        if args.output is not None:
            _write_json(args.output, contract)
            print(f"packctl preview status={contract['status']} exit={exit_code} output={args.output}")
        elif args.html_out is not None and not args.serve:
            print(
                f"packctl preview status={contract['status']} exit={exit_code} html={args.html_out}"
            )
        elif not args.serve:
            print(json.dumps(contract, indent=2, ensure_ascii=False))

        if args.serve and exit_code == EXIT_PASS and html is not None:
            serve_offline_preview(html, host=args.host, port=args.port)
        return exit_code

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
