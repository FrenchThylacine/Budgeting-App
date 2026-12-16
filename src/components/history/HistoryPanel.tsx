import React, { useEffect, useMemo, useState } from "react";
import { calculateYear } from "../../domain/calculations";
import { formatMoney } from "../../domain/currency";
import { walletState } from "../../domain/wallet";
import { formatDualMoney, statusLabelKey } from "../../utils/formatters";
import { formatDateTime } from "../../domain/dates";
import { useBudgetStore } from "../../store/budgetStore";
import type { AuditLog, AuditType, Settings, WalletEntry, WalletHistoryArchiveEntry } from "../../domain/types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Section } from "../ui/Section";
import { AlertTriangle, CheckCircle2, Lock, Pencil, ShieldAlert, StickyNote, Trash2 } from "lucide-react";
import { useTranslation } from "../../i18n/useTranslation";
import { resolveStoredText } from "../../domain/storedText";
import { formatPeriodToken } from "../../domain/periods";
import { MovementSheet } from "../wallet/WalletPanel";

type Tab = "periods" | "closures" | "approvals" | "wallet" | "fixes" | "audit";

/** Keys, not words: this table is module-level and has no translator. */
const AUDIT_FILTERS: { value: AuditType | "all" | "historical"; labelKey: string }[] = [
  { value: "all", labelKey: "history.filterAll" },
  { value: "historical", labelKey: "history.historicalEdits" },
  { value: "spending", labelKey: "nav.spending" },
  { value: "activity", labelKey: "nav.activities" },
  { value: "wishlist", labelKey: "nav.wishlist" },
  { value: "wallet", labelKey: "nav.wallet" },
  { value: "rollover", labelKey: "history.monthClose" },
  { value: "settings", labelKey: "nav.settings" },
  { value: "delete", labelKey: "history.filterDeletions" },
];

