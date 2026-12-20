const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");

async function loadMath() {
  return import(pathToFileURL(path.join(root, "public/js/loan-math.js")).href);
}

describe("loan-math", () => {
  it("computes a standard 30-year P&I payment and Month-1 principal/interest split", async () => {
    const math = await loadMath();
    const payment = math.standardPiPayment(400000, 6, 30);
    // Classic approximation: ~$2398.20
    assert.ok(payment > 2390 && payment < 2410, `payment=${payment}`);

    const { months, summary, standardPi } = math.buildLoanSchedule({
      loanAmount: 400000,
      aprPercent: 6,
      termYears: 30,
      startYear: 2026,
      startMonth: 3,
      monthlyBudget: 2398.2, // roughly equal to P&I only → little/no extra
      insurance: 0,
      propertyTax: 0,
      utilities: 0,
      hoaOther: 0,
    });

    assert.equal(standardPi, payment);
    assert.equal(months.length, 360);
    const m1 = months[0];
    assert.equal(m1.label, "Mar 2026");
    assert.ok(m1.regularInterest > 0);
    assert.ok(m1.regularPrincipal > 0);
    assert.equal(math.roundCents(m1.regularPrincipal + m1.regularInterest), standardPi);
    // Interest on month 1 = balance * r
    assert.equal(m1.regularInterest, math.roundCents(400000 * 0.06 / 12));
    assert.equal(summary.month1Interest, m1.regularInterest);
    assert.equal(summary.month1Principal, m1.regularPrincipal);
    assert.equal(months[months.length - 1].remainingBalance, 0);
  });

  it("warns on budget shortfall and treats extra paydown as $0", async () => {
    const math = await loadMath();
    const result = math.buildLoanSchedule({
      loanAmount: 300000,
      aprPercent: 5,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 500,
      insurance: 100,
      propertyTax: 200,
      utilities: 100,
      hoaOther: 0,
    });

    assert.ok(result.shortfall);
    assert.equal(result.shortfall.active, true);
    assert.ok(result.shortfall.amount > 0);
    assert.ok(result.shortfall.knownCosts > 500);
    assert.equal(result.summary.totalExtraPaydown, 0);
    for (const row of result.months.slice(0, 5)) {
      assert.equal(row.extraPaydown, 0);
    }
    // Still amortizes on the standard schedule length.
    assert.equal(result.months.length, 360);
  });

  it("applies extra monthly paydown and reports time/interest saved", async () => {
    const math = await loadMath();
    const result = math.buildLoanSchedule({
      loanAmount: 300000,
      aprPercent: 6,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 4000,
      insurance: 100,
      propertyTax: 200,
      utilities: 100,
      hoaOther: 0,
    });

    assert.equal(result.shortfall, null);
    assert.ok(result.summary.totalMonths < 360);
    assert.ok(result.summary.monthsSaved > 0);
    assert.ok(result.summary.interestSaved > 0);
    assert.ok(result.summary.totalExtraPaydown > 0);
    assert.equal(result.summary.standardTotalMonths, 360);
    assert.equal(result.months[result.months.length - 1].remainingBalance, 0);

    const m1 = result.months[0];
    const known = math.roundCents(m1.regularPi + m1.otherCosts);
    assert.equal(m1.extraFromBudget, math.roundCents(Math.max(0, 4000 - known)));
    assert.ok(m1.extraPaydown > 0);
  });

  it("respects per-month budget overrides and recalculates forward", async () => {
    const math = await loadMath();
    const base = math.buildLoanSchedule({
      loanAmount: 250000,
      aprPercent: 5.5,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 2500,
      insurance: 50,
      propertyTax: 100,
      utilities: 50,
    });

    const boosted = math.buildLoanSchedule({
      loanAmount: 250000,
      aprPercent: 5.5,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 2500,
      insurance: 50,
      propertyTax: 100,
      utilities: 50,
      monthBudgetOverrides: { 1: 8000, 2: 8000, 3: 8000 },
    });

    assert.equal(boosted.months[0].monthlyBudget, 8000);
    assert.equal(boosted.months[0].customized, true);
    assert.ok(boosted.months[0].extraPaydown > base.months[0].extraPaydown);
    assert.ok(boosted.summary.totalMonths < base.summary.totalMonths);
    assert.ok(boosted.summary.interestSaved >= base.summary.interestSaved);
  });

  it("applies month-range budget rules beneath per-month overrides", async () => {
    const math = await loadMath();
    const result = math.buildLoanSchedule({
      loanAmount: 200000,
      aprPercent: 4,
      termYears: 15,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 3000,
      insurance: 0,
      propertyTax: 0,
      utilities: 0,
      rangeRules: [{ fromMonth: 1, toMonth: 12, budget: 5000 }],
      monthBudgetOverrides: { 6: 9000 },
    });

    assert.equal(result.months[0].monthlyBudget, 5000);
    assert.equal(result.months[5].monthlyBudget, 9000);
    assert.equal(result.months[12].monthlyBudget, 3000); // month 13 → base
    assert.equal(result.months[0].customized, true);
    assert.equal(result.months[5].customized, true);
  });

  it("adds recurring calendar-month lump sums (e.g. every March)", async () => {
    const math = await loadMath();
    const result = math.buildLoanSchedule({
      loanAmount: 180000,
      aprPercent: 5,
      termYears: 30,
      startYear: 2026,
      startMonth: 1, // Jan
      monthlyBudget: 1200, // roughly near P&I-only so lump is the main extra
      insurance: 0,
      propertyTax: 0,
      utilities: 0,
      recurringLumps: [{ calendarMonth: 3, amount: 5000 }],
    });

    const marchRows = result.months.filter((m) => m.calendarMonth === 3);
    assert.ok(marchRows.length >= 1);
    for (const row of marchRows) {
      assert.ok(row.lumpSum >= 5000 || row.extraPaydown > 0);
      // Early March rows should still have room for the full bonus.
      if (row.startingBalance > 5000) {
        assert.ok(row.lumpSum === 5000 || row.extraPaydown >= 5000);
      }
    }

    const jan = result.months.find((m) => m.calendarMonth === 1);
    assert.equal(jan.lumpSum, 0);
  });

  it("clamps the final month so balance reaches exactly $0", async () => {
    const math = await loadMath();
    const result = math.buildLoanSchedule({
      loanAmount: 50000,
      aprPercent: 3,
      termYears: 5,
      startYear: 2026,
      startMonth: 6,
      monthlyBudget: 5000,
      insurance: 10,
      propertyTax: 10,
      utilities: 10,
    });

    const last = result.months[result.months.length - 1];
    assert.equal(last.remainingBalance, 0);
    assert.ok(last.totalPaid > 0);
    // Extra + principal should not exceed what was left after interest accounting.
    assert.ok(last.regularPrincipal + last.extraPaydown <= last.startingBalance + 0.01);
  });

  it("defaults start month to current or next month around mid-month", async () => {
    const math = await loadMath();
    const early = math.defaultStartMonthYear(new Date(2026, 2, 10)); // March 10
    assert.deepEqual(early, { year: 2026, month: 3 });

    const late = math.defaultStartMonthYear(new Date(2026, 2, 20)); // March 20 → April
    assert.deepEqual(late, { year: 2026, month: 4 });

    const yearEnd = math.defaultStartMonthYear(new Date(2026, 11, 28)); // Dec 28 → Jan 2027
    assert.deepEqual(yearEnd, { year: 2027, month: 1 });
  });

  it("includes optional HOA/other in known costs", async () => {
    const math = await loadMath();
    const without = math.buildLoanSchedule({
      loanAmount: 200000,
      aprPercent: 5,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 2500,
      insurance: 100,
      propertyTax: 100,
      utilities: 100,
      hoaOther: 0,
    });
    const withHoa = math.buildLoanSchedule({
      loanAmount: 200000,
      aprPercent: 5,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 2500,
      insurance: 100,
      propertyTax: 100,
      utilities: 100,
      hoaOther: 200,
    });
    assert.equal(withHoa.otherCosts, without.otherCosts + 200);
    assert.ok(withHoa.months[0].extraPaydown < without.months[0].extraPaydown);
  });

  it("estimates house value as loan + $200k and Dallas monthly property tax", async () => {
    const math = await loadMath();
    assert.equal(math.LOAN_DOWN_PAYMENT_EQUITY, 200000);
    assert.equal(math.DALLAS_PROPERTY_TAX_RATE, 0.0215);
    assert.equal(math.estimatedHouseValue(450000), 650000);

    // (450000 + 200000) * 0.0215 / 12 = 1164.583… → 1164.58
    const monthly = math.monthlyPropertyTaxFromLoan(450000);
    assert.equal(monthly, math.roundCents((650000 * 0.0215) / 12));
    assert.equal(monthly, 1164.58);

    const steeper = math.monthlyPropertyTaxFromLoan(500000, 0.022);
    assert.equal(steeper, math.roundCents((700000 * 0.022) / 12));
  });

  it("migrates v1 localStorage (static property tax) onto Dallas auto-tax", async () => {
    const math = await loadMath();
    const migrated = math.migrateLoanCalculatorState({
      loanAmount: 400000,
      monthlyBudget: 4500,
      propertyTax: 400, // old static default
      insurance: 150,
      utilities: 250,
      // no propertyTaxAuto / dallasTaxRatePercent — v1 shape
    });

    assert.equal(migrated.propertyTaxAuto, true);
    assert.equal(migrated.dallasTaxRatePercent, 2.15);
    assert.equal(migrated.propertyTax, math.monthlyPropertyTaxFromLoan(400000));
    assert.notEqual(migrated.propertyTax, 400);

    const manual = math.migrateLoanCalculatorState({
      loanAmount: 400000,
      propertyTax: 900,
      propertyTaxAuto: false,
      dallasTaxRatePercent: 2.0,
    });
    assert.equal(manual.propertyTaxAuto, false);
    assert.equal(manual.propertyTax, 900);
  });

  it("recalculates schedule known costs when auto Dallas tax follows loan amount", async () => {
    const math = await loadMath();
    const loanAmount = 350000;
    const propertyTax = math.monthlyPropertyTaxFromLoan(loanAmount);
    const result = math.buildLoanSchedule({
      loanAmount,
      aprPercent: 6,
      termYears: 30,
      startYear: 2026,
      startMonth: 1,
      monthlyBudget: 5000,
      insurance: 100,
      propertyTax,
      utilities: 100,
    });
    assert.equal(result.months[0].propertyTax, propertyTax);
    assert.equal(result.otherCosts, math.roundCents(100 + propertyTax + 100));
    assert.ok(result.summary.month1Breakdown.propertyTax === propertyTax);
  });
});
