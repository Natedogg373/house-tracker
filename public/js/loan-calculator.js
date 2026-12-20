import { formatMoney, show } from "./common.js";
import {
  DALLAS_PROPERTY_TAX_RATE_PERCENT,
  MONTH_NAMES,
  buildLoanSchedule,
  createDefaultLoanState,
  estimatedHouseValue,
  migrateLoanCalculatorState,
  monthlyPropertyTaxFromLoan,
  roundCents,
  standardPiPayment,
} from "./loan-math.js";

const STORAGE_KEY = "house-tracker:loan-calculator";

const els = {
  shortfall: document.querySelector("#loan-shortfall"),
  summaryMetrics: document.querySelector("#loan-summary-metrics"),
  breakdownBars: document.querySelector("#loan-breakdown-bars"),
  amount: document.querySelector("#loan-amount"),
  amountRange: document.querySelector("#loan-amount-range"),
  budget: document.querySelector("#loan-budget"),
  budgetRange: document.querySelector("#loan-budget-range"),
  apr: document.querySelector("#loan-apr"),
  termPreset: document.querySelector("#loan-term-preset"),
  termCustomWrap: document.querySelector("#loan-term-custom-wrap"),
  termCustom: document.querySelector("#loan-term-custom"),
  startMonth: document.querySelector("#loan-start-month"),
  startYear: document.querySelector("#loan-start-year"),
  piValue: document.querySelector("#loan-pi-value"),
  piSplit: document.querySelector("#loan-pi-split"),
  insurance: document.querySelector("#loan-insurance"),
  propertyTax: document.querySelector("#loan-property-tax"),
  taxRate: document.querySelector("#loan-tax-rate"),
  taxAuto: document.querySelector("#loan-tax-auto"),
  houseValue: document.querySelector("#loan-house-value"),
  taxHint: document.querySelector("#loan-tax-hint"),
  utilities: document.querySelector("#loan-utilities"),
  hoa: document.querySelector("#loan-hoa"),
  extraHint: document.querySelector("#loan-extra-hint"),
  rangeForm: document.querySelector("#loan-range-form"),
  rangeList: document.querySelector("#loan-range-list"),
  ruleFrom: document.querySelector("#rule-from"),
  ruleTo: document.querySelector("#rule-to"),
  ruleBudget: document.querySelector("#rule-budget"),
  recurringForm: document.querySelector("#loan-recurring-form"),
  recurringList: document.querySelector("#loan-recurring-list"),
  ruleCalMonth: document.querySelector("#rule-cal-month"),
  ruleLump: document.querySelector("#rule-lump"),
  resetOverrides: document.querySelector("#loan-reset-overrides"),
  resetDefaults: document.querySelector("#loan-reset-defaults"),
  scheduleBody: document.querySelector("#loan-schedule-body"),
};

let state = loadState();
let renderQueued = false;
/** When true, skip treating property-tax input edits as a manual override (programmatic sync). */
let syncingTaxField = false;

function loadState() {
  const defaults = createDefaultLoanState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return migrateLoanCalculatorState(parsed, defaults);
  } catch {
    return defaults;
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota / private mode */
  }
}

