"""Join Toronto's turning counts with OpenStreetMap lanes, one record per traffic signal.

python scripts/retime_prepare.py --source data/retime --output data/retime/sites.json

The source folder holds the city's files as published (tmc_raw_data_2010_2019.csv,
tmc_raw_data_2020_2029.csv, traffic-signal-4326.csv) and osm.json, an Overpass answer with the
geometry of every road that has a `lanes` tag. Signals whose approach lanes aren't mapped are left out.
"""

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

SIDES = ["n", "e", "s", "w"]
GRID = {"n": 343, "e": 73, "s": 163, "w": 253}  # Toronto's streets run 17 degrees off north
NEAR, FAR = 30, 65  # metres from the signal: where an approach is read
CELL = 0.002


def lane_split(tags, direction):
    """(left, through, right, mapped) lanes of a road in its `forward` or `backward` direction."""
    oneway = tags.get("oneway") in {"yes", "1", "true"}
    if oneway and direction == "backward":
        return None
    try:
        lanes = int(tags["lanes"])
        each = int(tags.get(f"lanes:{direction}", 0))
    except ValueError:
        return None
    shared = "lanes:both_ways" in tags or "turn:lanes:both_ways" in tags
    if not each:
        each = lanes if oneway else max(1, (lanes - shared) // 2)
    turns = tags.get(f"turn:lanes:{direction}") or (tags.get("turn:lanes") if oneway else None)
    if turns:
        parts = turns.split("|")
        kind = [set(p.replace("slight_", "").replace("sharp_", "").split(";")) for p in parts]
        left = sum(k == {"left"} for k in kind)
        right = sum(k == {"right"} for k in kind)
        return left, max(len(parts) - left - right, 1), right, True
    # An odd number of lanes on a two-way road means a left-turn lane in the middle.
    left = int(shared or (not oneway and lanes >= 3 and lanes % 2 == 1))
    return left, each, 0, False


def build_index(ways):
    index = defaultdict(set)
    for number, way in enumerate(ways):
        for p in way["geometry"]:
            index[int(p["lat"] / CELL), int(p["lon"] / CELL)].add(number)
    return index


def approaches(lat, lon, ways, index):
    """Lanes arriving from each side, from the mapped roads around the signal."""
    found = {}
    scale = 111_320 * math.cos(math.radians(lat))
    cell = int(lat / CELL), int(lon / CELL)
    near = {
        n for a in (-1, 0, 1) for b in (-1, 0, 1) for n in index.get((cell[0] + a, cell[1] + b), ())
    }
    for number in near:
        way = ways[number]
        xy = np.array(
            [((p["lon"] - lon) * scale, (p["lat"] - lat) * 111_320) for p in way["geometry"]]
        )
        # Points every five metres, so that long straight roads are seen too.
        steps = np.hypot(*np.diff(xy, axis=0).T)
        along = np.concatenate([[0], np.cumsum(steps)])
        at = np.arange(0, along[-1] + 2.5, 5)
        x, y = np.interp(at, along, xy[:, 0]), np.interp(at, along, xy[:, 1])
        away = np.hypot(x, y)
        ring = np.flatnonzero((away > NEAR) & (away < FAR))
        for i in ring:
            j = i + 1 if i + 1 < len(at) else i - 1
            outward = (away[j] - away[i]) * (j - i) / 5
            if abs(outward) < 0.8:  # not heading for the signal
                continue
            bearing = math.degrees(math.atan2(x[i], y[i])) % 360
            side = min(SIDES, key=lambda s: abs((bearing - GRID[s] + 180) % 360 - 180))
            if abs((bearing - GRID[side] + 180) % 360 - 180) > 30:
                continue
            split = lane_split(way["tags"], "backward" if outward > 0 else "forward")
            if not split:
                continue
            speed = way["tags"].get("maxspeed", "")
            record = (split[3], sum(split[:3]), split[:3], int(speed) if speed.isdigit() else 50)
            if side not in found or record[:2] > found[side][:2]:
                found[side] = record
    return found


def load_counts(source):
    frames = [
        pd.read_csv(source / name, low_memory=False)
        for name in ("tmc_raw_data_2010_2019.csv", "tmc_raw_data_2020_2029.csv")
    ]
    table = pd.concat(frames, ignore_index=True).dropna(subset=["px"])
    table = table[table.count_date >= "2014"]
    table["minute"] = (
        pd.to_datetime(table.start_time).dt.hour * 60 + pd.to_datetime(table.start_time).dt.minute
    )
    return table


def compact(table):
    """One row per 15 minutes: minute, 12 car turns, 12 heavy turns, 4 pedestrian counts."""
    turns = [(s, t) for s in SIDES for t in "ltr"]
    cars = table[[f"{s}_appr_cars_{t}" for s, t in turns]].fillna(0).to_numpy()
    heavy = sum(
        table[[f"{s}_appr_{kind}_{t}" for s, t in turns]].fillna(0).to_numpy()
        for kind in ("truck", "bus")
    )
    people = table[[f"{s}_appr_peds" for s in SIDES]].fillna(0).to_numpy()
    return np.column_stack([table.minute, cars, heavy, people]).astype(int)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("data/retime"))
    parser.add_argument("--output", type=Path, default=Path("data/retime/sites.json"))
    args = parser.parse_args()
    ways = json.loads((args.source / "osm.json").read_text(encoding="utf-8"))["elements"]
    index = build_index(ways)
    signals = pd.read_csv(args.source / "traffic-signal-4326.csv")
    system = dict(zip(signals.PX.astype(int), signals.SIGNALSYSTEM.fillna(""), strict=True))
    table = load_counts(args.source).sort_values(["px", "count_date", "count_id", "minute"])
    table = table.reset_index(drop=True)
    values = compact(table)
    sites, dropped = [], defaultdict(int)
    for px, group in table.groupby("px"):
        counts = []
        for (_, date), count in group.groupby(["count_id", "count_date"]):
            # Weekday counts that cover both rush hours, with no interval repeated.
            weekday = pd.Timestamp(date).dayofweek < 5
            if weekday and len(count) >= 32 and count.minute.is_unique:
                counts.append({"date": date, "rows": values[count.index].tolist()})
        if not counts:
            dropped["no full weekday count"] += 1
            continue
        counts.sort(key=lambda c: c["date"])
        first = group.iloc[-1]
        legs = approaches(first.latitude, first.longitude, ways, index)
        last = np.array(counts[-1]["rows"])[:, 1:25].sum(axis=0)
        used = {
            s: last[i * 3 : i * 3 + 3].sum() + last[12 + i * 3 : 15 + i * 3].sum()
            for i, s in enumerate(SIDES)
        }
        busy = [s for s in SIDES if used[s] > 0.02 * sum(used.values())]
        if sum(s in "ns" for s in busy) == 0 or sum(s in "ew" for s in busy) == 0:
            dropped["no crossing traffic"] += 1
            continue
        if any(s not in legs for s in busy):
            dropped["approach lanes not mapped"] += 1
            continue
        speed = {
            name: max([legs[s][3] for s in name if s in legs] or [50]) for name in ("ns", "ew")
        }
        sites.append(
            {
                "px": int(px),
                "name": first.location_name,
                "lat": round(float(first.latitude), 6),
                "lon": round(float(first.longitude), 6),
                "system": system.get(int(px), ""),
                "lanes": {
                    s: dict(
                        zip(
                            ("left", "through", "right"),
                            legs[s][2] if s in legs else (0, 1, 0),
                            strict=True,
                        )
                    )
                    for s in SIDES
                },
                "turnLanesMapped": all(legs[s][0] or legs[s][1] == 1 for s in busy),
                "speedKmh": speed,
                "counts": counts,
            }
        )
    args.output.write_text(json.dumps(sites, separators=(",", ":")), encoding="utf-8")
    years = [
        s
        for s in sites
        if (pd.Timestamp(s["counts"][-1]["date"]) - pd.Timestamp(s["counts"][0]["date"])).days > 365
    ]
    print(
        f"{len(sites)} signals, {sum(s['turnLanesMapped'] for s in sites)} with turn lanes mapped"
    )
    print(f"{len(years)} counted again more than a year later; left out: {dict(dropped)}")


if __name__ == "__main__":
    main()
