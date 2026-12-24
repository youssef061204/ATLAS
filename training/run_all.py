"""Run detector trainings one at a time and survive a crash: finished runs are skipped, stopped runs resume.

    datasets/.gpu-venv/Scripts/python training/run_all.py "n640-default" "n960-default --imgsz 960"
"""
import datetime
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / "datasets/detector-runs"


def state(name):
    """new, partial or done. Ultralytics marks a finished checkpoint with epoch -1."""
    last = RUNS / name / "weights/last.pt"
    if not last.exists():
        return "new"
    code = f"import torch;print(torch.load(r'{last}',map_location='cpu',weights_only=False)['epoch'])"
    epoch = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True).stdout
    return "done" if int(epoch.split()[-1]) == -1 else "partial"


def main():
    for spec in sys.argv[1:]:
        name, *options = spec.split()
        for attempt in range(3):
            now = state(name)
            if now == "done":
                break
            extra = ["--resume"] if now == "partial" else []
            with (ROOT / f"datasets/{name}.log").open("a", encoding="utf-8") as log:
                code = subprocess.run([sys.executable, str(ROOT / "training/detrac.py"), "train", name, *options, *extra],
                                      stdout=log, stderr=subprocess.STDOUT).returncode
            with (ROOT / "datasets/training-queue.log").open("a", encoding="utf-8") as log:
                log.write(f"{datetime.datetime.now():%F %T} {name} attempt {attempt + 1} was {now} exit {code}\n")
        print(name, state(name), flush=True)


if __name__ == "__main__":
    main()