function termYearsFromState() {
  const n = Number(state.termYears);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

function syncTermControls() {
  const years = termYearsFromState();
  if (years === 30 || years === 15) {
    els.termPreset.value = String(years);
    els.termCustomWrap.hidden = true;
  } else {
    els.termPreset.value = "custom";
    els.termCustomWrap.hidden = false;
    els.termCustom.value = String(years);
  }
}

function fillMonthSelects() {
  els.startMonth.innerHTML = MONTH_NAMES.map(
    (name, i) => `<option value="${i + 1}">${name}</option>`
  ).join("");
  els.ruleCalMonth.innerHTML = MONTH_NAMES.map(
    (name, i) => `<option value="${i + 1}">${name}</option>`
  ).join("");
}

function taxRateDecimal() {
  const percent = Number(state.dallasTaxRatePercent);
  const safe = Number.isFinite(percent) && percent >= 0 ? percent : DALLAS_PROPERTY_TAX_RATE_PERCENT;
  return safe / 100;
}

function applyAutoPropertyTax({ syncInput = true } = {}) {
  if (!state.propertyTaxAuto) return;
  state.propertyTax = monthlyPropertyTaxFromLoan(state.loanAmount, taxRateDecimal());
  if (syncInput && els.propertyTax) {
    syncingTaxField = true;
    els.propertyTax.value = String(state.propertyTax);
    syncingTaxField = false;
  }
}

function bindInputsFromState() {
  els.amount.value = String(state.loanAmount);
  els.amountRange.value = String(clamp(state.loanAmount, els.amountRange));
  els.budget.value = String(state.monthlyBudget);
  els.budgetRange.value = String(clamp(state.monthlyBudget, els.budgetRange));
  els.apr.value = String(state.aprPercent);
  syncTermControls();
  els.startMonth.value = String(state.startMonth);
  els.startYear.value = String(state.startYear);
  els.insurance.value = String(state.insurance);
  els.taxRate.value = String(state.dallasTaxRatePercent ?? DALLAS_PROPERTY_TAX_RATE_PERCENT);
  els.taxAuto.checked = Boolean(state.propertyTaxAuto);
  applyAutoPropertyTax({ syncInput: true });
  els.propertyTax.value = String(state.propertyTax);
  els.utilities.value = String(state.utilities);
  els.hoa.value = String(state.hoaOther);
  updateTaxFieldMode();
}

function updateTaxFieldMode() {
  const auto = Boolean(state.propertyTaxAuto);
  els.taxAuto.checked = auto;
  els.propertyTax.toggleAttribute("readonly", auto);
  els.propertyTax.classList.toggle("is-auto", auto);
  els.taxRate.toggleAttribute("readonly", false);
}

function clamp(value, rangeEl) {
  const min = Number(rangeEl.min);
  const max = Number(rangeEl.max);
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => {
    renderQueued = false;
    render();
  });
}

function readNumber(el, fallback = 0) {
  const n = Number(el.value);
  return Number.isFinite(n) ? n : fallback;
}

function syncStateFromInputs() {
  state.loanAmount = roundCents(readNumber(els.amount, state.loanAmount));
  state.monthlyBudget = roundCents(readNumber(els.budget, state.monthlyBudget));
  state.aprPercent = readNumber(els.apr, state.aprPercent);
  if (els.termPreset.value === "custom") {
    state.termYears = Math.max(1, Math.round(readNumber(els.termCustom, state.termYears)));
  } else {
    state.termYears = Number(els.termPreset.value) || 30;
  }
  state.startMonth = Number(els.startMonth.value) || state.startMonth;
  state.startYear = Math.round(readNumber(els.startYear, state.startYear));
  state.insurance = roundCents(readNumber(els.insurance, 0));
  state.dallasTaxRatePercent = readNumber(els.taxRate, state.dallasTaxRatePercent);
  state.propertyTaxAuto = Boolean(els.taxAuto.checked);
  if (state.propertyTaxAuto) {
    applyAutoPropertyTax({ syncInput: true });
  } else {
    state.propertyTax = roundCents(readNumber(els.propertyTax, 0));
  }
  state.utilities = roundCents(readNumber(els.utilities, 0));
  state.hoaOther = roundCents(readNumber(els.hoa, 0));
}

function pairNumberAndRange(numberEl, rangeEl, key) {
  numberEl.addEventListener("input", () => {
    const n = readNumber(numberEl, state[key]);
    state[key] = roundCents(n);
    rangeEl.value = String(clamp(n, rangeEl));
    if (key === "loanAmount") applyAutoPropertyTax({ syncInput: true });
    saveState();
    queueRender();
  });
  rangeEl.addEventListener("input", () => {
    const n = Number(rangeEl.value);
    state[key] = roundCents(n);
    numberEl.value = String(n);
    if (key === "loanAmount") applyAutoPropertyTax({ syncInput: true });
    saveState();
    queueRender();
  });
}

function onFieldChange(el, apply) {
  el.addEventListener("change", () => {
    apply();
    saveState();
    queueRender();
  });
  el.addEventListener("input", () => {
    apply();
    saveState();
    queueRender();
  });
}

