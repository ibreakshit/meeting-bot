#!/usr/bin/env python3
"""Print a side-by-side Markdown table of two fingerprint results.

Usage: compare.py LEFT.json RIGHT.json [--only-diff]
"""

import argparse
import json
from pathlib import Path

# Values that change on every load and say nothing about the machine: the time,
# and the network's measured bandwidth (navigator.connection and its client hint).
VOLATILE = ("collectedAt", "downlink")


def flatten(value, prefix=""):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from flatten(v, f"{prefix}.{k}" if prefix else k)
    elif isinstance(value, list) and value and all(isinstance(x, list) and len(x) == 2 for x in value) and prefix.startswith("headers"):
        # Request headers: drop per-request noise, keep order.
        names = [k for k, _ in value]
        yield f"{prefix}.order", " ".join(names)
        for k, v in value:
            if k.lower() in ("host", "referer", "cookie"):
                continue
            yield f"{prefix}.{k.lower()}", v
    else:
        yield prefix, value


def show(value):
    if value is None:
        return "-"
    text = json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else value
    return text.replace("|", "\\|").replace("\n", " ")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("left", type=Path)
    parser.add_argument("right", type=Path)
    parser.add_argument("--only-diff", action="store_true")
    args = parser.parse_args()
    left = dict(flatten(json.loads(args.left.read_text())))
    right = dict(flatten(json.loads(args.right.read_text())))
    keys = [k for k in dict.fromkeys([*left, *right]) if k.split(".")[-1] not in VOLATILE]
    same = sum(1 for k in keys if left.get(k) == right.get(k))
    print(f"{same} of {len(keys)} values match.\n")
    print(f"| Key | {args.left.stem} | {args.right.stem} | Match |")
    print("| --- | --- | --- | --- |")
    for k in keys:
        match = left.get(k) == right.get(k)
        if args.only_diff and match:
            continue
        print(f"| {k} | {show(left.get(k))} | {show(right.get(k))} | {'yes' if match else '**no**'} |")


if __name__ == "__main__":
    main()
