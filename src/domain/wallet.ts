/**
 * The wallet: real money, as distinct from planned money
 * ======================================================
 *
 * The application has always had two different questions tangled into one
 * word, "remaining":
 *
 *   **Planning** — "how much budget should I *plan* to have this month?"
 *                  Answered by the activities and their real payment schedule,
 *                  rounded up to the next hundred. See `monthlyBudgetPlan`.
 *
 *   **Treasury** — "how much money do I actually *have*, and where did it go?"
 *                  Answered by this module, from a ledger of real movements.
 *
 * They are not the same number and they are not meant to converge. A user can
 * legitimately hold €900 while €500 of it is this month's budget and €400 is
 * their own — with the planning system still saying the month needs €600.
 *
 * Three balances, and each is derived, never stored:
 *
 *     wallet balance   = every ledger movement, minus budget spending
 *     budget remaining = allocations, minus budget spending, minus transfers out
 *     personal balance = wallet balance − budget remaining
 *
 * The third being a subtraction is the point: the wallet holds one pile of
 * money, and "personal" is simply the part of it that is not spoken for.
 *
 * ── Two rules that keep this honest ────────────────────────────────────────
 *
 * **The ledger has a start.** A budget written years before anyone opened this
 * tab has thousands of recorded transactions; charging all of them against a
 * €600 allocation made today would report a wildly negative wallet. Spending
 * only affects the treasury from the **epoch** — the date of the first ledger
 * entry, which is exactly what an opening balance means. Before that date the
 * app makes no claim about how much cash existed.
 *
 * **Time does not spend money.** A month ending does not consume, reset or
 * delete allocated funds; only a payment or a deliberate transfer does. The
 * ledger therefore crosses calendar months and years without a rollover step,
 * which is why `createNextYearRecord` no longer manufactures an opening entry:
 * under a continuous ledger, that would have counted the balance twice.
 */
import { normalizeAmount } from "./currency";
import { currencyDecimals } from "./currencies";
import { activityMonthCost } from "./activityBudget";
import { monthName } from "./dates";
import { activityFundingKind, isPersonallyFunded } from "./funding";
import { storedText } from "./storedText";
import type {
  BudgetSnapshot,
  CurrencyCode,
  Settings,
  SpendingEntry,
  WalletEntry,
  WalletEntryType,
} from "./types";

/** Which way money moved. Derived from the sign, never stored twice. */
export type WalletDirection = "in" | "out";

/**
 * Money as the user entered it: an amount **and the currency it is in**.
 *
 * This is the only shape anything is allowed to write to the ledger, and the
 * reason it is a type rather than two arguments is that two arguments can be
 * forgotten one at a time. Every defect this application has had in this area
 * has been the same shape — a `number` that came out of a conversion being
 * passed to something that stores a `number` — and a `number` cannot say which
 * currency it is in.
 *
 * The counterpart is deliberately *not* a type. A converted figure is a
 * rendering, it never travels, and giving it a name would suggest it is a
 * thing you might keep. See `WalletCurrencySlice`, where the amount is the
 * fact and the conversion sits beside it as a lens.
 */
export interface CanonicalMoney {
  readonly amount: number;
  readonly currency: CurrencyCode;
}

/**
 * What a ledger entry is.
 *
 * `budget` is a **budget allocation**: money actually received for the month's
 * budget. `transfer` moves already-present money from the budget pile to the
 * personal one — it changes nothing about how much cash exists, which is why
 * its wallet effect is zero and only its budget effect is not.
 */
export const ALLOCATION_TYPE: WalletEntryType = "budget";
export const TRANSFER_TYPE: WalletEntryType = "transfer";
export const CARRY_IN_ADJUSTMENT_TYPE: WalletEntryType = "budget-carry";

/** How much a ledger entry changes the amount of cash held. */
export function walletEffect(entry: Pick<WalletEntry, "type" | "amount" | "loanId">): number {
  // A budget→personal transfer is an internal reclassification. Treating it as
  // an inflow or an outflow would make the total cash jump for a move that
  // did not involve any money leaving or arriving.
  // A month close is a planning decision, not money arriving or leaving the
  // wallet. Older releases persisted the displayed carry delta as a
  // `rollover` ledger row and let it change cash; that made a +$1 carry add a
  // dollar to the wallet and a -$199 carry remove it. Carry is already
  // represented by the close record and `budgetPeriods`, so legacy and new
  // rollover rows must be cash-neutral.
  if (entry.type === TRANSFER_TYPE || entry.type === "transfer-in" || entry.type === CARRY_IN_ADJUSTMENT_TYPE || entry.type === "rollover") return 0;
  if (entry.type === "fix") return entry.amount;
  return entry.amount;
}

