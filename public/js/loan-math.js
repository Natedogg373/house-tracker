/**
 * Mortgage / extra-paydown math for the Loan Calculator.
 * Pure functions — safe to import from Node tests via pathToFileURL.
 */

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** Round to cents (banker's-friendly half-up via Number). */
export function roundCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function monthlyRateFromApr(aprPercent) {
  const apr = Number(aprPercent);
  if (!Number.isFinite(apr) || apr < 0) return 0;
  return apr / 100 / 12;
}

/**
 * Standard fixed monthly principal & interest payment.
 * Returns 0 when inputs are invalid; equals principal when rate is 0.
 */
export function standardPiPayment(loanAmount, aprPercent, termYears) {
  const principal = Number(loanAmount);
  const n = Math.round(Number(termYears) * 12);
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isFinite(n) || n <= 0) {
    return 0;
  }
  const r = monthlyRateFromApr(aprPercent);
  if (r === 0) return roundCents(principal / n);
  const factor = Math.pow(1 + r, n);
  return roundCents((principal * r * factor) / (factor - 1));
}

/**
 * Default start calendar month: the first day of the current month if today is
 * on/before the 15th, otherwise the next month (so March lines up naturally).
 */
export function defaultStartMonthYear(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d.getDate() > 15) {
    d.setMonth(d.getMonth() + 1);
  }
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

export function addCalendarMonths(year, month /* 1-12 */, offset) {
  const idx = (year * 12 + (month - 1) + offset);
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return { year: y, month: m };
}

export function formatCalendarMonth(year, month /* 1-12 */) {
  const name = MONTH_SHORT[month - 1] || String(month);
  return `${name} ${year}`;
}

export function otherMonthlyCosts({ insurance = 0, propertyTax = 0, utilities = 0, hoaOther = 0 } = {}) {
  return roundCents(
    Number(insurance || 0) +
      Number(propertyTax || 0) +
      Number(utilities || 0) +
      Number(hoaOther || 0)
  );
}

/**
 * Resolve the effective monthly budget for a 1-based schedule month index.
 * Priority: per-month override > last matching range rule > base budget.
 */
export function resolveMonthBudget(monthIndex, baseBudget, rangeRules = [], monthOverrides = {}) {
  const key = String(monthIndex);
  if (Object.prototype.hasOwnProperty.call(monthOverrides, key) || Object.prototype.hasOwnProperty.call(monthOverrides, monthIndex)) {
    const raw = monthOverrides[key] ?? monthOverrides[monthIndex];
    const n = Number(raw);
    if (Number.isFinite(n)) return roundCents(n);
  }

  let fromRule = null;
  for (const rule of rangeRules || []) {
    const from = Number(rule.fromMonth ?? rule.from);
    const to = Number(rule.toMonth ?? rule.to);
    const budget = Number(rule.budget);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(budget)) continue;
    if (monthIndex >= from && monthIndex <= to) {
      fromRule = budget;
    }
  }
  if (fromRule != null) return roundCents(fromRule);
  return roundCents(Number(baseBudget) || 0);
}

/**
 * Lump sum for a schedule month: per-month override + matching recurring calendar-month bonuses.
 */
export function resolveLumpSum(
  monthIndex,
  calendarMonth /* 1-12 */,
  recurringLumps = [],
  lumpOverrides = {}
) {
  let total = 0;
  const key = String(monthIndex);
  if (Object.prototype.hasOwnProperty.call(lumpOverrides, key) || Object.prototype.hasOwnProperty.call(lumpOverrides, monthIndex)) {
    const raw = lumpOverrides[key] ?? lumpOverrides[monthIndex];
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) total += n;
  }
  for (const rule of recurringLumps || []) {
    const cal = Number(rule.calendarMonth ?? rule.month);
    const amount = Number(rule.amount);
    if (!Number.isFinite(cal) || !Number.isFinite(amount) || amount <= 0) continue;
    if (cal === calendarMonth) total += amount;
  }
  return roundCents(total);
}

