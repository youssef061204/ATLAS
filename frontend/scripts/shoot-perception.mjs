// Screenshots of the perception pages at several widths: node scripts/shoot-perception.mjs OUT_DIR [path] [widths]
import { chromium } from "@playwright/test";
const [out, path = "/perception?t=13.3", widths = "1440"] =
  process.argv.slice(2);
const browser = await chromium
  .launch({ channel: "chrome" })
  .catch(() => chromium.launch());
for (const width of widths.split(",").map(Number)) {
  const page = await browser.newPage({
    viewport: {
      width,
      height:
        width < 700 ? 844 : width < 1100 ? 1024 : Math.round((width * 9) / 16),
    },
  });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(
    (process.env.ATLAS_WEB_URL || "http://127.0.0.1:3000") + path,
    { waitUntil: "load" },
  );
  await page.waitForTimeout(Number(process.env.WAIT) || 2500);
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  await page.screenshot({ path: `${out}/shot-${width}.png` });
  console.log(width, "overflow", wide, "errors", errors.slice(0, 3));
  await page.close();
}
await browser.close();
