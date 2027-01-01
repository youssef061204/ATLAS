import assert from "node:assert/strict";
import test from "node:test";
import {
  cost,
  daySchedule,
  emptyFlow,
  evaluate,
  limits,
  lostTime,
  optimize,
  planAt,
  problems,
  SIDES,
  webster,
  type Flow,
  type Plan,
  type Site,
} from "./engine.ts";

/** Repeatable random numbers. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomSite(r: () => number): Site {
  const lanes = () => ({
    left: r() < 0.5 ? 1 : 0,
    through: 1 + Math.floor(r() * 3),
    right: r() < 0.2 ? 1 : 0,
  });
  return {
    lanes: { n: lanes(), e: lanes(), s: lanes(), w: lanes() },
    speedKmh: { ns: 40 + 10 * Math.floor(r() * 3), ew: 50 },
  };
}
function randomFlow(r: () => number, size = 1): Flow {
  const f = emptyFlow();
  for (const side of SIDES) {
    f.cars[side] = {
      l: r() * 150 * size,
      t: r() * 700 * size,
      r: r() * 150 * size,
    };
    f.heavy[side].t = r() * 30 * size;
    f.peds[side] = r() * 300;
  }
  return f;
}
const typical: Site = {
  lanes: {
    n: { left: 1, through: 2, right: 0 },
    s: { left: 1, through: 2, right: 0 },
    e: { left: 1, through: 1, right: 0 },
    w: { left: 1, through: 1, right: 0 },
  },
  speedKmh: { ns: 50, ew: 50 },
};

test("every plan leaves time to cross and adds up to its cycle", () => {
  const r = random(1);
  for (let i = 0; i < 150; i++) {
    const site = randomSite(r);
    const flows = [randomFlow(r), randomFlow(r, 1.5)];
    for (const plan of [optimize(flows, site), webster(flows, site)]) {
      assert.deepEqual(problems(plan, site), []);
      assert.ok(plan.cycle >= 50 && plan.cycle <= 140);
    }
  }
});

test("the search finds what trying every green would", () => {
  const r = random(2);
  for (let i = 0; i < 12; i++) {
    const site = { ...typical, cycle: 90, margin: 0 };
    const flows = [randomFlow(r)];
    const lim = limits(site);
    let least = Infinity;
    for (const nsLeft of [0, 6, 8, 10, 12, 15])
      for (const ewLeft of [0, 6, 8, 10, 12, 15]) {
        const room = 90 - lostTime({ nsLeft, ewLeft }, lim) - nsLeft - ewLeft;
        for (let ns = lim.minNs; ns <= room - lim.minEw; ns++)
          least = Math.min(
            least,
            cost({ cycle: 90, nsLeft, ewLeft, ns, ew: room - ns }, flows, site),
          );
      }
    assert.ok(cost(optimize(flows, site), flows, site) <= least * 1.01);
  }
});

test("the textbook plan lengthens its cycle before letting a street jam", () => {
  const one = { left: 0, through: 1, right: 0 };
  const two = { left: 1, through: 2, right: 0 };
  const site: Site = {
    lanes: { n: two, s: two, e: one, w: one },
    speedKmh: { ns: 50, ew: 40 },
  };
  const flow = emptyFlow();
  flow.cars.n.t = 1270;
  flow.cars.s.t = 1180;
  flow.cars.e.t = flow.cars.w.t = 60;
  const plan = webster([flow], site);
  assert.ok(evaluate(plan, flow, site).worstRatio <= 0.9);
  assert.deepEqual(problems(plan, site), []);
});

test("more traffic never lowers a movement's delay, more green never raises it", () => {
  const plan: Plan = { cycle: 90, nsLeft: 0, ns: 45, ewLeft: 0, ew: 35 };
  const delayOf = (cars: number, p = plan) => {
    const f = emptyFlow();
    f.cars.n.t = cars;
    return evaluate(p, f, typical).vehicleDelay;
  };
  for (let v = 100; v < 3000; v += 100)
    assert.ok(delayOf(v + 100) >= delayOf(v));
  for (let g = 20; g < 60; g++)
    assert.ok(
      delayOf(900, { ...plan, ns: g + 1 }) <= delayOf(900, { ...plan, ns: g }),
    );
});

test("matches the capacity manual's delay formula worked by hand", () => {
  // 600 cars an hour in one lane, 40 s of green in an 80 s cycle, 1,805 an hour at full flow.
  const f = emptyFlow();
  f.cars.n.t = 600;
  const site: Site = {
    ...typical,
    lanes: { ...typical.lanes, n: { left: 0, through: 1, right: 0 } },
  };
  const result = evaluate(
    { cycle: 80, nsLeft: 0, ns: 40, ewLeft: 0, ew: 30 },
    f,
    site,
  );
  const capacity = 902.5;
  const x = 600 / capacity;
  const uniform = (0.5 * 80 * 0.25) / (1 - x * 0.5);
  const random = 225 * (x - 1 + Math.sqrt((x - 1) ** 2 + (16 * x) / capacity));
  assert.ok(Math.abs(result.vehicleDelay - uniform - random) < 1e-9);
});

test("keeps a fixed cycle so neighbouring signals stay in step", () => {
  const r = random(3);
  const plan = optimize([randomFlow(r)], { ...typical, cycle: 100 });
  assert.equal(plan.cycle, 100);
});

test("a street that needs more crossing time than the cycle allows is refused", () => {
  assert.throws(() =>
    optimize([emptyFlow()], {
      ...typical,
      crossing: { ns: 80, ew: 80 },
      maxCycle: 120,
    }),
  );
});

test("the day is split where traffic changes, and covers every counted hour", () => {
  const heavy = (busy: "n" | "e") => {
    const f = emptyFlow();
    for (const side of SIDES) f.cars[side] = { l: 40, t: 250, r: 40 };
    f.cars[busy].t = busy === "n" ? 1500 : 800;
    return f;
  };
  const day = Array.from({ length: 48 }, (_, i) => ({
    start: 420 + i * 15,
    flow: heavy(i < 24 ? "n" : "e"),
  }));
  const periods = daySchedule(day, typical);
  assert.ok(periods.length > 1 && periods.length <= 5);
  assert.equal(periods[0].start, 420);
  assert.equal(periods.at(-1)!.end, 420 + 48 * 15);
  periods.slice(1).forEach((p, i) => assert.equal(p.start, periods[i].end));
  assert.equal(periods[1].start, 420 + 24 * 15 - (420 % 60));
  assert.ok(periods[0].plan.ns > periods[1].plan.ns);
  assert.equal(planAt(periods, 10), periods[0].plan);
});
