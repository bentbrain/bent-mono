"""Encode Pebble's PNG frames as transparent, one-shot animations.

With img2webp on PATH, run:
uv run --no-project --with pillow python assets/fitness/pebble/encode-motion.py FRAMES packages/fitness-contracts/assets/pebble
"""
import argparse
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops

BLUE = "#0647ff"
# The flat render uses white for the body and Bent blue (red channel 6) for the face.
FACE_TO_ALPHA = [round(max(0, red - 6) * 255 / 249) for red in range(256)]


def foreground(frame):
    with Image.open(frame) as raw:
        body_alpha = ImageChops.multiply(raw.getchannel("R").point(FACE_TO_ALPHA), raw.getchannel("A"))
    # Match the still image's framing, leaving room for the turn.
    alpha = Image.new("L", (256, 256))
    alpha.paste(body_alpha.resize((240, 240), Image.Resampling.LANCZOS), (8, 8))
    framed = Image.new("RGBA", alpha.size, BLUE)
    framed.putalpha(alpha)
    return framed


def encode(frames, output):
    output.mkdir(parents=True, exist_ok=True)
    for expression in ("default", "nudge", "focus", "rest", "celebrate"):
        with TemporaryDirectory() as temp:
            files = []
            for index in range(33):
                filename = f"{index:02d}.png"
                path = Path(temp) / filename
                foreground(frames / expression / filename).save(path)
                files.append(str(path))
            subprocess.run(
                ["img2webp", "-loop", "1", "-lossless", "-d", "60", *files,
                 "-o", str(output / f"pebble-{expression}.webp")],
                check=True,
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frames", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    encode(args.frames, args.output)
