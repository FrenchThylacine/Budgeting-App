/**
 * Resetting the wallet
 * ====================
 *
 * "Reset wallet" means one thing and one thing only: the balance reads zero.
 * It is not a reset of the application, of the account, or of the transactions
 * — and the tests below exist to keep it that way, because the name is one
 * word away from three far more destructive operations.
 *
 * It is implemented as a balancing adjustment rather than a deletion. Wallet
 * entries record money that moved; erasing them to make a figure read zero
 * destroys history to fix a display.
 */
import { afterEach, describe, expect, it } from "vitest";
import { useBudgetStore } from "../src/store/budgetStore";
import { resolveStoredText } from "../src/domain/storedText";
import { createTranslator } from "../src/domain/i18n";
import { createSeedBudgetSnapshot } from "../src/data/seedBudget";
import { calculateYear } from "../src/domain/calculations";
import { walletMovementsForMonth, walletState } from "../src/domain/wallet";
import type { BudgetSnapshot } from "../src/domain/types";
import { freezeClockAt } from "./lib/clock";

// These fixtures are dated August 2026; the store refuses to edit a month
// that has ended, so the clock says mid-August too — mid-month rather than the
// 31st, because a date at the edge of a month lands in the next one in a
// timezone ahead of UTC. See `tests/lib/clock.ts`.
freezeClockAt("2026-08-15T09:00:00Z");

const NOW = new Date("2026-08-10T12:00:00Z");

function load(snapshot: BudgetSnapshot = createSeedBudgetSnapshot(NOW)) {
  useBudgetStore.setState({ snapshot, hydrated: true, undoStack: [], redoStack: [], historicalEditUnlocked: false });
  return snapshot;
}

function walletTotal(): number {
  // The real balance across the whole ledger — see `domain/wallet.ts`.
  return walletState(useBudgetStore.getState().snapshot).walletBalance;
}

afterEach(() => load());

