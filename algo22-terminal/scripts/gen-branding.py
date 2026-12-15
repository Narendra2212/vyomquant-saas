#!/usr/bin/env python
"""
scripts/gen-branding.py -- derives every branding asset from the ONE official logo file.

WHY THIS IS A SCRIPT AND NOT A FOLDER OF HAND-EXPORTED PNGs
-----------------------------------------------------------
`public/assets/branding/` holds nine files that are all the same artwork at different
sizes and on different backings. Hand-exported, they drift: someone re-crops the favicon,
nobody re-crops the apple-touch-icon, and six months later the tab icon and the home-screen
icon are different logos. Every derived file in that folder is produced here, from
`SOURCE`, so re-running this is the only way any of them changes.

WHAT IS NOT DONE TO THE ARTWORK
-------------------------------
No recolouring, no redrawing, no SVG tracing, no aspect-ratio change. The source is already
RGBA with a genuinely transparent background (verified: the four corners are alpha 0), so
there is no black plate to strip -- the "remove the black background" step in the brief does
not apply to this file and inventing one would mean editing pixels.

The only operations are: crop to the artwork's own alpha bounding box, scale with LANCZOS,
and composite onto a flat token colour for the two backed variants and the touch icon.
Scaling is always uniform, so the 1.417:1 aspect ratio of the mark is preserved everywhere.

THE ALPHA THRESHOLD IS LOAD-BEARING
-----------------------------------
`Image.getbbox()` on the source returns (4, 0, 1528, 1024) -- almost the whole canvas --
because the export left a scatter of alpha-1..20 pixels across it. Cropping to that would
keep ~200px of invisible margin on every side and make the mark render at roughly half the
size it should inside every box it is placed in. `ALPHA_FLOOR = 8` discards that scatter and
yields the artwork's real bounds, (463, 281, 1040, 688).

COLOURS
-------
The two flat backings are `--color-surface-canvas` from `src/styles/tokens.css`, dark theme
(#080A0E) and light theme (#F4F6F8). They are written here because this is a build script
outside the bundle and cannot import the CSS custom properties; `tests/unit/guards/
no-colour-literals.test.js` scans `src/pages`, `src/components` and `src/lib`, not `scripts/`,
for exactly this reason -- see its "SCOPE" section on the token layer.

USAGE
-----
    python scripts/gen-branding.py
    python scripts/gen-branding.py --check      # verify, write nothing (CI)
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

TERMINAL_ROOT = Path(__file__).resolve().parent.parent

# TWO OUTPUT DIRECTORIES, AND THE SPLIT IS A SHIPPING DECISION, NOT A TIDINESS ONE.
#
# Everything under `public/` is copied verbatim into `dist/` by Vite and therefore uploaded
# to S3 and served by CloudFront. Four of the files this script emits are brand deliverables
# and build inputs that NOTHING in `src/` or `index.html` references -- the 1.91 MB delivered
# original, the 368 KB transparent master, and the two 1024px plated exports. Together they
# are 2.79 MB of objects in the production bucket that no client can ever request by a path
# the application publishes.
#
# They are still checked in: the original is the source of truth, and the plated exports are
# what gets handed to a partner or a press kit. They just live outside `public/`, so they are
# versioned without being deployed.
OUT_DIR = TERMINAL_ROOT / "public" / "assets" / "branding"
SOURCE_DIR = TERMINAL_ROOT / "brand-source"

# The document root as served. Only `favicon.ico` goes here, and only because the
# root path is requested by convention rather than by declaration — see the block
# next to where it is written.
ROOT_PUBLIC_DIR = TERMINAL_ROOT / "public"

# The official logo, as delivered. Kept outside the repo tree on purpose: it is an input,
# and `vyomquant-logo-original.png` below is the checked-in copy of it.
SOURCE = Path.home() / "Downloads" / "VyomQuant logo with data chart (2) (1).png"

# See the docblock. Anything at or below this alpha is export scatter, not artwork.
ALPHA_FLOOR = 8

# --color-surface-canvas, dark and light themes (src/styles/tokens.css).
CANVAS_DARK = (8, 10, 14, 255)
CANVAS_LIGHT = (244, 246, 248, 255)
# --color-brand, dark theme. Used only for the og-image's ambient wash and rule.
BRAND = (0, 212, 255)
CONTENT_PRIMARY = (240, 242, 245)
CONTENT_SECONDARY = (139, 149, 165)


def artwork(source: Path) -> Image.Image:
    """The mark, cropped to its own visible bounds. RGBA, untouched otherwise."""
    im = Image.open(source).convert("RGBA")
    mask = im.getchannel("A").point(lambda v: 255 if v > ALPHA_FLOOR else 0)
    box = mask.getbbox()
    if box is None:
        raise SystemExit(f"{source} has no visible pixels above alpha {ALPHA_FLOOR}")
    return im.crop(box)


def scaled_to_width(mark: Image.Image, width: int) -> Image.Image:
    height = max(1, round(mark.height * width / mark.width))
    return mark.resize((width, height), Image.LANCZOS)


def fit_into(mark: Image.Image, box: int, pad_ratio: float) -> Image.Image:
    """The mark centred on a transparent `box`x`box` square, uniformly scaled."""
    inner = max(1, round(box * (1 - 2 * pad_ratio)))
    scale = min(inner / mark.width, inner / mark.height)
    fitted = mark.resize(
        (max(1, round(mark.width * scale)), max(1, round(mark.height * scale))),
        Image.LANCZOS,
    )
    canvas = Image.new("RGBA", (box, box), (0, 0, 0, 0))
    canvas.alpha_composite(
        fitted, ((box - fitted.width) // 2, (box - fitted.height) // 2)
    )
    return canvas


def on_plate(layer: Image.Image, colour: tuple[int, int, int, int]) -> Image.Image:
    plate = Image.new("RGBA", layer.size, colour)
    plate.alpha_composite(layer)
    return plate


def padded_plate(mark: Image.Image, width: int, colour) -> Image.Image:
    """The mark on a flat backing with 12% breathing room, for exports that cannot do alpha."""
    art = scaled_to_width(mark, round(width * 0.76))
    height = round(art.height + width * 0.24)
    plate = Image.new("RGBA", (width, height), colour)
    plate.alpha_composite(art, ((width - art.width) // 2, (height - art.height) // 2))
    return plate


def _font(candidates: list[tuple[str, int]]) -> ImageFont.FreeTypeFont | None:
    for name, size in candidates:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return None


def og_image(mark: Image.Image) -> Image.Image:
    """
    The 1200x630 share card.

    `index.html` carried NO `og:image` and said why: the file it used to name did not exist,
    and the honest alternatives were a 32px favicon stretched to 1200x630 or a fabricated
    asset. This is the real 1200x630 asset that note asks for, built from the official mark
    on `--color-surface-canvas` -- so the `og:image` / `summary_large_image` pair the file
    documents as "restore the moment a real asset lands" can now be restored.

    The wordmark is set in whatever bold grotesque the host has. That is a deliberate limit:
    the brand has no licensed wordmark face recorded anywhere in this repository, the site
    itself renders "VyomQuant" in Inter from Google Fonts, and embedding a guessed display
    face in a raster would make a type decision nobody has made. If the text cannot be set at
    all, the card renders mark-only rather than with a fallback bitmap font -- a share card
    showing just the logo is fine; one showing the logo next to blocky 8-bit text is not.
    """
    W, H = 1200, 630
    card = Image.new("RGBA", (W, H), CANVAS_DARK)

    # Ambient brand wash, matching Hero.jsx's `bg-brand/8` bloom. Drawn as a coarse radial
    # falloff rather than blurred, which is cheaper and indistinguishable at this size.
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cx, cy = W // 2, 150
    for step in range(28, 0, -1):
        r = step * 26
        gd.ellipse(
            [cx - r * 1.6, cy - r, cx + r * 1.6, cy + r],
            fill=(*BRAND, max(1, int(22 * (1 - step / 28)))),
        )
    card.alpha_composite(glow)

    art = scaled_to_width(mark, 420)
    card.alpha_composite(art, ((W - art.width) // 2, 118))

    draw = ImageDraw.Draw(card)
    wordmark = _font([("seguibl.ttf", 76), ("arialbd.ttf", 74), ("seguisb.ttf", 76)])
    tagline = _font([("segoeui.ttf", 30), ("arial.ttf", 30)])

    if wordmark is not None:
        text = "VyomQuant"
        w = draw.textlength(text, font=wordmark)
        draw.text(((W - w) / 2, 388), text, font=wordmark, fill=CONTENT_PRIMARY)
        draw.line([(W / 2 - 60, 492), (W / 2 + 60, 492)], fill=(*BRAND, 170), width=3)
    if tagline is not None:
        text = "Build it. Trade it. Earn from it."
        w = draw.textlength(text, font=tagline)
        draw.text(((W - w) / 2, 520), text, font=tagline, fill=CONTENT_SECONDARY)

    return card


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="verify only; write nothing")
    args = parser.parse_args()

    if not SOURCE.exists():
        print(f"gen-branding: official logo not found at {SOURCE}", file=sys.stderr)
        return 2

    mark = artwork(SOURCE)
    print(f"gen-branding: artwork {mark.width}x{mark.height} from {SOURCE.name}")

    icon = fit_into(mark, 512, 0.06)

    # Build inputs and brand deliverables. Versioned, NOT deployed -- see SOURCE_DIR above.
    source_artifacts: dict[str, Image.Image] = {
        # The delivered file, re-encoded losslessly. Nothing references it; it is the
        # checked-in source of truth every other file here is derived from.
        "vyomquant-logo-original.png": Image.open(SOURCE).convert("RGBA"),
        # The full-resolution transparent master, at the artwork's own pixel dimensions.
        # One file serves both themes: the mark is a blue-to-cyan gradient that reads on
        # #080A0E and on #F4F6F8 alike, so there is no recoloured per-theme variant to keep
        # in sync (and recolouring is what the brief forbids).
        "vyomquant-logo-transparent.png": mark,
        # Plated 1024px exports for decks, partners and press kits. Referenced by
        # `BRANDING.md` and by nothing the browser loads.
        "vyomquant-logo-dark.png": padded_plate(mark, 1024, CANVAS_DARK),
        "vyomquant-logo-light.png": padded_plate(mark, 1024, CANVAS_LIGHT),
    }

    # Everything the application actually requests by a published path.
    assets: dict[str, Image.Image] = {
        # WHAT THE APP ACTUALLY SERVES, and why it is not the master above.
        #
        # The master is 368 KB. The largest placement in the product renders the mark at
        # 64 CSS pixels tall (`SocialMediaSection`'s heading lockup); the rest are 28-40px.
        # Shipping 368 KB so a 36px navbar mark can be downsampled by the browser on every
        # cold load is the kind of cost `PERF-02` was raised about, and it is paid on the
        # landing page's first paint.
        #
        # 384px wide covers the largest placement at 3x device pixel ratio. BOTH encodings
        # are emitted because `components/shell/ResponsiveGate.jsx` still carries the
        # Safari-13 `addListener` spelling on the record that "the terminal's users are not
        # all on current browsers" -- and Safari 13 has no WebP. `brand/VyomQuantLogo.jsx`
        # renders them as a <picture>, so current browsers take the 45 KB file and the rest
        # take a real PNG rather than a broken image.
        "vyomquant-logo.png": scaled_to_width(mark, 384),

        "vyomquant-icon.png": icon,
        "favicon-32x32.png": fit_into(mark, 32, 0.03),
        "favicon-16x16.png": fit_into(mark, 16, 0.0),
        # iOS composites the home-screen icon onto its own mask and does not honour alpha,
        # so this one is plated rather than transparent.
        "apple-touch-icon.png": on_plate(fit_into(mark, 180, 0.09), CANVAS_DARK),
        "vyomquant-og-image.png": og_image(mark),
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    missing = []
    for directory, group in ((OUT_DIR, assets), (SOURCE_DIR, source_artifacts)):
        for name, image in group.items():
            path = directory / name
            if args.check:
                if not path.exists():
                    missing.append(name)
                continue
            image.save(path, "PNG", optimize=True)
            print(f"  {name:36s} {image.width:>5}x{image.height:<5} {path.stat().st_size:>8,} B")

    webp = OUT_DIR / "vyomquant-logo.webp"
    if args.check:
        if not webp.exists():
            missing.append("vyomquant-logo.webp")
    else:
        # `method=6` is the slowest, smallest setting. This runs once, by hand.
        scaled_to_width(mark, 384).save(webp, "WEBP", quality=92, method=6)
        print(f"  {'vyomquant-logo.webp':36s} {'384x271':>11} {webp.stat().st_size:>8,} B")

    # ──────────────────────────────────────────────────────────────────────────
    # TWO ICO FILES AT TWO PATHS, FROM ONE IMAGE, AND WHY BOTH ARE NEEDED.
    #
    # `/assets/branding/favicon.ico` is what `index.html` declares in a <link> tag.
    # `/favicon.ico` is what browsers, crawlers and link unfurlers request at the
    # ROOT BY CONVENTION, whatever the <link> tags say — and that is not a legacy
    # curiosity: a bare `GET /favicon.ico` is still issued by Chrome for a tab that
    # has not finished parsing <head>, by feed readers, and by anything that wants an
    # icon for a bare origin.
    #
    # `BRANDING.md` already claimed this compatibility ("Legacy `/favicon.ico`
    # requests ask for this path whatever the <link> tags say") while nothing served
    # it. The frontend is static files on S3 behind CloudFront with no origin server,
    # so there is no rewrite to lean on: if the key is absent, S3 under OAC answers
    # 403 — not even a 404 — which is what `https://app.vyomquant.in/favicon.ico`
    # returns today.
    #
    # WRITTEN BY THIS SCRIPT RATHER THAN MAINTAINED BY HAND. Two icon files that
    # must stay identical and are copied manually are two icon files that will
    # eventually differ. Both are saved from the same in-memory `icon`, in one pass,
    # so they cannot drift — and `--check` verifies both, so a missing root alias
    # fails the branding gate rather than being discovered by a 403 in production.
    #
    # NOT A VITE `publicDir` TRICK AND NOT A SYMLINK: `public/` is copied verbatim
    # into `dist/`, so a real file at `public/favicon.ico` is the whole mechanism,
    # and a symlink would not survive the S3 sync.
    # ──────────────────────────────────────────────────────────────────────────
    ico_targets = (
        ("favicon.ico", OUT_DIR / "favicon.ico"),
        ("favicon.ico (root alias)", ROOT_PUBLIC_DIR / "favicon.ico"),
    )
    for label, ico in ico_targets:
        if args.check:
            if not ico.exists():
                missing.append(label)
            continue
        ico.parent.mkdir(parents=True, exist_ok=True)
        # 48/32/16 in one file, for the request contexts described above.
        icon.save(ico, format="ICO", sizes=[(48, 48), (32, 32), (16, 16)])
        print(f"  {label:36s} {'48/32/16':>11} {ico.stat().st_size:>8,} B")

    if missing:
        print(f"gen-branding --check: missing {', '.join(missing)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