function renderRules() {
  els.rangeList.innerHTML = state.rangeRules.length
    ? state.rangeRules
        .map(
          (rule, index) => `<li>
            <span>Months ${escapeHtml(String(rule.fromMonth))}–${escapeHtml(String(rule.toMonth))}: ${escapeHtml(formatMoney(rule.budget))}</span>
            <button type="button" class="button-link loan-rule-remove" data-range-index="${index}">Remove</button>
          </li>`
        )
        .join("")
    : `<li class="muted">No range overrides yet.</li>`;

  els.recurringList.innerHTML = state.recurringLumps.length
    ? state.recurringLumps
        .map((rule, index) => {
          const name = MONTH_NAMES[(Number(rule.calendarMonth) || 1) - 1] || "Month";
          return `<li>
            <span>Every ${escapeHtml(name)}: +${escapeHtml(formatMoney(rule.amount))}</span>
            <button type="button" class="button-link loan-rule-remove" data-recurring-index="${index}">Remove</button>
          </li>`;
        })
        .join("")
    : `<li class="muted">No recurring bonuses yet.</li>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function metricHtml(label, value, hint = "") {
  return `<div class="metric">
    <span class="label">${escapeHtml(label)}</span>
    <span class="value">${value}</span>
    ${hint ? `<span class="loan-metric-hint muted">${escapeHtml(hint)}</span>` : ""}
  </div>`;
}

function renderSummary(result) {
  const { summary, shortfall, standardPi } = result;

  if (shortfall?.active) {
    els.shortfall.textContent = `Monthly budget is ${formatMoney(shortfall.amount)} short of known costs (${formatMoney(shortfall.knownCosts)}). Extra paydown is $0 until the budget covers P&I + other costs.`;
    show(els.shortfall, true);
  } else {
    els.shortfall.textContent = "";
    show(els.shortfall, false);
  }

  els.summaryMetrics.innerHTML = [
    metricHtml("Payoff in", escapeHtml(summary.durationLabel), `${summary.totalMonths} months`),
    metricHtml("Payoff date", escapeHtml(summary.payoffLabel), `vs ${summary.standardPayoffLabel} standard`),
    metricHtml("Time saved", escapeHtml(summary.timeSavedLabel), `${summary.monthsSaved} months vs standard`),
    metricHtml("Total principal", escapeHtml(formatMoney(summary.totalPrincipal))),
    metricHtml("Total interest", escapeHtml(formatMoney(summary.totalInterest))),
    metricHtml("Interest saved", escapeHtml(formatMoney(summary.interestSaved)), "vs standard schedule"),
    metricHtml("Extra paydown", escapeHtml(formatMoney(summary.totalExtraPaydown))),
    metricHtml("Standard P&I", escapeHtml(formatMoney(standardPi)), "contractual monthly"),
  ].join("");

  const breakdown = summary.month1Breakdown;
  if (!breakdown) {
    els.breakdownBars.innerHTML = "";
    return;
  }

  const parts = [
    { key: "principal", label: "Principal", value: breakdown.principal, tone: "principal" },
    { key: "interest", label: "Interest", value: breakdown.interest, tone: "interest" },
    { key: "insurance", label: "Insurance", value: breakdown.insurance, tone: "insurance" },
    { key: "propertyTax", label: "Property tax", value: breakdown.propertyTax, tone: "tax" },
    { key: "utilities", label: "Utilities", value: breakdown.utilities, tone: "utilities" },
    { key: "extraPaydown", label: "Extra paydown", value: breakdown.extraPaydown, tone: "extra" },
  ];
  if (breakdown.hoaOther > 0) {
    parts.splice(5, 0, { key: "hoaOther", label: "HOA / other", value: breakdown.hoaOther, tone: "hoa" });
  }
  const total = parts.reduce((sum, p) => sum + Math.max(0, Number(p.value) || 0), 0) || 1;

  els.breakdownBars.innerHTML = parts
    .map((part) => {
      const value = Math.max(0, Number(part.value) || 0);
      const pct = Math.max(0, (value / total) * 100);
      return `<div class="loan-breakdown-row">
        <div class="loan-breakdown-meta">
          <span>${escapeHtml(part.label)}</span>
          <span>${escapeHtml(formatMoney(value))}</span>
        </div>
        <div class="loan-breakdown-track" aria-hidden="true">
          <span class="loan-breakdown-fill tone-${escapeHtml(part.tone)}" style="width:${pct.toFixed(2)}%"></span>
        </div>
      </div>`;
    })
    .join("");
}

function renderCosts(result) {
  const pi = result.standardPi;
  const m1 = result.months[0];
  els.piValue.textContent = formatMoney(pi);
  if (m1) {
    els.piSplit.textContent = `Month 1: ${formatMoney(m1.regularPrincipal)} principal · ${formatMoney(m1.regularInterest)} interest`;
  } else {
    els.piSplit.textContent = "No schedule yet";
  }

  const houseValue = estimatedHouseValue(state.loanAmount);
  els.houseValue.textContent = formatMoney(houseValue);
  const ratePercent = Number(state.dallasTaxRatePercent) || DALLAS_PROPERTY_TAX_RATE_PERCENT;
  if (state.propertyTaxAuto) {
    els.taxHint.textContent = `Auto: ${formatMoney(houseValue)} × ${ratePercent}% ÷ 12 = ${formatMoney(state.propertyTax)} / mo. Edit the tax field to override manually.`;
  } else {
    els.taxHint.textContent = `Manual override active. Re-check “Auto-calculate” to link tax to loan + $200k at ${ratePercent}%.`;
  }
  updateTaxFieldMode();

  const known = roundCents(pi + result.otherCosts);
  const extra = roundCents(Math.max(0, state.monthlyBudget - known));
  if (result.shortfall?.active) {
    els.extraHint.textContent = `Extra monthly paydown: $0 (budget shortfall).`;
  } else {
    els.extraHint.textContent = `Extra monthly paydown from base budget: ${formatMoney(extra)} (budget ${formatMoney(state.monthlyBudget)} − known costs ${formatMoney(known)}).`;
  }
}

function renderSchedule(result) {
  const rows = result.months;
  if (!rows.length) {
    els.scheduleBody.innerHTML = `<tr><td colspan="8" class="muted">Enter a loan amount to see the schedule.</td></tr>`;
    return;
  }

  // Cap DOM size for very long schedules while still showing payoff — virtualize lightly by
  // rendering all rows (360 is fine); browsers handle it. Keep editable inputs compact.
  els.scheduleBody.innerHTML = rows
    .map((row) => {
      const customClass = row.customized ? " is-customized" : "";
      return `<tr class="loan-row${customClass}" data-month="${row.monthIndex}">
        <td>
          <div class="loan-month-cell">
            <strong>#${row.monthIndex}</strong>
            <span class="muted">${escapeHtml(row.label)}</span>
          </div>
        </td>
        <td>
          <input
            class="loan-cell-input"
            data-field="budget"
            data-month="${row.monthIndex}"
            type="number"
            min="0"
            step="50"
            inputmode="decimal"
            value="${row.monthlyBudget}"
            aria-label="Budget for month ${row.monthIndex}"
          />
        </td>
        <td>${escapeHtml(formatMoney(row.regularPrincipal))}</td>
        <td>${escapeHtml(formatMoney(row.regularInterest))}</td>
        <td>${escapeHtml(formatMoney(row.otherCosts))}</td>
        <td>
          <input
            class="loan-cell-input"
            data-field="lump"
            data-month="${row.monthIndex}"
            type="number"
            min="0"
            step="100"
            inputmode="decimal"
            value="${row.lumpSum}"
            aria-label="Lump sum for month ${row.monthIndex}"
          />
        </td>
        <td>${escapeHtml(formatMoney(row.totalPaid))}</td>
        <td>${escapeHtml(formatMoney(row.remainingBalance))}</td>
      </tr>`;
    })
    .join("");
}

function render() {
  syncStateFromInputs();
  const result = buildLoanSchedule(state);
  renderSummary(result);
  renderCosts(result);
  renderRules();
  renderSchedule(result);
}

function wireEvents() {
  pairNumberAndRange(els.amount, els.amountRange, "loanAmount");
  pairNumberAndRange(els.budget, els.budgetRange, "monthlyBudget");

  onFieldChange(els.apr, () => {
    state.aprPercent = readNumber(els.apr, state.aprPercent);
  });
  onFieldChange(els.startMonth, () => {
    state.startMonth = Number(els.startMonth.value) || 1;
  });
  onFieldChange(els.startYear, () => {
    state.startYear = Math.round(readNumber(els.startYear, state.startYear));
  });
  onFieldChange(els.insurance, () => {
    state.insurance = roundCents(readNumber(els.insurance, 0));
  });
  onFieldChange(els.taxRate, () => {
    state.dallasTaxRatePercent = readNumber(els.taxRate, DALLAS_PROPERTY_TAX_RATE_PERCENT);
    applyAutoPropertyTax({ syncInput: true });
  });
  onFieldChange(els.propertyTax, () => {
    if (syncingTaxField) return;
    // Manual edit breaks the auto link until the user re-enables it.
    state.propertyTaxAuto = false;
    state.propertyTax = roundCents(readNumber(els.propertyTax, 0));
    updateTaxFieldMode();
  });
  els.taxAuto.addEventListener("change", () => {
    state.propertyTaxAuto = Boolean(els.taxAuto.checked);
    if (state.propertyTaxAuto) {
      applyAutoPropertyTax({ syncInput: true });
    }
    updateTaxFieldMode();
    saveState();
    queueRender();
  });
  onFieldChange(els.utilities, () => {
    state.utilities = roundCents(readNumber(els.utilities, 0));
  });
  onFieldChange(els.hoa, () => {
    state.hoaOther = roundCents(readNumber(els.hoa, 0));
  });

  els.termPreset.addEventListener("change", () => {
    if (els.termPreset.value === "custom") {
      els.termCustomWrap.hidden = false;
      if (!els.termCustom.value) els.termCustom.value = String(termYearsFromState());
      state.termYears = Math.max(1, Math.round(readNumber(els.termCustom, 20)));
    } else {
      els.termCustomWrap.hidden = true;
      state.termYears = Number(els.termPreset.value) || 30;
    }
    saveState();
    queueRender();
  });
  onFieldChange(els.termCustom, () => {
    state.termYears = Math.max(1, Math.round(readNumber(els.termCustom, state.termYears)));
  });

  els.rangeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const fromMonth = Math.max(1, Math.round(readNumber(els.ruleFrom, 1)));
    const toMonth = Math.max(fromMonth, Math.round(readNumber(els.ruleTo, fromMonth)));
    const budget = roundCents(readNumber(els.ruleBudget, 0));
    state.rangeRules = [...state.rangeRules, { fromMonth, toMonth, budget }];
    els.ruleFrom.value = "";
    els.ruleTo.value = "";
    els.ruleBudget.value = "";
    saveState();
    queueRender();
  });

  els.recurringForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const calendarMonth = Number(els.ruleCalMonth.value) || 1;
    const amount = roundCents(readNumber(els.ruleLump, 0));
    if (amount <= 0) return;
    state.recurringLumps = [...state.recurringLumps, { calendarMonth, amount }];
    els.ruleLump.value = "";
    saveState();
    queueRender();
  });

  els.rangeList.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-range-index]");
    if (!btn) return;
    const index = Number(btn.dataset.rangeIndex);
    state.rangeRules = state.rangeRules.filter((_, i) => i !== index);
    saveState();
    queueRender();
  });

  els.recurringList.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-recurring-index]");
    if (!btn) return;
    const index = Number(btn.dataset.recurringIndex);
    state.recurringLumps = state.recurringLumps.filter((_, i) => i !== index);
    saveState();
    queueRender();
  });

  els.resetOverrides.addEventListener("click", () => {
    state.rangeRules = [];
    state.recurringLumps = [];
    state.monthBudgetOverrides = {};
    state.monthLumpOverrides = {};
    saveState();
    queueRender();
  });

  els.resetDefaults.addEventListener("click", () => {
    state = createDefaultLoanState();
    bindInputsFromState();
    saveState();
    queueRender();
  });

  // Inline table edits — commit on change/blur so typing doesn't thrash a 360-row re-render
  // on every keystroke; still feels immediate after leaving the field.
  els.scheduleBody.addEventListener("change", (event) => {
    const input = event.target.closest(".loan-cell-input");
    if (!input) return;
    const month = String(input.dataset.month);
    const field = input.dataset.field;
    const value = roundCents(readNumber(input, 0));
    if (field === "budget") {
      state.monthBudgetOverrides = { ...state.monthBudgetOverrides, [month]: value };
    } else if (field === "lump") {
      if (value <= 0) {
        const next = { ...state.monthLumpOverrides };
        delete next[month];
        state.monthLumpOverrides = next;
      } else {
        state.monthLumpOverrides = { ...state.monthLumpOverrides, [month]: value };
      }
    }
    saveState();
    queueRender();
  });
}

fillMonthSelects();
bindInputsFromState();
wireEvents();
render();

// Expose for Playwright tests.
window.__loanCalculator = {
  getState: () => ({ ...state }),
  getSchedule: () => buildLoanSchedule(state),
  standardPiPayment,
  estimatedHouseValue,
  monthlyPropertyTaxFromLoan,
};
