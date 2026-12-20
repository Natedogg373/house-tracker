const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const CHROME =
  process.env.CHROME_PATH ||
  ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/local/bin/google-chrome"].find((p) =>
    fs.existsSync(p)
  );

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(port, attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`Server on ${port} did not become ready`);
}

describe("loan calculator UI (Playwright)", () => {
  let tmpRoot;
  let serverProc;
  let port;
  let browser;
  let chromium;

  before(async () => {
    if (!CHROME) {
      throw new Error("google-chrome not found; set CHROME_PATH for loan calculator UI tests");
    }
    ({ chromium } = await import("playwright-core"));

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ht-loan-ui-"));
    port = 4500 + (process.pid % 400);

    serverProc = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
        USE_SAMPLE_DATA: "true",
        HOUSES_DB_PATH: path.join(tmpRoot, "houses.db"),
        SURVEY_DB_PATH: path.join(tmpRoot, "survey.db"),
        GIT_PULL_ENABLED: "false",
        GEOCODE_PREFETCH: "false",
        GEOCODE_CACHE_PATH: path.join(tmpRoot, "geocode.json"),
        RANKINGS_PATH: path.join(tmpRoot, "rankings.json"),
        INTEREST_PATH: path.join(tmpRoot, "interest.json"),
        GEOFENCES_PATH: path.join(tmpRoot, "geofences.json"),
        PREREQUISITES_PATH: path.join(tmpRoot, "prerequisites.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let bootLog = "";
    serverProc.stdout.on("data", (d) => {
      bootLog += d;
    });
    serverProc.stderr.on("data", (d) => {
      bootLog += d;
    });

    try {
      await waitForServer(port);
    } catch (err) {
      throw new Error(`${err.message}\n${bootLog.slice(-1200)}`);
    }

    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
    });
  });

  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await sleep(200);
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function openLoanPage(width = 1280) {
    const context = await browser.newContext({
      viewport: { width, height: width < 600 ? 844 : 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/loan-calculator`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForSelector("#loan-calculator-page", { timeout: 8000 });
    await page.waitForFunction(() => Boolean(window.__loanCalculator?.getSchedule), { timeout: 8000 });
    // Clear persisted state so tests start from defaults.
    await page.evaluate(() => {
      localStorage.removeItem("house-tracker:loan-calculator");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__loanCalculator?.getSchedule), { timeout: 8000 });
    await page.waitForSelector("#loan-schedule-body tr", { timeout: 8000 });
    return { context, page };
  }

  it("loads the Loan Calculator tab with summary and schedule", async () => {
    const { context, page } = await openLoanPage();
    const title = await page.locator("h1").first().textContent();
    assert.match(title || "", /Loan Calculator/);

    const navCurrent = await page.locator('#site-nav a[aria-current="page"]').textContent();
    assert.match(navCurrent || "", /Loan Calculator/);

    const rowCount = await page.locator("#loan-schedule-body tr").count();
    assert.ok(rowCount > 12, `expected amortization rows, got ${rowCount}`);

    const metrics = await page.locator("#loan-summary-metrics .metric").count();
    assert.ok(metrics >= 6, `expected summary metrics, got ${metrics}`);

    const piText = await page.locator("#loan-pi-value").textContent();
    assert.ok(piText && piText !== "—");

    await context.close();
  });

  it("adjusts loan amount and monthly budget via inputs", async () => {
    const { context, page } = await openLoanPage();

    const before = await page.evaluate(() => window.__loanCalculator.getSchedule().summary.totalMonths);

    await page.fill("#loan-amount", "350000");
    await page.fill("#loan-budget", "5500");
    await page.locator("#loan-budget").dispatchEvent("input");
    await sleep(200);

    const after = await page.evaluate(() => ({
      amount: window.__loanCalculator.getState().loanAmount,
      budget: window.__loanCalculator.getState().monthlyBudget,
      months: window.__loanCalculator.getSchedule().summary.totalMonths,
      extra: window.__loanCalculator.getSchedule().summary.totalExtraPaydown,
    }));

    assert.equal(after.amount, 350000);
    assert.equal(after.budget, 5500);
    assert.ok(after.extra > 0);
    assert.ok(after.months < before || after.months < 360);

    // Range slider stays paired with the number input.
    await page.locator("#loan-amount-range").evaluate((el) => {
      el.value = "400000";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await sleep(150);
    const paired = await page.evaluate(() => ({
      stateAmount: window.__loanCalculator.getState().loanAmount,
      inputValue: document.querySelector("#loan-amount").value,
    }));
    assert.equal(paired.stateAmount, 400000);
    assert.equal(paired.inputValue, "400000");

    await context.close();
  });

  it("edits a month budget inline and recalculates the schedule", async () => {
    const { context, page } = await openLoanPage();

    const before = await page.evaluate(() => {
      const schedule = window.__loanCalculator.getSchedule();
      return {
        months: schedule.summary.totalMonths,
        month1Extra: schedule.months[0]?.extraPaydown || 0,
      };
    });

    const budgetInput = page.locator('#loan-schedule-body tr[data-month="1"] input[data-field="budget"]');
    await budgetInput.fill("12000");
    await budgetInput.dispatchEvent("change");
    await sleep(250);

    const after = await page.evaluate(() => {
      const schedule = window.__loanCalculator.getSchedule();
      const state = window.__loanCalculator.getState();
      return {
        months: schedule.summary.totalMonths,
        month1Budget: schedule.months[0]?.monthlyBudget,
        month1Extra: schedule.months[0]?.extraPaydown || 0,
        customized: schedule.months[0]?.customized,
        override: state.monthBudgetOverrides["1"],
      };
    });

    assert.equal(after.month1Budget, 12000);
    assert.equal(after.override, 12000);
    assert.equal(after.customized, true);
    assert.ok(after.month1Extra > before.month1Extra);
    assert.ok(after.months <= before.months);

    const rowClass = await page.locator('#loan-schedule-body tr[data-month="1"]').getAttribute("class");
    assert.match(rowClass || "", /is-customized/);

    await context.close();
  });

  it("auto-calculates Dallas property tax from loan + $200k and updates live", async () => {
    const { context, page } = await openLoanPage();

    const before = await page.evaluate(() => {
      const state = window.__loanCalculator.getState();
      const tax = window.__loanCalculator.monthlyPropertyTaxFromLoan(state.loanAmount);
      return {
        auto: state.propertyTaxAuto,
        loan: state.loanAmount,
        tax: state.propertyTax,
        expected: tax,
        houseValueText: document.querySelector("#loan-house-value")?.textContent || "",
      };
    });
    assert.equal(before.auto, true);
    assert.equal(before.tax, before.expected);
    assert.match(before.houseValueText, /\$/);

    await page.fill("#loan-amount", "500000");
    await page.locator("#loan-amount").dispatchEvent("input");
    await sleep(200);

    const after = await page.evaluate(() => {
      const state = window.__loanCalculator.getState();
      return {
        loan: state.loanAmount,
        tax: state.propertyTax,
        expected: window.__loanCalculator.monthlyPropertyTaxFromLoan(500000),
        houseValue: window.__loanCalculator.estimatedHouseValue(500000),
        inputTax: Number(document.querySelector("#loan-property-tax").value),
        scheduleTax: window.__loanCalculator.getSchedule().months[0]?.propertyTax,
      };
    });
    assert.equal(after.loan, 500000);
    assert.equal(after.houseValue, 700000);
    assert.equal(after.tax, after.expected);
    assert.equal(after.inputTax, after.expected);
    assert.equal(after.scheduleTax, after.expected);
    assert.notEqual(after.tax, before.tax);

    // Manual override detaches auto link.
    await page.locator("#loan-property-tax").evaluate((el) => {
      el.removeAttribute("readonly");
    });
    await page.fill("#loan-property-tax", "800");
    await page.locator("#loan-property-tax").dispatchEvent("input");
    await sleep(200);

    const manual = await page.evaluate(() => {
      const state = window.__loanCalculator.getState();
      return { auto: state.propertyTaxAuto, tax: state.propertyTax };
    });
    assert.equal(manual.auto, false);
    assert.equal(manual.tax, 800);

    await page.fill("#loan-amount", "550000");
    await page.locator("#loan-amount").dispatchEvent("input");
    await sleep(150);
    const stayed = await page.evaluate(() => window.__loanCalculator.getState().propertyTax);
    assert.equal(stayed, 800);

    // Re-enable auto.
    await page.check("#loan-tax-auto");
    await sleep(200);
    const relinked = await page.evaluate(() => {
      const state = window.__loanCalculator.getState();
      return {
        auto: state.propertyTaxAuto,
        tax: state.propertyTax,
        expected: window.__loanCalculator.monthlyPropertyTaxFromLoan(state.loanAmount),
      };
    });
    assert.equal(relinked.auto, true);
    assert.equal(relinked.tax, relinked.expected);

    await context.close();
  });

  it("migrates v1 localStorage static tax onto Dallas auto-tax on load", async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/loan-calculator`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForFunction(() => Boolean(window.__loanCalculator?.getSchedule), { timeout: 8000 });

    await page.evaluate(() => {
      localStorage.setItem(
        "house-tracker:loan-calculator",
        JSON.stringify({
          loanAmount: 420000,
          monthlyBudget: 4500,
          aprPercent: 6.5,
          termYears: 30,
          startYear: 2026,
          startMonth: 4,
          insurance: 150,
          propertyTax: 400,
          utilities: 250,
          hoaOther: 0,
          rangeRules: [],
          recurringLumps: [],
          monthBudgetOverrides: {},
          monthLumpOverrides: {},
        })
      );
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__loanCalculator?.getSchedule), { timeout: 8000 });

    const migrated = await page.evaluate(() => {
      const state = window.__loanCalculator.getState();
      return {
        auto: state.propertyTaxAuto,
        rate: state.dallasTaxRatePercent,
        tax: state.propertyTax,
        expected: window.__loanCalculator.monthlyPropertyTaxFromLoan(420000),
        checked: document.querySelector("#loan-tax-auto")?.checked,
      };
    });
    assert.equal(migrated.auto, true);
    assert.equal(migrated.checked, true);
    assert.equal(migrated.rate, 2.15);
    assert.equal(migrated.tax, migrated.expected);
    assert.notEqual(migrated.tax, 400);

    await context.close();
  });

  it("has no horizontal page overflow at mobile width", async () => {
    const { context, page } = await openLoanPage(375);
    await sleep(400);

    const metrics = await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      return {
        scrollWidth: Math.max(doc.scrollWidth, body.scrollWidth),
        innerWidth: window.innerWidth,
      };
    });

    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth + 1,
      `/loan-calculator @ 375px overflow: scrollWidth=${metrics.scrollWidth} innerWidth=${metrics.innerWidth}`
    );

    // Table itself may scroll horizontally inside .table-scroll without growing the page.
    const tableScroll = await page.evaluate(() => {
      const scroller = document.querySelector(".loan-table-scroll");
      if (!scroller) return null;
      return {
        clientWidth: scroller.clientWidth,
        scrollWidth: scroller.scrollWidth,
        pageScrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        innerWidth: window.innerWidth,
      };
    });
    assert.ok(tableScroll);
    assert.ok(tableScroll.pageScrollWidth <= tableScroll.innerWidth + 1);

    await context.close();
  });
});
