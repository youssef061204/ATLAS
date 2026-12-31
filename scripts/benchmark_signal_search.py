"""Time "Optimize intersection" against an earlier commit and check both give the same answer.

python scripts/benchmark_signal_search.py --baseline dd295fe --repeats 5
"""

import argparse
import json
import statistics
import subprocess
import sys
import time
import types

from atlas import config, simulation
from atlas.schemas import SimulationConfig


def load(revision):
    source = subprocess.run(
        ["git", "show", f"{revision}:backend/atlas/simulation.py"],
        cwd=config.ROOT,
        check=True,
        capture_output=True,
        encoding="utf-8",
    ).stdout
    module = types.ModuleType("atlas.simulation_baseline")
    module.__package__ = "atlas"
    # dataclasses looks the module up by name while the class is being built.
    sys.modules[module.__name__] = module
    exec(compile(source, f"{revision}:simulation.py", "exec"), module.__dict__)
    return module


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", default="dd295fe")
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--duration", type=int, default=300)
    args = parser.parse_args()
    versions = {"before": load(args.baseline), "after": simulation}
    seconds = {name: [] for name in versions}
    for _ in range(args.repeats):
        answers = []
        for name, module in versions.items():
            started = time.perf_counter()
            answers.append(module.optimize(SimulationConfig(duration=args.duration)))
            seconds[name].append(time.perf_counter() - started)
        if json.dumps(answers[0]) != json.dumps(answers[1]):
            raise SystemExit("The two versions disagree")
    medians = {name: statistics.median(values) for name, values in seconds.items()}
    print(json.dumps({"seconds": seconds, "median_seconds": medians}, indent=2))
    print(f"{medians['before'] / medians['after']:.1f}x faster, identical output")


if __name__ == "__main__":
    main()
