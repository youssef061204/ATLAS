"""Drive the plans from retime_city.mjs in SUMO, a traffic simulator that shares none of their formulas.

python scripts/retime_sumo.py --sites data/retime/sites.json --city data/retime/city.json --sample 100

The sample is drawn with a fixed seed from signals with mapped turn lanes. Each runs the busiest
morning hour, busiest afternoon hour and quietest midday hour of its newest count, with the same
vehicles for every plan. Pedestrians aren't simulated, but every plan keeps their crossing time.
"""

import argparse
import json
import os
import random
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import sumolib

SIDES = ["n", "e", "s", "w"]
AT = {"n": (0, 400), "e": (400, 0), "s": (0, -400), "w": (-400, 0)}
# Where each turn leaves, for traffic arriving from a side.
LEAVES = {
    "n": {"l": "e", "t": "s", "r": "w"},
    "e": {"l": "s", "t": "w", "r": "n"},
    "s": {"l": "w", "t": "n", "r": "e"},
    "w": {"l": "n", "t": "e", "r": "s"},
}
OPPOSITE = {"n": "s", "s": "n", "e": "w", "w": "e"}
WARM = 600  # seconds simulated before measuring
HOUR = 3600


def tool(name):
    return sumolib.checkBinary(name)


def build_network(folder, lanes, speed):
    """A four-way junction with the mapped lanes, 400 m long on each side."""
    nodes = ['<node id="c" x="0" y="0" type="traffic_light"/>']
    edges, links = [], []
    for side in SIDES:
        x, y = AT[side]
        own = lanes[side]
        total = own["left"] + own["through"] + own["right"]
        v = speed["ns" if side in "ns" else "ew"] / 3.6
        nodes.append(f'<node id="{side}" x="{x}" y="{y}" type="priority"/>')
        edges.append(
            f'<edge id="in_{side}" from="{side}" to="c" numLanes="{total}" speed="{v:.2f}"/>'
        )
        out = max(lanes[OPPOSITE[side]]["through"], 2)
        edges.append(
            f'<edge id="out_{side}" from="c" to="{side}" numLanes="{out}" speed="{v:.2f}"/>'
        )
    for side in SIDES:
        own = lanes[side]
        right, through, left = own["right"], own["through"], own["left"]
        total = right + through + left
        width = {t: max(lanes[OPPOSITE[LEAVES[side][t]]]["through"], 2) for t in "ltr"}
        for lane in range(total):  # lane 0 is next to the kerb
            turns = []
            if lane < right or (right == 0 and lane == 0):
                turns.append(("r", min(lane, width["r"] - 1)))
            if right <= lane < right + through:
                turns.append(("t", min(lane - right, width["t"] - 1)))
            if lane >= right + through or (left == 0 and lane == total - 1):
                from_centre = total - 1 - lane
                turns.append(("l", max(width["l"] - 1 - from_centre, 0)))
            for turn, to in turns:
                links.append(
                    f'<connection from="in_{side}" to="out_{LEAVES[side][turn]}" '
                    f'fromLane="{lane}" toLane="{to}"/>'
                )
    for name, kind, body in (
        ("n", "nodes", nodes),
        ("e", "edges", edges),
        ("x", "connections", links),
    ):
        (folder / f"{name}.xml").write_text(f"<{kind}>{''.join(body)}</{kind}>")
    subprocess.run(
        [tool("netconvert"), "-n", folder / "n.xml", "-e", folder / "e.xml", "-x", folder / "x.xml",
         "-o", folder / "net.xml", "--no-turnarounds", "--no-warnings"],
        check=True, capture_output=True,
    )  # fmt: skip


def program(folder, lanes, plan, clearances):
    """The plan as SUMO phases. Left turns yield on the main green and have right of way on the arrow."""
    net = ET.parse(folder / "net.xml").getroot()
    links = {}
    for c in net.findall("connection"):
        if c.get("tl"):
            side = c.get("from")[3:]
            turn = next(t for t, out in LEAVES[side].items() if f"out_{out}" == c.get("to"))
            links[int(c.get("linkIndex"))] = (side, turn)
    size = max(links) + 1

    def state(rule):
        return "".join(rule(*links[i]) if i in links else "r" for i in range(size))

    phases = []
    for street, arrow in (("ns", plan["nsLeft"]), ("ew", plan["ewLeft"])):
        yellow, all_red = clearances[street]["yellow"], clearances[street]["allRed"]
        if arrow:
            phases += [
                (
                    arrow,
                    state(
                        lambda s, t, k=street: (
                            "G" if s in k and t == "l" and lanes[s]["left"] else "r"
                        )
                    ),
                ),
                (
                    3,
                    state(
                        lambda s, t, k=street: (
                            "y" if s in k and t == "l" and lanes[s]["left"] else "r"
                        )
                    ),
                ),
                (1, "r" * size),
            ]
        phases += [
            (
                plan[street],
                state(lambda s, t, k=street: ("g" if t != "t" else "G") if s in k else "r"),
            ),
            (yellow, state(lambda s, t, k=street: "y" if s in k else "r")),
            (all_red, "r" * size),
        ]
    body = "".join(f'<phase duration="{d}" state="{s}"/>' for d, s in phases)
    return f'<additional><tlLogic id="c" type="static" programID="plan" offset="0">{body}</tlLogic></additional>'