describe("resetting the wallet", () => {
  it("deletes selected wallet history rows without deleting linked loan records", () => {
    const snapshot = load();
    const record = snapshot.years["2026"];
    record.walletEntries.push({
      id: "history-delete-me", year: 2026, month: 8, date: "2026-08-12", amount: 3,
      currency: "EUR", source: "Old cash", type: "personal", note: "", createdAt: "2026-08-12T00:00:00Z",
    });
    record.walletEntries.push({
      id: "history-keep-loan", year: 2026, month: 8, date: "2026-08-12", amount: 5,
      currency: "EUR", source: "Loan", type: "adjustment", loanId: "loan-history", note: "", createdAt: "2026-08-12T00:00:00Z",
    });
    snapshot.settings.walletHistoryArchive = [{
      id: "archive-history", cutoffDate: "2026-08-13", archivedAt: "2026-08-13T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z", reason: "fix",
      entries: [{ id: "history-delete-me", date: "2026-08-12", label: "Old cash", note: "", direction: "in", amountBase: 3, amountNative: 3, currency: "EUR", kind: "personal", walletDelta: 3, budgetDelta: 0 }],
    }];

    useBudgetStore.getState().removeWalletEntries(["history-delete-me", "history-keep-loan"]);

    const after = useBudgetStore.getState().snapshot;
    expect(after.years["2026"].walletEntries.some((entry) => entry.id === "history-delete-me")).toBe(false);
    expect(after.years["2026"].walletEntries.some((entry) => entry.id === "history-keep-loan")).toBe(true);
    expect(useBudgetStore.getState().snapshot.settings.walletHistoryArchive).toHaveLength(0);
  });

  it("makes the balance exactly zero", () => {
    const snapshot = load();
    snapshot.settings.selectedYear = 2026;
    snapshot.settings.selectedMonth = 8;
    expect(walletTotal()).not.toBe(0);

    useBudgetStore.getState().resetWallet();

    expect(walletTotal()).toBe(0);
    expect(calculateYear(useBudgetStore.getState().snapshot, NOW).wallet.walletTotal).toBe(0);
  });

  it("archives pre-reset movements and leaves source transactions intact", () => {
    const snapshot = load();
    const allMovements = walletState(snapshot).movements;
    const earlier = allMovements.filter((item) => item.date < "2026-08-15");
    const mixedMonths = [...allMovements, { ...allMovements[0], id: "previous-month", date: "2026-07-15" }];
    const augustMovements = walletMovementsForMonth(mixedMonths, 2026, 8);
    const spendingCount = snapshot.years["2026"].spendingEntries.length;
    expect(earlier.length).toBeGreaterThan(0);
    expect(augustMovements.length).toBeLessThan(mixedMonths.length);
    expect(augustMovements.every((item) => item.date.startsWith("2026-08"))).toBe(true);

    useBudgetStore.getState().resetWallet();

    const after = useBudgetStore.getState().snapshot;
    expect(after.settings.walletHistoryHiddenBefore).toBe("2026-08-15");
    expect(after.settings.walletHistoryArchive?.[0].reason).toBe("reset");
    expect(after.settings.walletHistoryArchive?.[0].entries).toHaveLength(earlier.length);
    expect(after.years["2026"].spendingEntries).toHaveLength(spendingCount);
    const visible = walletMovementsForMonth(walletState(after).movements, 2026, 8, after.settings.walletHistoryHiddenBefore);
    expect(visible.every((item) => item.date >= "2026-08-15")).toBe(true);
  });

  it("offers a fix-as-reset archive without deleting wallet records", () => {
    const snapshot = load();
    const entryCount = snapshot.years["2026"].walletEntries.length;
    useBudgetStore.getState().addWalletEntry({
      year: 2026,
      month: 8,
      date: "2026-08-15",
      amount: 1,
      currency: snapshot.settings.baseCurrency,
      source: "Fix",
      type: "adjustment",
      note: "Correction",
    }, true);

    const after = useBudgetStore.getState().snapshot;
    expect(after.settings.walletHistoryHiddenBefore).toBe("2026-08-15");
    expect(after.settings.walletHistoryArchive?.[0].reason).toBe("fix");
    expect(after.years["2026"].walletEntries).toHaveLength(entryCount + 1);
  });

  it("does not hide history when an adjustment is not marked as a reset", () => {
    const snapshot = load();
    useBudgetStore.getState().addWalletEntry({
      year: 2026,
      month: 8,
      date: "2026-08-15",
      amount: 1,
      currency: snapshot.settings.baseCurrency,
      source: "Fix",
      type: "adjustment",
      note: "Correction",
    });

    expect(useBudgetStore.getState().snapshot.settings.walletHistoryHiddenBefore).toBeUndefined();
    expect(useBudgetStore.getState().snapshot.settings.walletHistoryArchive).toBeUndefined();
  });

  it("removes expired archive copies from the persisted settings", () => {
    const snapshot = load();
    snapshot.settings.walletHistoryArchive = [{
      id: "expired-archive",
      cutoffDate: "2026-08-01",
      archivedAt: "2026-07-01T00:00:00.000Z",
      expiresAt: "2026-07-08T00:00:00.000Z",
      reason: "reset",
      entries: [],
    }];
    load(snapshot);

    useBudgetStore.getState().pruneWalletHistoryArchive();

    expect(useBudgetStore.getState().snapshot.settings.walletHistoryArchive).toEqual([]);
  });

  it("writes one balancing adjustment rather than deleting the history", () => {
    const snapshot = load();
    const before = snapshot.years["2026"].walletEntries.length;
    const balance = walletTotal();

    const written = useBudgetStore.getState().resetWallet();

    const after = useBudgetStore.getState().snapshot.years["2026"].walletEntries;
    expect(after).toHaveLength(before + 1);
    expect(written).toBeCloseTo(-balance, 6);
    const adjustment = after[after.length - 1];
    expect(adjustment.type).toBe("adjustment");
    // A translation key, not a sentence: the store has no language, so the
    // ledger reads in whatever language the user is using when they look at
    // it rather than the one they were using when they pressed the button.
    expect(adjustment.source).toBe("@wallet.resetSource");
    expect(adjustment.amount).toBeCloseTo(-balance, 6);
  });

  it("releases the budget claim too, so all three balances land on zero", () => {
    /*
     * Zeroing the cash while leaving €600 of budget money "still available"
     * asserts a contradiction the user can see, and drives the personal
     * balance to −€600. The reset releases the claim first.
     */
    const snapshot = load();
    snapshot.years["2026"].walletEntries.push({
      id: "alloc-for-reset",
      year: 2026,
      month: 8,
      date: "2026-08-01",
      amount: 600,
      currency: snapshot.settings.baseCurrency,
      source: "Budget",
      type: "budget",
      note: "",
      createdAt: "2026-08-01T09:00:00.000Z",
    });
    load(snapshot);
    expect(walletState(useBudgetStore.getState().snapshot).budgetRemaining).toBeCloseTo(600, 6);

    useBudgetStore.getState().resetWallet();

    const after = walletState(useBudgetStore.getState().snapshot);
    expect(after.walletBalance).toBe(0);
    expect(after.budgetRemaining).toBeCloseTo(0, 6);
    expect(after.personalBalance).toBeCloseTo(0, 6);
  });

  it("leaves every unrelated record untouched", () => {
    const snapshot = load();
    const before = {
      spending: snapshot.years["2026"].spendingEntries.length,
      activities: snapshot.years["2026"].activities.length,
      wishlist: snapshot.years["2026"].wishlistItems.length,
      categories: snapshot.categories.length,
      budget: snapshot.settings.monthlyBudget,
      approvals: snapshot.budgetApprovals.length,
      closed: snapshot.years["2026"].closedMonths.length,
    };

    useBudgetStore.getState().resetWallet();

    const after = useBudgetStore.getState().snapshot;
    expect(after.years["2026"].spendingEntries).toHaveLength(before.spending);
    expect(after.years["2026"].activities).toHaveLength(before.activities);
    expect(after.years["2026"].wishlistItems).toHaveLength(before.wishlist);
    expect(after.categories).toHaveLength(before.categories);
    expect(after.settings.monthlyBudget).toBe(before.budget);
    expect(after.budgetApprovals).toHaveLength(before.approvals);
    expect(after.years["2026"].closedMonths).toHaveLength(before.closed);
  });

  it("does nothing at all when the balance is already zero", () => {
    const snapshot = load();
    snapshot.years["2026"].walletEntries = [];
    load(snapshot);

    const written = useBudgetStore.getState().resetWallet();

    // A €0.00 adjustment in the ledger forever is noise, so nothing is written
    // and the caller is told the difference.
    expect(written).toBeNull();
    expect(useBudgetStore.getState().snapshot.years["2026"].walletEntries).toHaveLength(0);
    expect(walletTotal()).toBe(0);
  });

  it("is recorded in the audit trail", () => {
    load();
    useBudgetStore.getState().resetWallet();
    const entry = useBudgetStore.getState().snapshot.auditLog[0];
    expect(entry.type).toBe("wallet");
    // A translation key, not a sentence: the store has no language, and the
    // audit trail outlives the session that wrote it. See domain/storedText.ts.
    expect(entry.summary).toBe("@audit.walletReset");
    expect(resolveStoredText(entry.summary, createTranslator("en"))).toMatch(/wallet balance to zero/i);
  });

  it("survives a reload — it is in the snapshot, not in a component", () => {
    load();
    useBudgetStore.getState().resetWallet();
    // Serialising and rehydrating is exactly what a reload does.
    const persisted = JSON.parse(JSON.stringify(useBudgetStore.getState().snapshot)) as BudgetSnapshot;
    load(persisted);
    expect(walletTotal()).toBe(0);
  });

  it("can be undone", () => {
    const snapshot = load();
    const before = walletState(snapshot).walletBalance;
    useBudgetStore.getState().resetWallet();
    expect(walletTotal()).toBe(0);

    useBudgetStore.getState().undo();

    expect(walletTotal()).toBeCloseTo(before, 6);
  });

  it("is refused while a historical period is locked", () => {
    const snapshot = load();
    snapshot.settings.selectedPeriodMode = "month";
    snapshot.settings.selectedYear = 2026;
    snapshot.settings.selectedMonth = 6;
    load(snapshot);
    const before = useBudgetStore.getState().snapshot.years["2026"].walletEntries.length;

    expect(useBudgetStore.getState().resetWallet()).toBeNull();
    expect(useBudgetStore.getState().snapshot.years["2026"].walletEntries).toHaveLength(before);
  });
});