/** How much a ledger entry changes the allocated budget still available. */
export function budgetEffect(entry: Pick<WalletEntry, "type" | "amount" | "loanBudgetEffect" | "loanId">): number {
  if ("loanBudgetEffect" in entry && entry.loanBudgetEffect != null) return entry.loanBudgetEffect;
  if (entry.type === ALLOCATION_TYPE) return entry.amount;
  if (entry.type === TRANSFER_TYPE) return -entry.amount;
  if (entry.type === "transfer-in") return entry.amount;
  if (entry.type === CARRY_IN_ADJUSTMENT_TYPE) return entry.amount;
  if (entry.type === "fix") return 0;
  return 0;
}

/**
 * The date a ledger entry belongs to.
 *
 * `date` where the entry has one; otherwise the first of its year and month,
 * which is what every entry written before the field existed can honestly
 * claim. Never `createdAt`: when a movement was *typed in* is not when the
 * money moved.
 */
export function walletEntryDate(entry: Pick<WalletEntry, "date" | "year" | "month">): string {
  if (entry.date && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return entry.date;
  const month = String(Math.min(Math.max(entry.month || 1, 1), 12)).padStart(2, "0");
  return `${entry.year}-${month}-01`;
}

/**
 * Legacy corrections were saved under several entry types, but use the exact
 * source label "Fix". Classify that marker regardless of financial type so
 * each row keeps its original cash/budget effects. Loan movements stay loans.
 */
export function isInternalWalletCorrection(entry: Pick<WalletEntry, "type" | "source" | "loanId">): boolean {
  return !entry.loanId && (entry.type === "fix" || entry.source.trim().toLowerCase() === "fix");
}

/** Every ledger entry in the budget, across all years, oldest first. */
export function allWalletEntries(snapshot: BudgetSnapshot): WalletEntry[] {
  return Object.values(snapshot.years)
    .flatMap((record) => record.walletEntries ?? [])
    .sort((a, b) => walletEntryDate(a).localeCompare(walletEntryDate(b)) || (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}

/**
 * The date the treasury starts.
 *
 * Null when there is no ledger at all, in which case the wallet is empty and
 * no spending is charged to it — "the wallet starts at zero" is a real state,
 * not a balance of minus everything the user has ever spent.
 */
export function ledgerEpoch(snapshot: BudgetSnapshot): string | null {
  const entries = allWalletEntries(snapshot);
  return entries.length > 0 ? walletEntryDate(entries[0]) : null;
}

/**
 * Spending that comes out of the wallet.
 *
 * Only **paid by me — in budget**. Money somebody else paid never entered this
 * wallet, and money the user deliberately keeps outside this budget is by
 * definition not tracked here — see `domain/funding.ts`. Both remain fully
 * visible in the spending record; neither touches the treasury.
 */
export function walletSpending(snapshot: BudgetSnapshot, epoch: string | null): SpendingEntry[] {
  if (!epoch) return [];
  return Object.values(snapshot.years)
    .flatMap((record) => record.spendingEntries ?? [])
    .filter(isPersonallyFunded)
    .filter((entry) => (entry.date ?? "").slice(0, 10) >= epoch)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export interface WalletMovement {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  label: string;
  note: string;
  direction: WalletDirection;
  /** Always positive, in the display currency. */
  amountBase: number;
  /** As recorded, in the currency it was recorded in. */
  amountNative: number;
  currency: CurrencyCode;
  kind: WalletEntryType | "spending";
  /** Signed effect on the cash held, in the display currency. */
  walletDelta: number;
  /** Signed effect on the allocated budget, in the display currency. */
  budgetDelta: number;
  /** Set when the movement is a spending transaction rather than a ledger row. */
  spendingId?: string;
  loanId?: string;
  loanMovement?: "principal" | "repayment";
}

export type WalletHistoryCategory = "spending" | "allocation" | "movement" | "loan" | "budget-change" | "adjustment" | "internal-correction";

/** Assign each ledger row to one exclusive display category. */
export function walletHistoryCategory(movement: WalletMovement): WalletHistoryCategory {
  if (movement.kind === "spending") return "spending";
  if (movement.loanId) return "loan";
  if (movement.kind === "fix") return "internal-correction";
  if (movement.kind === "budget") return "allocation";
  if (["personal", "opening", "rollover"].includes(movement.kind)) return "movement";
  if (["transfer", "transfer-in", "budget-carry"].includes(movement.kind)) return "budget-change";
  return "adjustment";
}

/** The Wallet tab shows one month; older movements live in Settings history. */
export function walletMovementsForMonth(
  movements: WalletMovement[],
  year: number,
  month: number,
  hiddenBefore?: string,
): WalletMovement[] {
  const key = `${year}-${String(month).padStart(2, "0")}`;
  return movements.filter((item) => item.date.slice(0, 7) === key && (!hiddenBefore || item.date >= hiddenBefore));
}

export interface WalletState {
  /** Actual ordinary cash held, excluding every loan-linked movement. */
  walletBalance: number;
  /** Net outstanding receivables less payables, excluding settled loans. */
  loanBalance: number;
  /** Ordinary cash plus active loan-linked cash movements. */
  totalWithLoans: number;
  /** Allocated budget money still available, carried across months. */
  budgetRemaining: number;
  /** Budget position including active loans sourced from or owed to Budget. */
  budgetRemainingWithLoans: number;
  /** Money outside the current budget: `walletBalance − budgetRemaining`. */
  personalBalance: number;
  /** Personal position that reconciles with `totalWithLoans`. */
  personalBalanceWithLoans: number;
  /** Everything ever allocated, since the epoch. */
  allocatedTotal: number;
  /** Budget spending charged against it. */
  budgetSpent: number;
  /** Budget money deliberately moved to the personal side. */
  transferredToPersonal: number;
  /** Money in and money out, for the two summary figures. */
  moneyIn: number;
  moneyOut: number;
  /** Every movement, newest first. */
  movements: WalletMovement[];
  /** When the ledger begins, or null when there is none. */
  epoch: string | null;
}

/** Use the recorded conversion when showing old money in its captured currency. */
export function historicalAmountInCurrency(
  amount: number,
  currency: CurrencyCode,
  historical: { amount?: number; walletAmount?: number; walletCurrency?: CurrencyCode } | undefined,
  targetCurrency: CurrencyCode,
  settings: Settings,
): number {
  if (amount !== 0 && historical?.amount && historical.walletCurrency === targetCurrency && historical.walletAmount != null) {
    const converted = historical.walletAmount * (amount / historical.amount);
    return settings.walletRoundUp ? Math.ceil(converted) : converted;
  }
  const converted = normalizeAmount(amount, currency, { ...settings, baseCurrency: targetCurrency });
  return settings.walletRoundUp ? Math.ceil(converted) : converted;
}


/**
 * What the wallet is actually made of, currency by currency
 * =========================================================
 *
 * `walletBalance` is a single figure in the display currency, which is what a
 * total has to be — but it is not what the money *is*. Somebody holding 200 USD
 * and €200 has two balances, and converting both into one number and printing
 * it is the point at which the application stops being able to answer "how many
 * dollars do I have".
 *
 * So this reports the balances **in their own currencies**, untouched, and
 * carries a converted figure alongside purely so the shares can be compared.
 * The two are separate fields on purpose: the original amount is the fact, and
 * the conversion is a lens. Nothing here writes back to a stored amount, and
 * nothing rounds one — a share is derived from the conversion, never the other
 * way round.
 *
 * Used by the Wallet tab, the Dashboard and the statistics, so all three agree
 * by construction rather than by three people remembering the same rule.
 */
export interface WalletCurrencySlice {
  currency: CurrencyCode;
  /** The balance in that currency, exactly as it is held. Never converted. */
  amount: number;
  /** The same balance in the display currency, for comparison only. */
  converted: number;
  /** Its share of the converted total, 0–100, or null when the total is zero. */
  share: number | null;
}

/**
 * A balance broken down by the currency it is actually held in.
 *
 * `effect` says which balance: `walletEffect` for the cash held, `budgetEffect`
 * for the part of it the budget still claims. Spending reduces both, in the
 * currency it was recorded in, because a €40 lunch reduces the euros whichever
 * of the two figures is being asked about.
 */
function compose(
  snapshot: BudgetSnapshot,
  effect: (entry: Pick<WalletEntry, "type" | "amount" | "loanId">) => number,
): WalletCurrencySlice[] {
  const activeLoanIds = new Set(
    (snapshot.settings.loans ?? [])
      .filter((loan) => !loan.returnedAt && !loan.convertedAt)
      .map((loan) => loan.id),
  );
  const byCurrency = new Map<CurrencyCode, number>();
  const convertedByCurrency = new Map<CurrencyCode, number>();

  for (const entry of allWalletEntries(snapshot)) {
    // Active loan movements belong exclusively to the loan-inclusive card.
    // Settled/converted rows remain ordinary historical cash.
    if (entry.loanId && activeLoanIds.has(entry.loanId)) continue;
    const moved = effect(entry);
    if (moved === 0) continue;
    // Accumulated in the entry's own currency: this is the number the reader
    // put in, and it stays that number.
    byCurrency.set(entry.currency, (byCurrency.get(entry.currency) ?? 0) + moved);
    // Composition is a display-currency lens. The wallet headline itself uses
    // the independent wallet currency and historical conversion below.
    const converted = snapshot.settings.walletRoundUp
      ? Math.ceil(normalizeAmount(moved, entry.currency, snapshot.settings))
      : normalizeAmount(moved, entry.currency, snapshot.settings);
    convertedByCurrency.set(entry.currency, (convertedByCurrency.get(entry.currency) ?? 0) + converted);
  }

  /*
   * Spending is part of the balance, and was missed here at first.
   *
   * `walletBalance` is every ordinary ledger movement, minus budget spending.
   * Active loan-linked rows are deliberately omitted; the loan-inclusive card
   * adds those active movements back explicitly. Settled/converted rows remain
   * ordinary historical cash.
   *
   * Charged in the currency the transaction was recorded in, for the same
   * reason everything else here is: a €40 lunch reduces the euros.
   */
  for (const entry of walletSpending(snapshot, ledgerEpoch(snapshot))) {
    if (!entry.amount) continue;
    byCurrency.set(entry.currency, (byCurrency.get(entry.currency) ?? 0) - Math.abs(entry.amount));
    const converted = -Math.abs(snapshot.settings.walletRoundUp
      ? Math.ceil(normalizeAmount(entry.amount, entry.currency, snapshot.settings))
      : normalizeAmount(entry.amount, entry.currency, snapshot.settings));
    convertedByCurrency.set(entry.currency, (convertedByCurrency.get(entry.currency) ?? 0) + converted);
  }

  const slices = [...byCurrency.entries()]
    .map(([currency, amount]) => ({
      currency,
      amount,
      converted: convertedByCurrency.get(currency) ?? normalizeAmount(amount, currency, snapshot.settings),
      share: null as number | null,
    }))
    // A currency whose balance has netted to nothing is not part of the
    // composition; it is a currency the reader used to hold.
    .filter((slice) => Math.abs(slice.amount) > 0.005);

  const total = slices.reduce((sum, slice) => sum + Math.abs(slice.converted), 0);
  for (const slice of slices) {
    slice.share = total > 0 ? (Math.abs(slice.converted) / total) * 100 : null;
  }

  // Largest first: the composition is read as "mostly euros, some dollars".
  return slices.sort((a, b) => Math.abs(b.converted) - Math.abs(a.converted));
}

export function walletComposition(snapshot: BudgetSnapshot): WalletCurrencySlice[] {
  return compose(snapshot, walletEffect);
}

/**
 * The **budget claim**, currency by currency.
 *
 * The same fact `walletState().budgetRemaining` reports as one converted
 * figure, kept instead in the currencies the money is actually in — and it
 * exists for one reason, which is worth writing down because the defect it
 * fixes was live and invisible.
 *
 * An entry written to *cancel* other entries has to be denominated the same
 * way they are. The wallet reset already knew this for the cash half: it
 * zeroes each currency in its own, so a reset dollar balance stays zero at
 * every future rate. The half that releases the **budget claim** did not — it
 * wrote a single transfer for `budgetRemaining`, a figure converted into the
 * display currency. So a wallet holding an allocation of 200 USD against a
 * euro display was reset with a claim release of €172.41, and the moment the
 * rate moved the two sides stopped netting: **measured, a wallet the reader
 * had just emptied grew €18.06 of budget money out of nothing at 1.05, €49.81
 * at 0.90 and −€18.57 at 1.30.**
 *
 * That is the brief's §2 exactly — a display conversion deciding what the
 * ledger *is* rather than what it looks like — and it survived because every
 * test of the reset asserted the balances at the rate the reset happened at.
 */
export function budgetComposition(snapshot: BudgetSnapshot): WalletCurrencySlice[] {
  return compose(snapshot, budgetEffect);
}

/**
 * The whole treasury, derived from the ledger and the spending record.
 *
 * Nothing here is stored. A balance that is written down is a balance that can
 * disagree with the movements that produced it, and the first thing anybody
 * does with a disagreement is trust the wrong one.
 */
export function walletState(snapshot: BudgetSnapshot): WalletState {
  const epoch = ledgerEpoch(snapshot);
  const entries = allWalletEntries(snapshot);
  const spending = walletSpending(snapshot, epoch);

  const walletCurrency = snapshot.settings.walletCurrency ?? snapshot.settings.baseCurrency;
  const base = (amount: number, currency: CurrencyCode, historical?: { amount?: number; walletAmount?: number; walletCurrency?: CurrencyCode }) =>
    historicalAmountInCurrency(amount, currency, historical, walletCurrency, snapshot.settings);

  const movements: WalletMovement[] = [];
  const activeLoanIds = new Set(
    (snapshot.settings.loans ?? [])
      .filter((loan) => !loan.returnedAt && !loan.convertedAt)
      .map((loan) => loan.id),
  );

  let walletBalance = 0;
  let budgetRemaining = 0;
  let allocatedTotal = 0;
  let transferredToPersonal = 0;
  let moneyIn = 0;
  let moneyOut = 0;

  for (const entry of entries) {
    const loanMovement = entry.loanId != null && activeLoanIds.has(entry.loanId);
    const walletDelta = base(walletEffect(entry), entry.currency, entry);
    const budgetDelta = base(budgetEffect(entry), entry.currency, entry);
    if (!loanMovement) {
      walletBalance += walletDelta;
      budgetRemaining += budgetDelta;
    }
    if (entry.type === ALLOCATION_TYPE) allocatedTotal += base(entry.amount, entry.currency, entry);
    if (entry.type === TRANSFER_TYPE) transferredToPersonal += base(entry.amount, entry.currency, entry);
    const internalCorrection = isInternalWalletCorrection(entry);
    if (!internalCorrection && !loanMovement) {
      if (walletDelta > 0) moneyIn += walletDelta;
      if (walletDelta < 0) moneyOut += -walletDelta;
    }

    movements.push({
      id: entry.id,
      date: walletEntryDate(entry),
      label: entry.source,
      note: entry.note ?? "",
      // A transfer moves nothing in or out, so it is neither; it is shown as
      // an inflow to the personal side because that is what it does.
      direction: entry.type === TRANSFER_TYPE ? "in" : entry.amount >= 0 ? "in" : "out",
      amountBase: Math.abs(base(entry.amount, entry.currency)),
      amountNative: Math.abs(entry.amount),
      currency: entry.currency,
      kind: internalCorrection ? "fix" : entry.type,
      walletDelta,
      budgetDelta,
      loanId: entry.loanId,
      loanMovement: entry.loanMovement,
    });
  }

  for (const entry of spending) {
    const amount = base(entry.amount, entry.currency, entry);
    walletBalance -= amount;
    budgetRemaining -= amount;
    moneyOut += amount;
    movements.push({
      id: `spend-${entry.id}`,
      date: entry.date,
      /*
       * The note *is* the label for a transaction, so it must not also be the
       * note — every ledger row read "Train tickets / 22 Aug · Train tickets".
       * A row with no note keeps a stored key rather than an English word, so
       * it reads in whatever language it is looked at in.
       */
      label: entry.note?.trim() || storedText("wallet.spendingMovement"),
      note: "",
      direction: "out",
      amountBase: Math.abs(amount),
      amountNative: Math.abs(entry.amount),
      currency: entry.currency,
      kind: "spending",
      walletDelta: -amount,
      budgetDelta: -amount,
      spendingId: entry.id,
    });
  }

  movements.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

  const activeLoans = (snapshot.settings.loans ?? []).filter((loan) => !loan.returnedAt && !loan.convertedAt);
  const activeLoanIdsForTotals = new Set(activeLoans.map((loan) => loan.id));
  const loanBalance = activeLoans.reduce((total, loan) => {
    const outstanding = Math.max(0, loan.amount - (loan.repaidAmount ?? 0));
    const value = normalizeAmount(outstanding, loan.currency, { ...snapshot.settings, baseCurrency: walletCurrency });
    return total + (loan.direction === "lent" ? value : -value);
  }, 0);
  const loanBudgetEffect = entries
    .filter((entry) => entry.loanId && activeLoanIdsForTotals.has(entry.loanId))
    .reduce((total, entry) => total + base(entry.loanBudgetEffect ?? 0, entry.currency, entry), 0);
  const loanCashEffect = entries
    .filter((entry) => entry.loanId && activeLoanIdsForTotals.has(entry.loanId))
    .reduce((total, entry) => total + base(walletEffect(entry), entry.currency, entry), 0);
  const totalWithLoans = walletBalance + loanCashEffect;
  const budgetRemainingWithLoans = budgetRemaining - loanBudgetEffect;

  return {
    walletBalance,
    loanBalance,
    totalWithLoans,
    budgetRemaining,
    budgetRemainingWithLoans,
    // Derived, so the three figures can never disagree about the same pile of
    // money. It can be negative, and that is a real state: it means budget
    // money has been spent on things this ledger never received cash for.
    personalBalance: walletBalance - budgetRemaining,
    personalBalanceWithLoans: totalWithLoans - budgetRemainingWithLoans,
    allocatedTotal,
    budgetSpent: spending.reduce((total, entry) => total + base(entry.amount, entry.currency, entry), 0),
    transferredToPersonal,
    moneyIn,
    moneyOut,
    movements,
    epoch,
  };
}

// ─── Budget allocations, month by month ──────────────────────────────────────

export interface BudgetPeriod {
  year: number;
  month: number;
  label: string;
  /** Currency used by all returned amounts. */
  currency: CurrencyCode;
  /** False only for spending dates before the wallet's first ledger entry. */
  tracked: boolean;
  /** Budget money still available when the month began. */
  carriedIn: number;
  /** Carry before any explicit correction recorded for this month. */
  carriedInBeforeAdjustment: number;
  /** Signed adjustment to the month's carry-in. */
  carryAdjustment: number;
  /** Allocated during the month. */
  allocated: number;
  /** Budget spending during the month. */
  spent: number;
  /** Moved to the personal side during the month. */
  transferred: number;
  /** Still available at the end of the month: it does not expire. */
  remaining: number;
  /** First allocation entry for this month, when one exists. */
  allocationEntryId?: string;
  /** Note on the first allocation entry, when one exists. */
  allocationNote?: string;
}

/** Percentage of the month's available budget (allocation plus carry-in). */
export function budgetRemainingPercent(period: Pick<BudgetPeriod, "carriedIn" | "allocated" | "remaining">): number | null {
  const available = period.carriedIn + period.allocated;
  if (available === 0) return period.remaining === 0 ? 0 : null;
  return (period.remaining / Math.abs(available)) * 100;
}

/**
 * The allocation history, including untracked spending months before the
 * wallet ledger begins so their actual allocations can be recorded.
 *
 * `carriedIn` is what makes the point: September's budget starts with whatever
 * August did not spend, because a month ending is not an event that consumes
 * money. Months with nothing in them are omitted rather than padded with
 * zeroes — a table of empty months is not history.
 */
export function budgetPeriods(
  snapshot: BudgetSnapshot,
  targetCurrency: CurrencyCode = snapshot.settings.baseCurrency,
): BudgetPeriod[] {
  const epoch = ledgerEpoch(snapshot);
  const base = (
    amount: number,
    currency: CurrencyCode,
    historical?: { amount?: number; walletAmount?: number; walletCurrency?: CurrencyCode },
  ) => historicalAmountInCurrency(amount, currency, historical, targetCurrency, snapshot.settings);
  // Aggregate raw converted amounts per component, then carry integer minor
  // units between months. This prevents binary float residue from compounding
  // through an otherwise exact monthly chain.
  const minorUnit = 10 ** currencyDecimals(targetCurrency);
  const toMinor = (amount: number) => Math.round(amount * minorUnit);
  const fromMinor = (amount: number) => amount / minorUnit;

  const buckets = new Map<string, { year: number; month: number; tracked: boolean; allocated: number; spent: number; transferred: number; carryAdjustment: number; allocationEntryId?: string; allocationNote?: string }>();
  const bucket = (date: string) => {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const key = `${year}-${String(month).padStart(2, "0")}`;
    let found = buckets.get(key);
    if (!found) {
      found = { year, month, tracked: true, allocated: 0, spent: 0, transferred: 0, carryAdjustment: 0 };
      buckets.set(key, found);
    } else found.tracked = true;
    return found;
  };

  for (const entry of allWalletEntries(snapshot)) {
    if (entry.type !== ALLOCATION_TYPE && entry.type !== TRANSFER_TYPE && entry.type !== CARRY_IN_ADJUSTMENT_TYPE) continue;
    const target = bucket(walletEntryDate(entry));
    if (entry.type === ALLOCATION_TYPE) {
      target.allocated += base(entry.amount, entry.currency, entry);
      if (!target.allocationEntryId) {
        target.allocationEntryId = entry.id;
        target.allocationNote = entry.note;
      }
    }
    else if (entry.type === TRANSFER_TYPE) target.transferred += base(entry.amount, entry.currency, entry);
    else target.carryAdjustment += base(entry.amount, entry.currency, entry);
  }

  for (const entry of walletSpending(snapshot, epoch)) {
    bucket(entry.date).spent += base(entry.amount, entry.currency, entry);
  }

  // Show spending from before the wallet ledger began as editable, untracked
  // months. They do not affect balances unless the user records an allocation.
  const untrackedSpend = new Map<string, { year: number; month: number; spent: number }>();
  for (const entry of Object.values(snapshot.years).flatMap((record) => record.spendingEntries ?? [])) {
    if (!isPersonallyFunded(entry) || (epoch && entry.date.slice(0, 10) >= epoch)) continue;
    const year = Number(entry.date.slice(0, 4));
    const month = Number(entry.date.slice(5, 7));
    const key = `${year}-${String(month).padStart(2, "0")}`;
    const item = untrackedSpend.get(key) ?? { year, month, spent: 0 };
    item.spent += base(entry.amount, entry.currency, entry);
    untrackedSpend.set(key, item);
  }
  for (const [key, item] of untrackedSpend) {
    if (!buckets.has(key)) buckets.set(key, {
      ...item,
      tracked: false,
      allocated: 0,
      transferred: 0,
      carryAdjustment: 0,
    });
  }

  const closes = new Map(
    Object.values(snapshot.years).flatMap((record) => record.closedMonths.map((close) => [`${close.year}-${close.month}`, close] as const)),
  );
  // A close is a ledger event even when the month had no allocations, spending
  // or transfers. Include it so a skipped month-end reset still stops carry.
  for (const close of closes.values()) {
    const date = `${close.year}-${String(close.month).padStart(2, "0")}-01`;
    const key = `${close.year}-${String(close.month).padStart(2, "0")}`;
    if (epoch ? date >= epoch : !buckets.has(key)) bucket(date);
  }
  let running = 0;
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, value]) => {
      if (!value.tracked) return {
        year: value.year,
        month: value.month,
        label: `${monthName(value.month)} ${value.year}`,
        currency: targetCurrency,
        tracked: false,
        carriedIn: 0,
        carriedInBeforeAdjustment: 0,
        carryAdjustment: 0,
        allocated: 0,
        spent: fromMinor(toMinor(value.spent)),
        transferred: 0,
        remaining: 0,
      };
      const carriedInBeforeAdjustmentMinor = running;
      const carryAdjustmentMinor = toMinor(value.carryAdjustment);
      const carriedInMinor = carriedInBeforeAdjustmentMinor + carryAdjustmentMinor;
      const close = closes.get(`${value.year}-${value.month}`);
      const allocatedMinor = toMinor(value.allocated);
      const spentMinor = toMinor(value.spent);
      const transferredMinor = toMinor(value.transferred);
      const remainingMinor = close?.status === "closed-without-rollover"
        ? 0
        : carriedInMinor + allocatedMinor - spentMinor - transferredMinor;
      running = remainingMinor;
      return {
        year: value.year,
        month: value.month,
        label: `${monthName(value.month)} ${value.year}`,
        currency: targetCurrency,
        tracked: true,
        carriedIn: fromMinor(carriedInMinor),
        carriedInBeforeAdjustment: fromMinor(carriedInBeforeAdjustmentMinor),
        carryAdjustment: fromMinor(carryAdjustmentMinor),
        allocated: fromMinor(allocatedMinor),
        spent: fromMinor(spentMinor),
        transferred: fromMinor(transferredMinor),
        remaining: fromMinor(remainingMinor),
        allocationEntryId: value.allocationEntryId,
        allocationNote: value.allocationNote,
      };
    })
    .reverse();
}

// ─── The planning half ───────────────────────────────────────────────────────

export interface MonthlyBudgetPlan {
  year: number;
  month: number;
  /** What the month's activities genuinely require, in the display currency. */
  requirement: number;
  /** The requirement rounded **up to the next hundred**. */
  suggested: number;
  /** Activities whose payment month is unknown, and their monthly accrual. */
  unscheduledCount: number;
  unscheduledMonthly: number;
}

/**
 * What this month should be budgeted at.
 *
 * The planning value, and deliberately not a wallet figure: it says what the
 * user *needs*, never what they have. The wallet offers it as the amount to
 * allocate, and the user records the allocation when the money genuinely
 * arrives — the app does not assume it did because it calculated that it
 * should.
 *
 * The requirement is what actually falls due in this month, from real payment
 * dates, so an annual subscription lands in one month rather than a twelfth in
 * each. Rounding is up to the next hundred, which leaves 1,000 at 1,000 —
 * `Math.ceil` of an exact hundred is that hundred.
 */
export function monthlyBudgetPlan(
  snapshot: BudgetSnapshot,
  year: number = snapshot.settings.selectedYear,
  month: number = snapshot.settings.selectedMonth,
): MonthlyBudgetPlan {
  const record = snapshot.years[String(year)];

  const relevant = (record?.activities ?? []).filter((activity) => {
    if (!activity.active || !activity.visible) return false;
    // Only money this budget has to find: an activity somebody else pays for,
    // or one kept outside the budget, needs none of it. Nothing else excludes
    // an activity — a category no longer decides whether its activities count,
    // which is what the old "include piloting" setting did for exactly one
    // hard-coded category name.
    return activityFundingKind(activity) === "personal";
  });

  let requirement = 0;
  let unscheduledCount = 0;
  let unscheduledMonthly = 0;
  for (const activity of relevant) {
    const cost = activityMonthCost(activity, snapshot, year, month);
    if (cost.status === "unknown") {
      // Never folded into the requirement: that is the whole point of the
      // `unknown` state. Reported alongside so the figure can be read with the
      // caveat rather than in spite of it.
      unscheduledCount += 1;
      unscheduledMonthly += cost.monthlyBase;
      continue;
    }
    requirement += cost.dueBase ?? 0;
  }

  return {
    year,
    month,
    requirement,
    suggested: roundUpToHundred(requirement),
    unscheduledCount,
    unscheduledMonthly,
  };
}

/** 523 → 600, 601 → 700, 1000 → 1000, 0 → 0. */
export function roundUpToHundred(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.ceil(value / 100) * 100;
}

/**
 * Whether there is leftover budget worth asking the user about.
 *
 * Asked at the two natural moments — the end of a budget period, and just
 * before a new allocation — and never acted on without an answer. Leftover
 * budget is the user's money; it is not the app's to sweep away.
 */
export function leftoverBudget(snapshot: BudgetSnapshot): number {
  const remaining = walletState(snapshot).budgetRemaining;
  // Below a hundredth of a unit is below anything displayed, and prompting
  // about €0.004 is noise rather than diligence.
  return remaining > 0.005 ? remaining : 0;
}
