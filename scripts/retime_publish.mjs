/**
 * Writes the files the website's retiming page reads, into frontend/public/retime/.
 *
 *   node scripts/retime_publish.mjs data/retime/sites.json data/retime/city.json
 *
 * index.json lists every signal. counts/K.json holds the newest count of signals whose number
 * leaves K when divided by 40.
 */
import fs from "node:fs";

const [sitesPath, cityPath] = process.argv.slice(2);
const sites = JSON.parse(fs.readFileSync(sitesPath, "utf8"));
const city = new Map(JSON.parse(fs.readFileSync(cityPath, "utf8")).map((r) => [r.px, r]));
const out = new URL("../frontend/public/retime/", import.meta.url);
fs.rmSync(new URL("counts/", out), { recursive: true, force: true });
fs.mkdirSync(new URL("counts/", out), { recursive: true });

const index = [];
const parts = Array.from({ length: 40 }, () => ({}));
for (const s of sites) {
  const newest = s.counts.at(-1);
  const study = city.get(s.px);
  const saved = (name) => study.day.textbook[name] - study.day.atlas[name];
  index.push([
    s.px,
    s.name,
    newest.date,
    study?.day && !study.overloaded ? Math.round(saved("vehicleHours") + saved("pedHours")) : null,
  ]);
  parts[s.px % 40][s.px] = {
    lanes: s.lanes,
    mapped: s.turnLanesMapped,
    speedKmh: s.speedKmh,
    rows: newest.rows,
  };
}
fs.writeFileSync(new URL("index.json", out), JSON.stringify(index));
parts.forEach((part, k) =>
  fs.writeFileSync(new URL(`counts/${k}.json`, out), JSON.stringify(part)),
);
console.log(index.length, "signals");