export const HistoryPanel: React.FC = () => {
  const { t, monthNames, formatDate } = useTranslation();
  const snapshot = useBudgetStore((s) => s.snapshot);
  const pruneWalletHistoryArchive = useBudgetStore((s) => s.pruneWalletHistoryArchive);
  const updateWalletEntry = useBudgetStore((s) => s.updateWalletEntry);
  const removeWalletEntry = useBudgetStore((s) => s.removeWalletEntry);
  const removeWalletEntries = useBudgetStore((s) => s.removeWalletEntries);
  const mutable = useBudgetStore((s) => s.isCurrentPeriodMutable)();
  const calculation = useMemo(() => calculateYear(snapshot), [snapshot]);
  const setMonthlyNote = useBudgetStore((s) => s.setMonthlyNote);
  const [tab, setTab] = useState<Tab>("fixes");
  const [auditFilter, setAuditFilter] = useState<AuditType | "all" | "historical">("all");
  /** Which month's note is being edited, and the text as it is being typed. */
  const [noteMonth, setNoteMonth] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [editingFix, setEditingFix] = useState<WalletEntry | null>(null);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    pruneWalletHistoryArchive();
    const expiry = Math.min(...(snapshot.settings.walletHistoryArchive ?? []).map((batch) => Date.parse(batch.expiresAt)).filter((time) => time > Date.now()));
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(pruneWalletHistoryArchive, Math.max(0, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [snapshot.settings.walletHistoryArchive, pruneWalletHistoryArchive]);

  const monthlyNotes = snapshot.years[String(snapshot.settings.selectedYear)]?.monthlyNotes ?? {};

  const closedMonths = useMemo(
    () =>
      Object.values(snapshot.years)
        .flatMap((record) => record.closedMonths.map((entry) => ({ ...entry, year: record.year })))
        .sort((a, b) => b.year - a.year || b.month - a.month),
    [snapshot.years],
  );

  const approvals = useMemo(
    () => [...snapshot.budgetApprovals].sort((a, b) => b.decidedAt.localeCompare(a.decidedAt)),
    [snapshot.budgetApprovals],
  );

  const auditEntries = useMemo(() => {
    if (auditFilter === "all") return snapshot.auditLog;
    if (auditFilter === "historical") return snapshot.auditLog.filter((entry) => entry.historicalEdit);
    return snapshot.auditLog.filter((entry) => entry.type === auditFilter);
  }, [snapshot.auditLog, auditFilter]);

  const historicalEditCount = useMemo(
    () => snapshot.auditLog.filter((entry) => entry.historicalEdit).length,
    [snapshot.auditLog],
  );

  const selectedMonthKey = `${snapshot.settings.selectedYear}-${String(snapshot.settings.selectedMonth).padStart(2, "0")}`;
  const allWalletMovements = useMemo(() => walletState(snapshot).movements, [snapshot]);
  const internalCorrections = useMemo(() => allWalletMovements.filter((movement) =>
    movement.kind === "fix"
    && (!snapshot.settings.walletHistoryHiddenBefore || movement.date >= snapshot.settings.walletHistoryHiddenBefore),
  ), [allWalletMovements, snapshot.settings.walletHistoryHiddenBefore]);
  const olderWallet = useMemo(() => allWalletMovements.filter((movement) =>
    movement.date.slice(0, 7) !== selectedMonthKey
    && movement.kind !== "fix"
    && (!snapshot.settings.walletHistoryHiddenBefore || movement.date >= snapshot.settings.walletHistoryHiddenBefore),
  ), [allWalletMovements, selectedMonthKey, snapshot.settings.walletHistoryHiddenBefore]);
  const archiveBatches = useMemo(() => (snapshot.settings.walletHistoryArchive ?? [])
    .filter((batch) => Date.parse(batch.expiresAt) > Date.now())
    .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt)), [snapshot.settings.walletHistoryArchive]);
  const olderWalletGroups = useMemo(() => {
    const groups = new Map<string, typeof olderWallet>();
    for (const item of olderWallet) {
      const key = item.date.slice(0, 7);
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    return [...groups.entries()];
  }, [olderWallet]);

  const toggleHistorySelection = (id: string) => {
    setSelectedHistoryIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const deleteHistory = (ids: string[], messageKey: string) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    if (!window.confirm(t(messageKey, { count: unique.length }))) return;
    removeWalletEntries(unique);
    setSelectedHistoryIds(new Set());
  };

  const tabs: { value: Tab; labelKey: string; count?: number }[] = [
    { value: "fixes", labelKey: "wallet.fixes", count: internalCorrections.length },
    { value: "periods", labelKey: "history.periods" },
    { value: "closures", labelKey: "history.monthCloses", count: closedMonths.length },
    { value: "approvals", labelKey: "history.budgetApprovals", count: approvals.length },
    { value: "wallet", labelKey: "wallet.ledger", count: new Set([
      ...olderWallet.map((item) => item.id),
      ...archiveBatches.flatMap((batch) => batch.entries.map((item) => item.id)),
    ]).size },
    { value: "audit", labelKey: "history.auditTrail", count: snapshot.auditLog.length },
  ];

  return (
    /* A section on the Statistics tab rather than a destination of its own.

       Closed periods, month closes, budget approvals and the audit trail are a
       *record*, and a record is something you consult while looking at the
       numbers — not a fourth thing in the navigation competing with the
       dashboard. Collapsed by default: it is the least-read and longest thing
       on the tab, and the one most people never open. */
    <div style={{ display: "grid", gap: 20 }}>
      <Section title={t("history.financialHistory")} collapsible defaultOpen>
        <div className="text-caption" style={{ marginBottom: 12 }}>
          {t("history.closedPeriodsRetain")}
        </div>

        {historicalEditCount > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "10px 14px",
              marginBottom: 12,
              background: "var(--warning-soft)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-md)",
              fontSize: 13,
            }}
          >
            <ShieldAlert size={16} style={{ color: "var(--warning-text)", flexShrink: 0 }} />
            <span>
              {t("history.rewroteClosed", { count: historicalEditCount })}
            </span>
            <button
              className="btn btn-ghost btn-sm"
              style={{ marginLeft: "auto" }}
              onClick={() => {
                setTab("audit");
                setAuditFilter("historical");
              }}
            >
              Review
            </button>
          </div>
        )}

        <div className="segmented" role="tablist" aria-label={t("history.historySections")}>
          {tabs.map((entry) => (
            <button
              key={entry.value}
              role="tab"
              aria-selected={tab === entry.value}
              className={`segmented-item ${tab === entry.value ? "active" : ""}`}
              onClick={() => setTab(entry.value)}
            >
              {t(entry.labelKey)}
              {entry.count != null && <span className="segmented-count">{entry.count}</span>}
            </button>
          ))}
        </div>
      </Section>

      {/* ── Monthly period summary ── */}
      {tab === "periods" && (
        <div className="item-list">
          {calculation.monthlyTrend.map((period) => {
            const month = period.month ?? 0;
            const stored = monthlyNotes[month];
            const isEditing = noteMonth === month;
            return (
              <div className="item-row" key={month} style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
                <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                  <div className="text-callout" style={{ fontWeight: 600 }}>
                    {period.label} {period.year}
                  </div>
                  <div className="text-footnote">
                    {t(statusLabelKey(period.status))} · {t("common.transactions", { count: period.entryCount })}
                    {period.externalCount ? ` · ${t("history.paidByOthers", { count: period.externalCount })}` : ""}
                  </div>
                  {/* The note lives with the month it describes: "the boiler
                      broke" is why March cost what it did, and a year later
                      that is the only thing that explains the figure. */}
                  {stored && !isEditing && (
                    <div className="text-caption" style={{ marginTop: 6, overflowWrap: "anywhere" }}>
                      <StickyNote size={12} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
                      {stored.note}
                    </div>
                  )}
                  {isEditing && (
                    <form
                      style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}
                      onSubmit={(event) => {
                        event.preventDefault();
                        setMonthlyNote(period.year, month, noteDraft);
                        setNoteMonth(null);
                      }}
                    >
                      <input
                        className="input"
                        autoFocus
                        aria-label={t("history.noteFor", { period: `${period.label} ${period.year}` })}
                        placeholder={t("history.whyThisMonthLookedThe")}
                        value={noteDraft}
                        onChange={(event) => setNoteDraft(event.target.value)}
                        style={{ flex: "1 1 220px", minWidth: 0 }}
                      />
                      <button className="btn btn-primary btn-sm" type="submit">{t("history.save")}</button>
                      <button className="btn btn-ghost btn-sm" type="button" onClick={() => setNoteMonth(null)}>
                        Cancel
                      </button>
                    </form>
                  )}
                </div>
                <div className="row-trailing" style={{ alignItems: "flex-start" }}>
                  <strong>{formatDualMoney(period.total, snapshot.settings)}</strong>
                  {!isEditing && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setNoteMonth(month);
                        setNoteDraft(stored?.note ?? "");
                      }}
                    >
                      <StickyNote size={13} /> {t(stored ? "history.editNote" : "history.addNote")}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Month close records ── */}
      {tab === "closures" && (
        closedMonths.length === 0 ? (
          <EmptyState
            title={t("history.noMonthsClosedYet")}
            description={t("history.closingAMonthRecordsIts")}
          />
        ) : (
          <div className="item-list">
            {closedMonths.map((record) => {
              const blocked = record.status === "blocked-missing-data";
              const withRollover = record.status === "closed-with-rollover";
              return (
                <div className="item-row" key={record.id} style={{ alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <div
                      className="text-callout"
                      style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                    >
                      {/* Locale month names. `monthName()` answers in English
                          whatever the interface language is. */}
                      {monthNames()[record.month - 1] ?? record.month} {record.year}
                      <Badge tone={blocked ? "warning" : withRollover ? "success" : "neutral"}>
                        {t(blocked ? "history.blocked" : withRollover ? "history.rolloverApplied" : "history.closed")}
                      </Badge>
                    </div>
                    <div className="text-footnote">
                      {formatDateTime(record.confirmedAt)}
                      {record.note ? <span className="user-text"> · {record.note}</span> : ""}
                    </div>
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <strong>{formatDualMoney(record.spendTotal, snapshot.settings)}</strong>
                    <div
                      className="text-footnote"
                      style={{
                        color:
                          record.delta == null
                            ? undefined
                            : record.delta < 0
                            ? "var(--danger-text)"
                            : "var(--success-text)",
                      }}
                    >
                      {record.delta == null
                        ? t("history.deltaUnavailable")
                        : t("history.delta", { amount: formatDualMoney(record.delta, snapshot.settings, { showSign: true }) })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* ── Budget approvals (previously never rendered) ── */}
      {tab === "approvals" && (
        approvals.length === 0 ? (
          <EmptyState title={t("history.noBudgetApprovals")} description={t("history.approvedBudgetsAreRetainedHere")} />
        ) : (
          <div className="item-list">
            {approvals.map((approval) => {
              const isApproved = approval.status === "approved";
              return (
                <div className="item-row" key={approval.id} style={{ alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <div
                      className="text-callout"
                      style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                    >
                      {isApproved ? (
                        <CheckCircle2 size={15} style={{ color: "var(--success-text)" }} />
                      ) : (
                        <AlertTriangle size={15} style={{ color: "var(--text-tertiary)" }} />
                      )}
                      {monthNames()[approval.month - 1] ?? approval.month} {approval.year}
                      <Badge tone={isApproved ? "success" : "neutral"}>{t(isApproved ? "common.approved" : "common.rejected")}</Badge>
                      <span
                        className="text-footnote"
                        style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--text-tertiary)" }}
                        title={t("history.approvalsArePermanentDecisionRecords")}
                      >
                        <Lock size={11} /> {t("history.immutable")}
                      </span>
                    </div>
                    <div className="text-footnote">
                      {t("history.decidedOn", { when: formatDateTime(approval.decidedAt) })} ·{" "}
                      {t("history.suggestedFrom", {
                        suggested: formatDualMoney(approval.suggestedAmount, snapshot.settings),
                        recurring: formatDualMoney(approval.recurringTotal, snapshot.settings),
                      })}
                      {approval.note ? ` · ${resolveStoredText(approval.note, t)}` : ""}
                    </div>
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <strong>
                      {approval.approvedAmount != null
                        ? formatDualMoney(approval.approvedAmount, snapshot.settings)
                        : "—"}
                    </strong>
                    <div className="text-footnote">{t(isApproved ? "history.approvedAmount" : "history.notApproved")}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {tab === "wallet" && (
        <div style={{ display: "grid", gap: 14 }}>
          {(() => {
            const deletable = [
              ...olderWallet.filter((item) => !item.loanId),
              ...archiveBatches.flatMap((batch) => batch.entries.filter((item) => !item.loanId)),
            ];
            const ids = deletable.map((item) => item.id);
            return ids.length > 0 ? (
              <div className="row-actions" style={{ justifyContent: "flex-end", gap: 8 }}>
                <span className="text-caption">{t("wallet.historySelected", { count: selectedHistoryIds.size })}</span>
                <Button size="sm" variant="ghost" disabled={selectedHistoryIds.size === 0} onClick={() => deleteHistory([...selectedHistoryIds].filter((id) => ids.includes(id)), "wallet.deleteHistoryConfirm")}>
                  {t("wallet.deleteSelectedHistory")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => deleteHistory(ids, "wallet.deleteHistoryConfirm")}>{t("wallet.deleteAllHistory")}</Button>
              </div>
            ) : null;
          })()}
          {archiveBatches.length > 0 && (
            <Section title={t("wallet.historyArchive")} collapsible defaultOpen>
              <div className="item-list">
                {archiveBatches.map((batch) => (
                  <details className="wallet-history-archive" key={batch.id}>
                    <summary className="wallet-history-archive-title">
                      <span>{t(batch.reason === "reset" ? "wallet.historyArchiveReset" : "wallet.historyArchiveFix", { date: batch.cutoffDate })}</span>
                      <span className="text-footnote">{t("wallet.historyExpires", { date: formatDate(batch.expiresAt, { month: "short", day: "numeric", year: "numeric" }) })}</span>
                    </summary>
                    <div className="item-list">
                      {batch.entries.map((item) => <WalletHistoryRow key={item.id} movement={item} settings={snapshot.settings} t={t} formatDate={formatDate} selectable={!item.loanId} selected={selectedHistoryIds.has(item.id)} onToggle={() => toggleHistorySelection(item.id)} />)}
                    </div>
                  </details>
                ))}
              </div>
            </Section>
          )}
          {olderWalletGroups.length > 0 && (
            <Section title={t("wallet.historyOlder")} collapsible defaultOpen>
              <div className="item-list">
                {olderWalletGroups.map(([key, entries]) => (
                  <details className="wallet-history-month" key={key} open>
                    <summary className="wallet-history-archive-title">
                      <span>{formatDate(`${key}-01`, { month: "long", year: "numeric" })}</span>
                      <span className="wallet-movement-count">{entries.length}</span>
                    </summary>
                    <div className="item-list">
                      {entries.map((item) => <WalletHistoryRow key={item.id} movement={item} settings={snapshot.settings} t={t} formatDate={formatDate} selectable={!item.loanId} selected={selectedHistoryIds.has(item.id)} onToggle={() => toggleHistorySelection(item.id)} />)}
                    </div>
                  </details>
                ))}
              </div>
            </Section>
          )}
          {archiveBatches.length === 0 && olderWalletGroups.length === 0 && (
            <EmptyState title={t("wallet.historyEmpty")} description={t("history.changesRecordedHere")} />
          )}
        </div>
      )}

      {tab === "fixes" && (
        <Section title={t("wallet.internalCorrections")}>
          <p className="text-caption">{t("wallet.internalCorrectionsBody")}</p>
          {internalCorrections.length === 0 ? (
            <EmptyState title={t("wallet.historyEmpty")} description={t("wallet.internalCorrectionMarkerHint")} />
          ) : (
            <div className="item-list">
              <div className="row-actions" style={{ justifyContent: "flex-end", gap: 8 }}>
                <span className="text-caption">{t("wallet.historySelected", { count: selectedHistoryIds.size })}</span>
                <Button size="sm" variant="ghost" disabled={selectedHistoryIds.size === 0} onClick={() => deleteHistory(internalCorrections.map((item) => item.id).filter((id) => selectedHistoryIds.has(id)), "wallet.deleteFixHistoryConfirm")}>
                  {t("wallet.deleteSelectedHistory")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => deleteHistory(internalCorrections.map((item) => item.id), "wallet.deleteFixHistoryConfirm")}>{t("wallet.deleteAllHistory")}</Button>
              </div>
              {internalCorrections.map((item) => {
                const editable = mutable && item.date.slice(0, 7) === selectedMonthKey;
                const edit = () => {
                  const entry = Object.values(snapshot.years).flatMap((record) => record.walletEntries).find((candidate) => candidate.id === item.id);
                  if (entry) setEditingFix(entry);
                };
                const remove = () => {
                  if (editable && window.confirm(t("spending.confirmDelete"))) removeWalletEntry(item.id);
                };
                return <WalletHistoryRow key={item.id} movement={item} settings={snapshot.settings} t={t} formatDate={formatDate} onEdit={editable ? edit : undefined} onDelete={editable ? remove : undefined} selectable selected={selectedHistoryIds.has(item.id)} onToggle={() => toggleHistorySelection(item.id)} />;
              })}
            </div>
          )}
        </Section>
      )}

      {editingFix && (
        <MovementSheet
          editing={editingFix}
          onClose={() => setEditingFix(null)}
          onSubmit={(input) => {
            const treatAsReset = input.type === "adjustment"
              && window.confirm(t("wallet.archiveBeforeFixConfirm", { date: input.date }));
            updateWalletEntry(editingFix.id, {
              amount: input.direction === "out" ? -Math.abs(input.amount) : Math.abs(input.amount),
              currency: input.currency,
              date: input.date,
              year: Number(input.date.slice(0, 4)),
              month: Number(input.date.slice(5, 7)),
              source: input.source,
              note: input.note,
              type: input.type,
            }, treatAsReset);
            setEditingFix(null);
          }}
        />
      )}

      {/* ── Audit trail ── */}
      {tab === "audit" && (
        <>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
            {AUDIT_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                className={`chip ${auditFilter === filter.value ? "active" : ""}`}
                onClick={() => setAuditFilter(filter.value)}
              >
                {t(filter.labelKey)}
                {filter.value === "historical" && historicalEditCount > 0 ? ` (${historicalEditCount})` : ""}
              </button>
            ))}
          </div>

          {auditEntries.length === 0 ? (
            <EmptyState
              title={t("report.noDataRecorded")}
              description={
                auditFilter === "historical"
                  ? t("history.noHistoricalEdits")
                  : t("history.changesRecordedHere")
              }
            />
          ) : (
            <div className="item-list">
              {auditEntries.slice(0, 200).map((entry) => (
                <AuditRow key={entry.id} entry={entry} />
              ))}
            </div>
          )}

          {auditEntries.length > 200 && (
            <div className="text-note" style={{ textAlign: "center" }}>
              {t("history.showingRecent", { shown: 200, total: auditEntries.length })}
            </div>
          )}
        </>
      )}
    </div>
  );
};

const AuditRow: React.FC<{ entry: AuditLog }> = ({ entry }) => {
  const { t, language } = useTranslation();
  return (
  <div
    className="item-row"
    style={{
      alignItems: "flex-start",
      ...(entry.historicalEdit ? { borderLeft: "3px solid var(--warning)" } : {}),
    }}
  >
    <div style={{ minWidth: 0 }}>
      <div
        className="text-callout"
        style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
      >
        {entry.historicalEdit && <ShieldAlert size={14} style={{ color: "var(--warning-text)", flexShrink: 0 }} />}
        {/* The store had no language when it wrote this. See domain/storedText.ts:
            a summary it produced is a `@key` resolved here, in the language
            being read now; a summary a user typed passes through untouched. */}
        <span style={{ overflowWrap: "anywhere" }}>{resolveStoredText(entry.summary, t)}</span>
      </div>
      <div className="text-footnote">
        {formatDateTime(entry.createdAt)} · {entry.type}
        {entry.historicalPeriod ? ` · ${t("history.rewrote", { period: formatPeriodToken(entry.historicalPeriod, language) })}` : ""}
      </div>
    </div>
    {entry.historicalEdit && <Badge tone="warning">{t("history.historical")}</Badge>}
  </div>
  );
};

const WalletHistoryRow: React.FC<{
  movement: WalletHistoryArchiveEntry;
  settings: Settings;
  t: (key: string, params?: Record<string, string | number | null | undefined>) => string;
  formatDate: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) => string;
  onEdit?: () => void;
  onDelete?: () => void;
  selectable?: boolean;
  selected?: boolean;
  onToggle?: () => void;
}> = ({ movement, settings, t, formatDate, onEdit, onDelete, selectable, selected, onToggle }) => {
  const out = movement.direction === "out";
  const displayCurrency = movement.displayCurrency ?? settings.walletCurrency ?? settings.baseCurrency;
  const showYear = movement.date.slice(0, 4) !== new Date().getFullYear().toString();
  return (
    <div className="item-row wallet-row" data-direction={movement.direction} data-tone={out ? "warning" : "success"}>
      {selectable && <input type="checkbox" checked={selected ?? false} onChange={onToggle} aria-label={t("wallet.selectHistoryRow")} />}
      <div style={{ minWidth: 0, flex: "1 1 auto" }}>
        <div className="text-callout wallet-row-title">{resolveStoredText(movement.label, t)}</div>
        <div className="text-footnote">
          {formatDate(movement.date, { day: "numeric", month: "short", ...(showYear ? { year: "numeric" } : {}) })}
          {movement.note ? <span className="user-text"> · {resolveStoredText(movement.note, t)}</span> : ""}
        </div>
      </div>
      <div className="row-trailing">
        <strong className={out ? "wallet-amount-out" : "wallet-amount-in"}>
          {out ? "−" : "+"}{formatMoney(movement.amountNative, movement.currency, settings.currencyDisplayMode)}
        </strong>
        {movement.currency !== displayCurrency && (
          <div className="text-footnote">≈ {formatMoney(movement.amountBase, displayCurrency, settings.currencyDisplayMode)}</div>
        )}
        {(onEdit || onDelete) && (
          <div className="row-actions">
            {onEdit && <Button size="sm" variant="ghost" icon onClick={onEdit} aria-label={t("common.edit")} title={t("common.edit")}><Pencil size={15} /></Button>}
            {onDelete && <Button size="sm" variant="ghost" icon onClick={onDelete} aria-label={t("common.delete")} title={t("common.delete")}><Trash2 size={15} /></Button>}
          </div>
        )}
      </div>
    </div>
  );
};
