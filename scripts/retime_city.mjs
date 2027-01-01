/**
 * Plans every counted signal from an older count and scores the plan on its newest count.
 *
 *   node scripts/retime_city.mjs data/retime/sites.json data/retime/city.json
 *
 * The comparison is the textbook method with three plans a day, from the same older count, under the
 * same pedestrian and clearance limits. Counts from March 2020 to December 2021 are never used to plan.
 */
import fs from "node:fs";
import os from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import {
  cost,
  limits,
  daySchedule,
  dayTotals,
  evaluate,
  optimize,
  planAt,
  problems,
  textbookDay,
} from "../frontend/lib/retime/engine.ts";
import { intervals } from "../frontend/lib/retime/counts.ts";

const DAY = 86400000;
const unusual = (date) => date >= "2020-03-13" && date < "2022-01-01";

/** Vehicles arriving from each side over the day. */
const arrivals = (rows) =>
  [0, 1, 2, 3].map((i) =>
    rows.reduce((sum, r) => {
      for (const at of [1, 13]) for (let j = 0; j < 3; j++) sum += r[at + i * 3 + j];
      return sum;
    }, 0),
  );

/** True when an older count only makes sense with its streets the other way round. */
export function turned(older, newest) {
  const share = (x) => x.map((v) => v / x.reduce((a, b) => a + b, 0));
  const a = share(arrivals(older));
  const b = share(arrivals(newest));
  const gap = (turn) => b.reduce((sum, v, i) => sum + Math.abs(v - a[(i + turn) % 4]), 0);
  return Math.min(gap(1), gap(3)) < gap(0) / 2;
}

export function study(record) {
  const newest = record.counts.at(-1);
  const older = record.counts
    .filter(
      (c) => !unusual(c.date) && Date.parse(newest.date) - Date.parse(c.date) > 365 * DAY,
    )
    .at(-1);
  if (!older || unusual(newest.date)) return null;
  const site = { lanes: record.lanes, speedKmh: record.speedKmh, ...workerData?.options };
  if (turned(older.rows, newest.rows))
    return { px: record.px, skipped: "The older count has its streets swapped." };
  const before = intervals(older.rows);
  const after = intervals(newest.rows);
  let plans;
  try {
    plans = { textbook: textbookDay(before, site), atlas: daySchedule(before, site) };
    // Same cycle lengths as the textbook plans: only the green time is shared out differently.
    plans.sameCycle = plans.textbook.map((p) => {
      const flows = before
        .filter((i) => i.start >= p.start && i.start < p.end)
        .map((i) => i.flow);
      const fixed = { ...site, cycle: p.plan.cycle };
      const found = optimize(flows, fixed);
      return { ...p, plan: cost(found, flows, fixed) <= cost(p.plan, flows, fixed) ? found : p.plan };
    });
  } catch (error) {
    return { px: record.px, skipped: String(error.message) };
  }
  const unsafe = Object.values(plans).flat().flatMap((p) => problems(p.plan, site));
  return {
    px: record.px,
    name: record.name,
    lat: record.lat,
    lon: record.lon,
    system: record.system,
    turnLanesMapped: record.turnLanesMapped,
    plannedFrom: older.date,
    testedOn: newest.date,
    unsafe,
    clearances: limits(site),
    plans,
    // More traffic than green at some point of the day, under either plan.
    overloaded: [plans.textbook, plans.atlas].some((schedule) =>
      after.some((i) => evaluate(planAt(schedule, i.start), i.flow, site).worstRatio > 1),
    ),
    day: Object.fromEntries(
      Object.entries(plans).map(([name, schedule]) => [name, dayTotals(schedule, after, site)]),
    ),
  };
}

if (isMainThread && process.argv[1]?.endsWith("retime_city.mjs")) {
  const [source, output, extra] = process.argv.slice(2);
  const options = extra ? JSON.parse(extra) : {};
  const size = Math.max(1, Math.min(16, os.cpus().length - 4));
  const parts = await Promise.all(
    Array.from(
      { length: size },
      (_, index) =>
        new Promise((resolve, reject) =>
          new Worker(new URL(import.meta.url), { workerData: { source, index, size, options } })
            .on("message", resolve)
            .on("error", reject),
        ),
    ),
  );
  const all = parts.flat().sort((a, b) => a.px - b.px);
  fs.writeFileSync(output, JSON.stringify(all));
  const done = all.filter((r) => !r.skipped);
  const sum = (name, key) => done.reduce((s, r) => s + r.day[name][key], 0);
  for (const name of ["textbook", "sameCycle", "atlas"]) {
    const vehicles = sum(name, "vehicles");
    const wins = done.filter((r) => r.day[name].vehicleHours < r.day.textbook.vehicleHours).length;
    console.log(
      name.padEnd(10),
      `${((sum(name, "vehicleHours") * 3600) / vehicles).toFixed(2)} s/vehicle,`,
      `${((sum(name, "pedHours") * 3600) / sum(name, "peds")).toFixed(2)} s/pedestrian,`,
      `lower vehicle delay at ${wins} of ${done.length}`,
    );
  }
  console.log("skipped", all.length - done.length, "unsafe plans", done.filter((r) => r.unsafe.length).length);
} else if (!isMainThread) {
  const { source, index, size } = workerData;
  const records = JSON.parse(fs.readFileSync(source, "utf8"));
  parentPort.postMessage(
    records
      .filter((_, i) => i % size === index)
      .map(study)
      .filter(Boolean),
  );
}
