/** Reads turning counts: the compact rows published with the site, and CSV files people bring. */
import { emptyFlow, SIDES, type Interval } from "./engine.ts";

/** Minute, 12 car turns, 12 heavy turns, 4 pedestrian counts, for 15 minutes. */
export type CountRow = number[];
const TURNS = ["l", "t", "r"] as const;
const NAMES = { l: "left", t: "through", r: "right" };
const STREETS = { n: "north", e: "east", s: "south", w: "west" };

export function intervals(rows: CountRow[]): Interval[] {
  return rows.map((row) => {
    const flow = emptyFlow();
    SIDES.forEach((side, i) => {
      TURNS.forEach((turn, j) => {
        flow.cars[side][turn] = row[1 + i * 3 + j] * 4;
        flow.heavy[side][turn] = row[13 + i * 3 + j] * 4;
      });
      flow.peds[side] = row[25 + i] * 4;
    });
    return { start: row[0], flow };
  });
}

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

const columns = [
  ...SIDES.flatMap((s) =>
    TURNS.map((t) => ({
      name: `${STREETS[s]}_${NAMES[t]}`,
      kind: "cars" as const,
      s,
      t,
    })),
  ),
  ...SIDES.flatMap((s) =>
    TURNS.map((t) => ({
      name: `${STREETS[s]}_${NAMES[t]}_trucks`,
      kind: "heavy" as const,
      s,
      t,
    })),
  ),
  ...SIDES.map((s) => ({
    name: `${STREETS[s]}_people_crossing`,
    kind: "peds" as const,
    s,
    t: "l" as const,
  })),
];

/** The same count as a CSV that `readCsv` accepts, so it doubles as the template. */
export function writeCsv(day: Interval[]) {
  return [
    ["start", ...columns.map((c) => c.name)].join(","),
    ...day.map((i) =>
      [
        clock(i.start),
        ...columns.map((c) =>
          Math.round(
            (c.kind === "peds" ? i.flow.peds[c.s] : i.flow[c.kind][c.s][c.t]) *
              (i.hours ?? 0.25),
          ),
        ),
      ].join(","),
    ),
  ].join("\n");
}

/**
 * Reads a count with one row per interval. Columns can be in any order. The turn columns are
 * required. Trucks and people crossing count as zero when their columns are missing.
 */
export function readCsv(text: string): Interval[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const split = (line: string) =>
    line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
  const header = split(lines[0] ?? "").map((c) => c.toLowerCase());
  const at = (name: string) => header.indexOf(name);
  const missing = ["start", ...columns.slice(0, 12).map((c) => c.name)].filter(
    (name) => at(name) < 0,
  );
  if (missing.length)
    throw new Error(`The file has no column named ${missing.join(", ")}.`);
  if (lines.length < 2) throw new Error("The file has no count rows.");
  const rows = lines.slice(1).map((line, k) => {
    const cells = split(line);
    const time = /^(\d{1,2}):(\d{2})/.exec(cells[at("start")]);
    const start = time ? Number(time[1]) * 60 + Number(time[2]) : NaN;
    if (!time || start >= 1440 || Number(time[2]) > 59)
      throw new Error(`Row ${k + 2}: the start time should look like 07:45.`);
    return { cells, start, line: k + 2 };
  });
  rows.sort((a, b) => a.start - b.start);
  const gaps = rows.slice(1).map((r, k) => r.start - rows[k].start);
  if (gaps.some((g) => g <= 0))
    throw new Error("Two rows have the same start time.");
  const minutes = gaps.length ? Math.min(...gaps) : 60;
  if (minutes > 60 || 60 % minutes)
    throw new Error("Rows should be 5, 10, 15, 20, 30 or 60 minutes apart.");
  const day = rows.map(({ cells, start, line }) => {
    const flow = emptyFlow();
    for (const c of columns) {
      const index = at(c.name);
      if (index < 0) continue;
      const value = cells[index] ? Number(cells[index]) : 0;
      if (!Number.isFinite(value) || value < 0)
        throw new Error(
          `Row ${line}: ${c.name} should be a number, not “${cells[index]}”.`,
        );
      const hourly = (value * 60) / minutes;
      if (c.kind === "peds") flow.peds[c.s] = hourly;
      else flow[c.kind][c.s][c.t] = hourly;
    }
    return { start, flow, hours: minutes / 60 };
  });
  if (
    !day.some((i) =>
      columns.some((c) => c.kind === "cars" && i.flow.cars[c.s][c.t] > 0),
    )
  )
    throw new Error("Every vehicle count in the file is zero.");
  return day;
}
