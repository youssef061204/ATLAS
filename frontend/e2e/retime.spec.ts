import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("retime", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/retime?signal=119");
    await expect(
      page.getByRole("heading", { name: "Avenue Rd / Lawrence Ave W" }),
    ).toBeVisible();
  });

  test("plans a searched Toronto signal and saves its timing sheet", async ({
    page,
  }) => {
    await page.getByLabel("Find a Toronto signal").fill("bathurst finch");
    await page.getByRole("button", { name: /Bathurst St .*Finch/ }).click();
    await expect(
      page.getByRole("heading", { name: /Bathurst St .*Finch/ }),
    ).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save as CSV" }).click();
    const sheet = readFileSync(await (await download).path(), "utf8");
    const [header, first] = sheet.split("\n").map((line) => line.split(","));
    const row = Object.fromEntries(header.map((name, i) => [name, first[i]]));
    for (const street of ["north_south", "east_west"])
      expect(Number(row[`${street}_green`])).toBeGreaterThanOrEqual(
        Number(row.walk) + Number(row[`${street}_flashing_hand`]),
      );
  });

  test("the downloaded count can be uploaded again", async ({ page }) => {
    const wait = page.locator("dd").first();
    const before = await wait.textContent();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /as a template/ }).click();
    await page
      .locator("input[type=file]")
      .setInputFiles(await (await download).path());
    await expect(page.getByText("Your count,")).toBeVisible();
    await expect(wait).toHaveText(before!);
  });

  test("explains a bad file and an unsafe current timing", async ({ page }) => {
    await page.locator("input[type=file]").setInputFiles({
      name: "bad.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("start\n07:00"),
    });
    await expect(page.locator("main").getByRole("alert")).toContainText(
      "no column named",
    );
    await page.getByRole("button", { name: "Enter current timing" }).click();
    await page.getByLabel("North–south green").fill("10");
    await expect(page.getByText(/People crossing need \d+ s/)).toBeVisible();
    await expect(page.getByText("Your current timing:").first()).toBeVisible();
  });

  test("fits a phone and has no accessibility faults", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    const found = await new AxeBuilder({ page }).include("main").analyze();
    expect(
      found.violations.filter((v) =>
        ["serious", "critical"].includes(v.impact ?? ""),
      ),
    ).toEqual([]);
  });
});
