"""Estimate a road plane from lane markings, for the bird's-eye view of the I-495 clip.

Nothing here was surveyed. The scale assumes standard US markings (12 ft lanes, dashes repeating
every 40 ft), so distances are approximate and are never used in an evaluation. Four dashes that
were not used in the fit land within 0.6 m of where they should. The same method failed on the E18
clip (dash spacing came out at 16 to 18 m instead of 12 m), so that clip has no bird's-eye view.
"""
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def shift(matrix, back, right):
    """Move the origin so that the plan starts behind and to the side of the reference dash."""
    move = np.array([[1, 0, back], [0, 1, right], [0, 0, 1]], float) @ matrix
    return (move / move[2, 2]).round(8).ravel().tolist()


def i495():
    pixels = np.float32([[815, 585], [946, 585], [653, 422], [720, 422]])
    world = np.float32([[0, 0], [0, 3.66], [36.6, 0], [36.6, 3.66]])
    matrix = cv2.getPerspectiveTransform(pixels, world)
    check = cv2.perspectiveTransform(np.float64([[[732, 504], [830, 503], [684, 455], [763, 454]]]), matrix)[0]
    return dict(matrix=shift(matrix, 22, 22), length=150, width=44), check, "expected x 12.2 12.2 24.4 24.4, y 0 3.66 0 3.66"


if __name__ == "__main__":
    path = ROOT / "training/perception.json"
    config = json.loads(path.read_text())
    for scene in config["scenes"]:
        if scene["id"] == "i495":
            scene["plan"], check, note = i495()
            print(note, check.round(2).tolist())
    path.write_text(json.dumps(config, indent=1))
