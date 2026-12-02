#!/usr/bin/env python3
"""Copy Windows fonts so Linux Chrome lays text out as Windows Chrome does.

Usage: windows-font-metrics.py SOURCE_DIR TARGET_DIR

Windows (DirectWrite) takes a font's ascent and descent from its OS/2 usWin
metrics and adds any extra hhea line spacing as line gap. Linux (FreeType) reads
the hhea metrics instead, so the same font gets a different line height. Writing
the DirectWrite values into hhea gives FreeType the Windows line height. Fonts
that set USE_TYPO_METRICS are read the same way on both systems and are kept.

DirectWrite also names variable-font families by their legacy family name only,
so typographic family aliases that Windows does not expose are dropped, and
"Segoe UI Variable" takes the name of its default "Text" family.
"""

import sys
from pathlib import Path

from fontTools.ttLib import TTCollection, TTFont

USE_TYPO_METRICS = 1 << 7
TYPOGRAPHIC_NAMES = (16, 17)
LEGACY_FAMILY = 1
RENAMED_FAMILIES = {"Segoe UI Variable": "Segoe UI Variable Text"}


def use_windows_metrics(font):
    os2, hhea = font["OS/2"], font["hhea"]
    if os2.fsSelection & USE_TYPO_METRICS:
        return
    hhea_height = hhea.ascent - hhea.descent + hhea.lineGap
    hhea.ascent = os2.usWinAscent
    hhea.descent = -os2.usWinDescent
    hhea.lineGap = max(0, hhea_height - os2.usWinAscent - os2.usWinDescent)


def use_windows_family_names(font):
    names = font["name"]
    family = names.getDebugName(LEGACY_FAMILY)
    typographic = names.getDebugName(16)
    if family in RENAMED_FAMILIES:
        for record in names.names:
            if record.nameID in (LEGACY_FAMILY, 4, 16):
                record.string = record.toUnicode().replace(family, RENAMED_FAMILIES[family], 1)
    elif typographic and typographic != family and "fvar" in font:
        for name_id in TYPOGRAPHIC_NAMES:
            names.removeNames(nameID=name_id)


def convert(font):
    use_windows_metrics(font)
    use_windows_family_names(font)


def main():
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    target.mkdir(parents=True, exist_ok=True)
    count = 0
    for path in sorted(source.iterdir()):
        suffix = path.suffix.lower()
        if suffix == ".ttc":
            collection = TTCollection(str(path))
            for font in collection.fonts:
                convert(font)
            collection.save(str(target / path.name))
        elif suffix in (".ttf", ".otf"):
            font = TTFont(str(path))
            convert(font)
            font.save(str(target / path.name))
        else:
            continue
        count += 1
    if not count:
        sys.exit(f"No Windows fonts in {source}: build with --build-context windows-fonts=<dir>")
    print(f"converted {count} Windows font files")


if __name__ == "__main__":
    main()
