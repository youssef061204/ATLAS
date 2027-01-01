"""Time the safety checks against an earlier commit and check both raise the same alerts.

python scripts/benchmark_safety.py --baseline 1346b5e --result data/results/VIDEO_ID.json

The tracks come from a processed video. Tracks of an uncalibrated camera are in pixels; they are
used as they are, only to give both versions the same movement.
"""

import argparse
import json
import subprocess
import time
import types
from pathlib import Path

from atlas import config, safety


def load(revision):
    source = subprocess.run(
        ["git", "show", f"{revision}:backend/atlas/safety.py"],
        cwd=config.ROOT,
        check=True,
        capture_output=True,
        encoding="utf-8",
    ).stdout
    module = types.ModuleType("atlas.safety_baseline")
    module.__package__ = "atlas"
    exec(compile(source, f"{revision}:safety.py", "exec"), module.__dict__)
    return module


def run(module, frames):
    engine = module.SafetyEngine(True)
    started = time.perf_counter()
    for frame in frames:
        engine.update(frame["t"], frame["objects"])
    seconds = time.perf_counter() - started
    return seconds, [{**event, "id": None} for event in engine.events]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", default="1346b5e")
    parser.add_argument("--result", type=Path, required=True)
    parser.add_argument("--frames", type=int, default=60)
    args = parser.parse_args()
    frames = json.loads(args.result.read_text(encoding="utf-8"))["frames"][: args.frames]
    before, expected = run(load(args.baseline), frames)
    after, alerts = run(safety, frames)
    if alerts != expected:
        raise SystemExit("The two versions disagree")
    users = sum(len(frame["objects"]) for frame in frames) / len(frames)
    print(f"{len(frames)} frames, {users:.1f} road users per frame, {len(alerts)} alerts")
    print(f"before {before / len(frames) * 1000:.1f} ms, after {after / len(frames) * 1000:.1f} ms")
    print(f"{before / after:.0f}x faster, identical alerts")


if __name__ == "__main__":
    main()