export function monthIsCustomized(monthIndex, monthOverrides = {}, lumpOverrides = {}, rangeRules = []) {
  const key = String(monthIndex);
  if (Object.prototype.hasOwnProperty.call(monthOverrides, key) || Object.prototype.hasOwnProperty.call(monthOverrides, monthIndex)) {
    return true;
  }
  if (Object.prototype.hasOwnProperty.call(lumpOverrides, key) || Object.prototype.hasOwnProperty.call(lumpOverrides, monthIndex)) {
    return true;
  }
  for (const rule of rangeRules || []) {
    const from = Number(rule.fromMonth ?? rule.from);
    const to = Number(rule.toMonth ?? rule.to);
    if (Number.isFinite(from) && Number.isFinite(to) && monthIndex >= from && monthIndex <= to) {
      return true;
    }
  }
  return false;
}

/**
 * Build a full amortization schedule with optional extra paydown from budget + lump sums.
 *
 * @returns {{
 *   months: Array<object>,
 *   summary: object,
 *   shortfall: { active: boolean, amount: number, knownCosts: number, budget: number } | null,
 *   standardPi: number,
 * }}
 */
export function buildLoanSchedule(input = {}) {
  const loanAmount = roundCents(Number(input.loanAmount) || 0);
  const aprPercent = Number(input.aprPercent ?? input.apr) || 0;
  const termYears = Number(input.termYears) || 0;
  const startYear = Number(input.startYear);
  const startMonth = Number(input.startMonth);
  const baseBudget = roundCents(Number(input.monthlyBudget) || 0);
  const insurance = roundCents(Number(input.insurance) || 0);
  const propertyTax = roundCents(Number(input.propertyTax) || 0);
  const utilities = roundCents(Number(input.utilities) || 0);
  const hoaOther = roundCents(Number(input.hoaOther) || 0);
  const rangeRules = input.rangeRules || [];
  const recurringLumps = input.recurringLumps || [];
  const monthOverrides = input.monthBudgetOverrides || input.monthOverrides || {};
  const lumpOverrides = input.monthLumpOverrides || input.lumpOverrides || {};
  const applyExtra = input.applyExtra !== false;

  const otherCosts = otherMonthlyCosts({ insurance, propertyTax, utilities, hoaOther });
  const standardPi = standardPiPayment(loanAmount, aprPercent, termYears);
  const r = monthlyRateFromApr(aprPercent);
  const scheduledTermMonths = Math.max(0, Math.round(termYears * 12));
  const maxMonths = Math.max(scheduledTermMonths * 3, scheduledTermMonths + 12, 12);

  // Shortfall is evaluated against the base known costs (full P&I + others) and base budget.
  const baseKnownCosts = roundCents(standardPi + otherCosts);
  const baseShortfallAmount = roundCents(Math.max(0, baseKnownCosts - baseBudget));
  const shortfall =
    applyExtra && baseShortfallAmount > 0
      ? {
          active: true,
          amount: baseShortfallAmount,
          knownCosts: baseKnownCosts,
          budget: baseBudget,
        }
      : null;

  // Standard (no-extra) schedule for comparison stats.
  const standard = amortize({
    loanAmount,
    r,
    payment: standardPi,
    otherCosts,
    startYear,
    startMonth,
    maxMonths,
    scheduledTermMonths,
    resolveBudget: () => baseBudget,
    resolveLump: () => 0,
    applyExtra: false,
    insurance,
    propertyTax,
    utilities,
    hoaOther,
  });

  const actual = amortize({
    loanAmount,
    r,
    payment: standardPi,
    otherCosts,
    startYear,
    startMonth,
    maxMonths,
    scheduledTermMonths,
    resolveBudget: (monthIndex) =>
      resolveMonthBudget(monthIndex, baseBudget, rangeRules, monthOverrides),
    resolveLump: (monthIndex, calMonth) =>
      resolveLumpSum(monthIndex, calMonth, recurringLumps, lumpOverrides),
    applyExtra,
    insurance,
    propertyTax,
    utilities,
    hoaOther,
    rangeRules,
    monthOverrides,
    lumpOverrides,
  });

  const stdInterest = standard.summary.totalInterest;
  const actInterest = actual.summary.totalInterest;
  const interestSaved = roundCents(Math.max(0, stdInterest - actInterest));
  const monthsSaved = Math.max(0, standard.summary.totalMonths - actual.summary.totalMonths);
  const yearsSaved = monthsSaved / 12;

  const first = actual.months[0] || null;

  return {
    months: actual.months,
    standardMonths: standard.months,
    standardPi,
    otherCosts,
    shortfall,
    summary: {
      ...actual.summary,
      standardTotalMonths: standard.summary.totalMonths,
      standardPayoffLabel: standard.summary.payoffLabel,
      standardTotalInterest: stdInterest,
      interestSaved,
      monthsSaved,
      yearsSaved,
      timeSavedLabel: formatDuration(monthsSaved),
      totalExtraPaydown: actual.summary.totalExtraPaydown,
      month1Principal: first ? first.regularPrincipal : 0,
      month1Interest: first ? first.regularInterest : 0,
      month1Extra: first ? first.extraPaydown : 0,
      month1Budget: first ? first.monthlyBudget : baseBudget,
      month1Breakdown: first
        ? {
            principal: first.regularPrincipal,
            interest: first.regularInterest,
            insurance,
            propertyTax,
            utilities,
            hoaOther,
            extraPaydown: first.extraPaydown,
          }
        : null,
    },
  };
}

