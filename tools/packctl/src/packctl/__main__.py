"""Module entrypoint for `python3.12 -m packctl`."""

from __future__ import annotations

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