def vehicles(rows, seed):
    """The counted turns of four intervals, arriving at random, after a warm-up at the first rate."""
    rng = np.random.default_rng(seed)
    trips = []
    for k, row in enumerate([rows[0], *rows]):
        begin, length = (0, WARM) if k == 0 else (WARM + (k - 1) * 900, 900)
        for i, side in enumerate(SIDES):
            for j, turn in enumerate("ltr"):
                for kind, offset in (("car", 1), ("heavy", 13)):
                    n = row[offset + i * 3 + j]
                    n = n if k else rng.poisson(n * WARM / 900)
                    for t in begin + rng.random(n) * length:
                        trips.append((t, side, LEAVES[side][turn], kind))
    trips.sort()
    lines = [
        '<routes><vType id="car" speedDev="0.1"/>'
        '<vType id="heavy" vClass="truck" length="11" accel="1.2" maxSpeed="25"/>'
    ]
    for n, (t, a, b, kind) in enumerate(trips):
        lines.append(
            f'<trip id="{n}" type="{kind}" depart="{t:.1f}" from="in_{a}" to="out_{b}" '
            'departLane="best" departSpeed="max"/>'
        )
    return "".join(lines) + "</routes>"


def run(folder, name, seed):
    """Mean delay of everyone who arrived in the measured hour, including time held outside the map."""
    trips = folder / f"{name}.trips.xml"
    subprocess.run(
        [tool("sumo"), "-n", folder / "net.xml", "-r", folder / "r.xml", "-a", folder / f"{name}.xml",
         "--tripinfo-output", trips, "--tripinfo-output.write-unfinished", "--seed", str(seed),
         "--end", str(WARM + HOUR + 900), "--time-to-teleport", "-1", "--no-step-log",
         "--no-warnings", "--tripinfo-output.write-undeparted"],
        check=True, capture_output=True,
    )  # fmt: skip
    delay = []
    for _, e in ET.iterparse(trips):
        if e.tag == "tripinfo":
            held = float(e.get("departDelay"))
            left = float(e.get("depart"))
            wanted = left - held if left >= 0 else WARM + HOUR + 900 - held
            if WARM <= wanted < WARM + HOUR:
                delay.append(float(e.get("timeLoss")) + max(held, 0))
    trips.unlink()
    return float(np.mean(delay)), len(delay)


def hours(rows):
    """Four-interval windows: busiest before 10:00, busiest from 15:00, quietest in between."""
    windows = [rows[i : i + 4] for i in range(len(rows) - 3) if rows[i + 3][0] - rows[i][0] == 45]
    total = lambda w: sum(sum(r[1:25]) for r in w)  # noqa: E731
    parts = {
        "morning": (max, [w for w in windows if w[3][0] < 600]),
        "midday": (min, [w for w in windows if 600 <= w[0][0] and w[3][0] < 900]),
        "afternoon": (max, [w for w in windows if w[0][0] >= 900]),
    }
    return {name: choose(ws, key=total) for name, (choose, ws) in parts.items() if ws}


def plan_at(schedule, minute):
    return (
        [p for p in schedule if p["start"] <= minute][-1]["plan"]
        if schedule[0]["start"] <= minute
        else schedule[0]["plan"]
    )


def junction(task):
    site, result, seeds = task
    rows_out = []
    newest = site["counts"][-1]["rows"]
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        build_network(folder, site["lanes"], site["speedKmh"])
        for part, window in hours(newest).items():
            for plan_name, schedule in result["plans"].items():
                plan = plan_at(schedule, window[0][0])
                (folder / f"{plan_name}.xml").write_text(
                    program(folder, site["lanes"], plan, result["clearances"])
                )
            for seed in seeds:
                (folder / "r.xml").write_text(vehicles(window, seed * 1000 + site["px"]))
                record = {"px": site["px"], "part": part, "seed": seed}
                done = {}  # plans with the same timings get the same run
                for plan_name in result["plans"]:
                    text = (folder / f"{plan_name}.xml").read_text()
                    if text not in done:
                        done[text] = run(folder, plan_name, seed)
                    record[plan_name], record["vehicles"] = done[text]
                rows_out.append(record)
    return rows_out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sites", type=Path, required=True)
    parser.add_argument("--city", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("data/retime/sumo.json"))
    parser.add_argument("--sample", type=int, default=100)
    parser.add_argument("--seeds", type=int, default=2)
    parser.add_argument(
        "--exclude", type=Path, nargs="*", default=[], help="earlier results to skip"
    )
    parser.add_argument("--jobs", type=int, default=max(2, (os.cpu_count() or 4) - 8))
    parser.add_argument("--shard", default="0/1", help="run part k of n, as k/n")
    args = parser.parse_args()
    sites = {s["px"]: s for s in json.loads(args.sites.read_text(encoding="utf-8"))}
    city = [r for r in json.loads(args.city.read_text(encoding="utf-8")) if "plans" in r]
    city = sorted((r for r in city if r["turnLanesMapped"]), key=lambda r: r["px"])
    seen = {r["px"] for f in args.exclude for r in json.loads(f.read_text(encoding="utf-8"))}
    city = [r for r in city if r["px"] not in seen]
    sample = random.Random(2026).sample(city, min(args.sample, len(city)))
    k, n = map(int, args.shard.split("/"))
    tasks = [(sites[r["px"]], r, range(1, args.seeds + 1)) for r in sample[k::n]]
    with ThreadPoolExecutor(args.jobs) as pool:
        rows = [row for part in pool.map(junction, tasks) for row in part]
    args.output.write_text(json.dumps(rows), encoding="utf-8")
    for name in ("textbook", "sameCycle", "atlas"):
        mean = np.average([r[name] for r in rows], weights=[r["vehicles"] for r in rows])
        print(f"{name:10} {mean:6.2f} s/vehicle over {len(rows)} runs at {len(tasks)} signals")


if __name__ == "__main__":
    main()
