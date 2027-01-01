import assert from "node:assert/strict";
import test from "node:test";
import { intervals, readCsv, writeCsv } from "./counts.ts";

const row = [450, ...Array.from({ length: 28 }, (_, i) => i + 1)];
const day = intervals([row, [465, ...row.slice(1).reverse()]]);

test("a count survives being written and read back", () => {
  assert.deepEqual(
    readCsv(writeCsv(day)).map(({ start, flow }) => ({ start, flow })),
    day,
  );
});

test("columns can be in any order and trucks and people are optional", () => {
  const names = ["left", "through", "right"].flatMap((t) =>
    ["west", "north", "south", "east"].map((s) => `${s}_${t}`),
  );
  const text = `${names.join(";")};start\r\n${names.map((_, i) => i).join(";")};8:00\r\n`;
  const [hour] = readCsv(text);
  assert.equal(hour.start, 480);
  assert.equal(hour.hours, 1);
  assert.deepEqual(hour.flow.cars.n, { l: 1, t: 5, r: 9 });
  assert.equal(hour.flow.peds.n, 0);
});

test("says what is wrong with a file", () => {
  const good = writeCsv(day);
  assert.throws(() => readCsv(""), /no column named start/);
  assert.throws(() => readCsv(good.replace("north_left,", "x,")), /north_left/);
  assert.throws(() => readCsv(good.replace("07:30", "7.30")), /Row 2/);
  assert.throws(() => readCsv(good.replace("07:45", "07:30")), /same start/);
  assert.throws(() => readCsv(good.replace("07:45", "09:30")), /minutes apart/);
  assert.throws(
    () => readCsv(good.replace("07:30,1,", "07:30,-1,")),
    /should be a number/,
  );
});
