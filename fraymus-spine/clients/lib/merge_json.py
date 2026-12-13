#!/usr/bin/env python3
"""Deep-merge JSON objects for Fraymus client config installs.

Usage:
  python3 lib/merge_json.py <base.json> <overlay.json> <out.json>
  python3 lib/merge_json.py --in-place <target.json> <overlay.json>

Objects merge recursively. Lists and scalars from the overlay replace the base.
Creates parent directories for the output path when needed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any


def deep_merge(base: Any, overlay: Any) -> Any:
    if isinstance(base, dict) and isinstance(overlay, dict):
        out = dict(base)
        for key, value in overlay.items():
            if key in out:
                out[key] = deep_merge(out[key], value)
            else:
                out[key] = value
        return out
    return overlay


def load_json(path: Path) -> Any:
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        return {}
    return json.loads(text)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--in-place", action="store_true")
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args(argv)

    if args.in_place:
        if len(args.paths) != 2:
            parser.error("--in-place expects <target.json> <overlay.json>")
        target = Path(args.paths[0]).expanduser()
        overlay_path = Path(args.paths[1]).expanduser()
        out_path = target
    else:
        if len(args.paths) != 3:
            parser.error("expected <base.json> <overlay.json> <out.json>")
        target = Path(args.paths[0]).expanduser()
        overlay_path = Path(args.paths[1]).expanduser()
        out_path = Path(args.paths[2]).expanduser()

    if not overlay_path.exists():
        print(f"overlay not found: {overlay_path}", file=sys.stderr)
        return 1

    merged = deep_merge(load_json(target), load_json(overlay_path))
    write_json(out_path, merged)
    print(f"Wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