function formatDuration(totalMonths) {
  const m = Math.max(0, Math.round(totalMonths));
  const years = Math.floor(m / 12);
  const months = m % 12;
  if (years === 0 && months === 0) return "0 months";
  const parts = [];
  if (years > 0) parts.push(`${years} year${years === 1 ? "" : "s"}`);
  if (months > 0) parts.push(`${months} month${months === 1 ? "" : "s"}`);
  return parts.join(", ");
}

function amortize({
  loanAmount,
  r,
  payment,
  otherCosts,
  startYear,
  startMonth,
  maxMonths,
  scheduledTermMonths = 0,
  resolveBudget,
  resolveLump,
  applyExtra,
  insurance,
  propertyTax,
  utilities,
  hoaOther,
  rangeRules = [],
  monthOverrides = {},
  lumpOverrides = {},
}) {
  const months = [];
  let balance = roundCents(loanAmount);
  let totalInterest = 0;
  let totalPrincipal = 0;
  let totalExtraPaydown = 0;
  let totalPaid = 0;
  let monthIndex = 0;

  if (balance <= 0 || payment < 0) {
    return {
      months,
      summary: emptySummary(startYear, startMonth),
    };
  }

  while (balance > 0.005 && monthIndex < maxMonths) {
    monthIndex += 1;
    const cal = addCalendarMonths(startYear, startMonth, monthIndex - 1);
    const interest = roundCents(balance * r);
    let regularPrincipal = roundCents(Math.min(Math.max(0, payment - interest), balance));
    // If interest alone exceeds the contractual payment (extreme rates), still accrue interest
    // and put $0 toward principal from P&I.
    if (payment < interest) {
      regularPrincipal = 0;
    }

    // Final-month / term clamp: when remaining balance fits in this payment, or we are at the
    // contractual term (rounding residual), clear principal so the loan ends cleanly at $0.
    const remainingAfterPi = roundCents(balance - regularPrincipal);
    const payoffNow =
      remainingAfterPi <= 0.005 ||
      roundCents(interest + balance) <= roundCents(payment + 0.01) ||
      (scheduledTermMonths > 0 && monthIndex >= scheduledTermMonths && !applyExtra) ||
      (scheduledTermMonths > 0 && monthIndex >= scheduledTermMonths && remainingAfterPi < payment);
    if (payoffNow) {
      regularPrincipal = roundCents(balance);
    }

    const regularPi = roundCents(regularPrincipal + interest);
    const knownCosts = roundCents(regularPi + otherCosts);
    const budget = roundCents(resolveBudget(monthIndex, cal.month));
    const lump = roundCents(resolveLump(monthIndex, cal.month));

    let extraFromBudget = 0;
    if (applyExtra) {
      extraFromBudget = roundCents(Math.max(0, budget - knownCosts));
    }
    let extraPaydown = roundCents(extraFromBudget + lump);
    const remainingAfterRegular = roundCents(balance - regularPrincipal);
    if (extraPaydown > remainingAfterRegular) {
      extraPaydown = Math.max(0, remainingAfterRegular);
    }

    const principalPaid = roundCents(regularPrincipal + extraPaydown);
    const newBalance = roundCents(Math.max(0, balance - principalPaid));
    const rowTotalPaid = roundCents(regularPi + otherCosts + extraPaydown);
    const customized = monthIsCustomized(monthIndex, monthOverrides, lumpOverrides, rangeRules);
    const shortfallThisMonth = applyExtra ? roundCents(Math.max(0, knownCosts - budget)) : 0;

    months.push({
      monthIndex,
      year: cal.year,
      calendarMonth: cal.month,
      label: formatCalendarMonth(cal.year, cal.month),
      monthlyBudget: budget,
      regularPrincipal,
      regularInterest: interest,
      regularPi,
      otherCosts,
      insurance,
      propertyTax,
      utilities,
      hoaOther,
      extraPaydown,
      extraFromBudget,
      lumpSum: lump,
      totalPaid: rowTotalPaid,
      remainingBalance: newBalance,
      startingBalance: balance,
      knownCosts,
      shortfall: shortfallThisMonth,
      customized,
    });

    totalInterest = roundCents(totalInterest + interest);
    totalPrincipal = roundCents(totalPrincipal + principalPaid);
    totalExtraPaydown = roundCents(totalExtraPaydown + extraPaydown);
    totalPaid = roundCents(totalPaid + rowTotalPaid);
    balance = newBalance;

    // Safety: if payment is zero and no extra, break to avoid infinite loop.
    if (regularPi <= 0 && extraPaydown <= 0) break;
  }
  const last = months[months.length - 1];
  const totalMonths = months.length;
  return {
    months,
    summary: {
      totalMonths,
      totalYears: totalMonths / 12,
      durationLabel: formatDuration(totalMonths),
      payoffYear: last ? last.year : startYear,
      payoffMonth: last ? last.calendarMonth : startMonth,
      payoffLabel: last ? last.label : formatCalendarMonth(startYear, startMonth),
      totalPrincipal: totalPrincipal,
      totalInterest,
      totalPaid,
      totalExtraPaydown,
      startingLoan: loanAmount,
    },
  };
}

function emptySummary(startYear, startMonth) {
  return {
    totalMonths: 0,
    totalYears: 0,
    durationLabel: "0 months",
    payoffYear: startYear,
    payoffMonth: startMonth,
    payoffLabel: formatCalendarMonth(startYear, startMonth),
    totalPrincipal: 0,
    totalInterest: 0,
    totalPaid: 0,
    totalExtraPaydown: 0,
    startingLoan: 0,
  };
}

export function createDefaultLoanState(now = new Date()) {
  const start = defaultStartMonthYear(now);
  return {
    loanAmount: 450000,
    monthlyBudget: 4500,
    aprPercent: 6.5,
    termYears: 30,
    startYear: start.year,
    startMonth: start.month,
    insurance: 150,
    propertyTax: 400,
    utilities: 250,
    hoaOther: 0,
    rangeRules: [],
    recurringLumps: [],
    monthBudgetOverrides: {},
    monthLumpOverrides: {},
  };
}
