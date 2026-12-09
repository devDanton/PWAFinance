export interface ParsedInstallment {
  base: string;
  current: number;
  total: number;
}

export interface ExistingTransactionCandidate {
  id: string;
  workspace_id: string;
  credit_card_id: string | null;
  due_date: string | null;
  date: string;
  description: string;
  amount: number | string;
  type: 'income' | 'expense';
  category_id: string | null;
  payer_id: string | null;
  is_paid: boolean | null;
  occurrence_index: number | null;
}

export interface IncomingTransactionRow {
  originalIndex: number;
  workspace_id: string;
  created_by: string;
  type: 'income' | 'expense';
  amount: number;
  date: string;
  due_date: string;
  description: string;
  category_id: string | null;
  payer_id: string | null;
  credit_card_id: string | null;
  installments: number;
  is_paid: boolean;
}

export interface ReconcileUpdateItem {
  existingId: string;
  originalIndex: number;
  matchReason: 'same_billing_cycle' | 'installment_match';
  updateData: {
    date: string;
    due_date: string;
    description: string;
    amount: number;
    category_id: string | null;
    payer_id: string | null;
    is_paid: boolean;
    occurrence_index: number;
  };
}

export interface InsertTransactionItem extends IncomingTransactionRow {
  occurrence_index: number;
}

export interface ReconciliationPlan {
  toInsert: InsertTransactionItem[];
  toUpdate: ReconcileUpdateItem[];
  ignoredIndices: number[];
}

const INSTALLMENT_PATTERNS: RegExp[] = [
  // "... - Parcela 2/6", "... Parcela 2 de 6", "... - Parc. 02/06"
  /^(.+?)\s*(?:[-–—]\s*)?(?:parcela|parc\.?)\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\s*$/i,
  // "... (2/6)", "... (02/06)", "... (2 de 6)"
  /^(.+?)\s*\(\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\s*\)\s*$/i,
  // "... - 2/6"
  /^(.+?)\s*[-–—]\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/i,
];

const MAX_BILLING_CYCLE_DAY_DRIFT = 10;

export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseInstallmentDescription(description: string): ParsedInstallment | null {
  const trimmed = description.trim();
  if (!trimmed) return null;

  for (const pattern of INSTALLMENT_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (!match) continue;

    const rawBase = match[1];
    const current = parseInt(match[2], 10);
    const total = parseInt(match[3], 10);

    if (
      Number.isNaN(current) ||
      Number.isNaN(total) ||
      current < 1 ||
      total < 2 ||
      current > total ||
      total > 60
    ) {
      continue;
    }

    const base = normalizeText(rawBase).replace(/[-–—]+$/, '').trim();
    if (!base) continue;

    return { base, current, total };
  }

  return null;
}

export function parseIsoDateUtc(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day);
}

export function formatIsoDateUtc(timestamp: number): string {
  const d = new Date(timestamp);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function diffCalendarDays(dateA: string, dateB: string): number {
  const a = parseIsoDateUtc(dateA);
  const b = parseIsoDateUtc(dateB);
  if (a === null || b === null) return Number.POSITIVE_INFINITY;
  return Math.round(Math.abs(a - b) / 86_400_000);
}

export function isSameBillingCycle(dueDateA: string, dueDateB: string): boolean {
  if (!dueDateA || !dueDateB) return false;
  if (dueDateA.slice(0, 7) === dueDateB.slice(0, 7)) return true;
  return diffCalendarDays(dueDateA, dueDateB) <= MAX_BILLING_CYCLE_DAY_DRIFT;
}

export function getInstallmentAmountTolerance(amount: number): number {
  // Accommodates cent rounding differences on projected vs. closed-invoice installments
  // (e.g., R$ 333,35 vs R$ 333,33) without merging distinct purchases.
  return Math.max(0.5, Math.min(2.0, Math.abs(amount) * 0.01));
}

/**
 * Computes a padded [start, end] ISO date range that covers the full billing month
 * of the earliest and latest due dates plus a ±15-day buffer for month-boundary shifts.
 */
export function computeCandidateDateWindow(dueDates: string[]): { start: string; end: string } | null {
  let minUtc = Number.POSITIVE_INFINITY;
  let maxUtc = Number.NEGATIVE_INFINITY;

  for (const dateStr of dueDates) {
    const ts = parseIsoDateUtc(dateStr);
    if (ts === null) continue;
    if (ts < minUtc) minUtc = ts;
    if (ts > maxUtc) maxUtc = ts;
  }

  if (!Number.isFinite(minUtc) || !Number.isFinite(maxUtc)) return null;

  const minDate = new Date(minUtc);
  const startOfMinMonth = Date.UTC(minDate.getUTCFullYear(), minDate.getUTCMonth(), 1);
  const paddedStart = startOfMinMonth - 15 * 86_400_000;

  const maxDate = new Date(maxUtc);
  const endOfMaxMonth = Date.UTC(maxDate.getUTCFullYear(), maxDate.getUTCMonth() + 1, 0);
  const paddedEnd = endOfMaxMonth + 15 * 86_400_000;

  return {
    start: formatIsoDateUtc(paddedStart),
    end: formatIsoDateUtc(paddedEnd),
  };
}

export function buildExactTupleKey(row: {
  workspace_id: string;
  credit_card_id: string | null;
  due_date: string;
  date: string;
  description: string;
  amount: number | string;
}): string {
  return [
    row.workspace_id,
    row.credit_card_id ?? 'none',
    row.due_date,
    row.date,
    row.description.trim(),
    Number(row.amount).toFixed(2),
  ].join('|');
}

function allocateNextOccurrenceIndex(
  occupied: Map<string, Set<number>>,
  tupleKey: string
): number {
  let used = occupied.get(tupleKey);
  if (!used) {
    used = new Set<number>();
    occupied.set(tupleKey, used);
  }
  let candidate = 1;
  while (used.has(candidate)) {
    candidate += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Reconciles incoming CSV transactions against existing database transactions using
 * 1-to-1 matching in three priority passes:
 * 1. Exact match -> ignored as duplicate.
 * 2. Same card, same purchase date, same normalized description, same amount, same billing cycle
 *    (e.g., due_date shifted by weekend/holiday 16/12 vs 14/12) -> updated in-place.
 * 3. Installment match: same card, same merchant + X/Y, same billing cycle, amount within
 *    cent-rounding tolerance (handles closing-date purchase shifts & projected due_date shifts)
 *    -> updated in-place.
 * Unmatched rows are scheduled for insertion with collision-free occurrence_index values.
 */
export function buildReconciliationPlan(
  incomingRows: IncomingTransactionRow[],
  existingRows: ExistingTransactionCandidate[]
): ReconciliationPlan {
  const occupiedOccurrences = new Map<string, Set<number>>();
  for (const e of existingRows) {
    if (!e.due_date) continue;
    const key = buildExactTupleKey({
      workspace_id: e.workspace_id,
      credit_card_id: e.credit_card_id ?? null,
      due_date: e.due_date,
      date: e.date,
      description: e.description,
      amount: e.amount,
    });
    let set = occupiedOccurrences.get(key);
    if (!set) {
      set = new Set<number>();
      occupiedOccurrences.set(key, set);
    }
    set.add(e.occurrence_index ?? 1);
  }

  const parsedExisting = existingRows.map((row) => ({
    row,
    amountNum: Number(row.amount),
    effectiveDueDate: row.due_date || row.date,
    normalizedDesc: normalizeText(row.description),
    installment: parseInstallmentDescription(row.description),
  }));

  const parsedIncoming = incomingRows.map((row) => ({
    row: {
      ...row,
      description: row.description.trim(),
      amount: Number(row.amount.toFixed(2)),
    },
    normalizedDesc: normalizeText(row.description),
    installment: parseInstallmentDescription(row.description),
  }));

  const consumedExistingIds = new Set<string>();
  const resolvedIncomingIndices = new Set<number>();

  const ignoredIndices: number[] = [];
  const pendingUpdates: Array<{
    incoming: (typeof parsedIncoming)[number]['row'];
    existing: ExistingTransactionCandidate;
    matchReason: 'same_billing_cycle' | 'installment_match';
  }> = [];

  // Pass 1: Exact match (ignore as duplicate)
  for (const inc of parsedIncoming) {
    const incomingKey = buildExactTupleKey(inc.row);
    const match = parsedExisting.find((ex) => {
      if (consumedExistingIds.has(ex.row.id)) return false;
      if (!ex.row.due_date) return false;
      const existingKey = buildExactTupleKey({
        workspace_id: ex.row.workspace_id,
        credit_card_id: ex.row.credit_card_id ?? null,
        due_date: ex.row.due_date,
        date: ex.row.date,
        description: ex.row.description,
        amount: ex.amountNum,
      });
      return existingKey === incomingKey;
    });

    if (match) {
      consumedExistingIds.add(match.row.id);
      resolvedIncomingIndices.add(inc.row.originalIndex);
      ignoredIndices.push(inc.row.originalIndex);
    }
  }

  // Pass 2: Same purchase date, same normalized description, same amount, same billing cycle
  // (catches weekend-shifted due dates like 16/12 vs 14/12 on both installment & non-installment items)
  for (const inc of parsedIncoming) {
    if (resolvedIncomingIndices.has(inc.row.originalIndex)) continue;

    const candidates = parsedExisting
      .filter((ex) => {
        if (consumedExistingIds.has(ex.row.id)) return false;
        if (ex.row.workspace_id !== inc.row.workspace_id) return false;
        if ((ex.row.credit_card_id ?? null) !== (inc.row.credit_card_id ?? null)) return false;
        if (ex.row.type !== inc.row.type) return false;
        if (ex.row.date !== inc.row.date) return false;
        if (ex.normalizedDesc !== inc.normalizedDesc) return false;
        if (Math.abs(ex.amountNum - inc.row.amount) >= 0.005) return false;
        return isSameBillingCycle(ex.effectiveDueDate, inc.row.due_date);
      })
      .sort(
        (a, b) =>
          diffCalendarDays(a.effectiveDueDate, inc.row.due_date) -
          diffCalendarDays(b.effectiveDueDate, inc.row.due_date)
      );

    if (candidates.length > 0) {
      const best = candidates[0];
      consumedExistingIds.add(best.row.id);
      resolvedIncomingIndices.add(inc.row.originalIndex);
      pendingUpdates.push({
        incoming: inc.row,
        existing: best.row,
        matchReason: 'same_billing_cycle',
      });
    }
  }

  // Pass 3a & 3b: Installment match (exact amount first, then cent-rounding tolerance)
  const runInstallmentPass = (exactAmountOnly: boolean) => {
    for (const inc of parsedIncoming) {
      if (resolvedIncomingIndices.has(inc.row.originalIndex)) continue;
      if (!inc.installment) continue;

      const tolerance = exactAmountOnly ? 0.005 : getInstallmentAmountTolerance(inc.row.amount);

      const candidates = parsedExisting
        .filter((ex) => {
          if (consumedExistingIds.has(ex.row.id)) return false;
          if (!ex.installment) return false;
          if (ex.row.workspace_id !== inc.row.workspace_id) return false;
          if ((ex.row.credit_card_id ?? null) !== (inc.row.credit_card_id ?? null)) return false;
          if (ex.row.type !== inc.row.type) return false;
          if (ex.installment.base !== inc.installment!.base) return false;
          if (
            ex.installment.current !== inc.installment!.current ||
            ex.installment.total !== inc.installment!.total
          ) {
            return false;
          }
          if (!isSameBillingCycle(ex.effectiveDueDate, inc.row.due_date)) return false;
          const amountDiff = Math.abs(ex.amountNum - inc.row.amount);
          return exactAmountOnly ? amountDiff < tolerance : amountDiff <= tolerance;
        })
        .sort((a, b) => {
          const amountDiffA = Math.abs(a.amountNum - inc.row.amount);
          const amountDiffB = Math.abs(b.amountNum - inc.row.amount);
          if (amountDiffA !== amountDiffB) return amountDiffA - amountDiffB;

          const dueDiffA = diffCalendarDays(a.effectiveDueDate, inc.row.due_date);
          const dueDiffB = diffCalendarDays(b.effectiveDueDate, inc.row.due_date);
          if (dueDiffA !== dueDiffB) return dueDiffA - dueDiffB;

          return diffCalendarDays(a.row.date, inc.row.date) - diffCalendarDays(b.row.date, inc.row.date);
        });

      if (candidates.length > 0) {
        const best = candidates[0];
        consumedExistingIds.add(best.row.id);
        resolvedIncomingIndices.add(inc.row.originalIndex);
        pendingUpdates.push({
          incoming: inc.row,
          existing: best.row,
          matchReason: 'installment_match',
        });
      }
    }
  };

  runInstallmentPass(true);
  runInstallmentPass(false);

  // Build final updates with collision-free occurrence_index
  const toUpdate: ReconcileUpdateItem[] = pendingUpdates.map(({ incoming, existing, matchReason }) => {
    const targetKey = buildExactTupleKey(incoming);
    const nextOccurrence = allocateNextOccurrenceIndex(occupiedOccurrences, targetKey);

    return {
      existingId: existing.id,
      originalIndex: incoming.originalIndex,
      matchReason,
      updateData: {
        date: incoming.date,
        due_date: incoming.due_date,
        description: incoming.description,
        amount: incoming.amount,
        category_id: existing.category_id ?? incoming.category_id,
        payer_id: existing.payer_id ?? incoming.payer_id,
        is_paid: Boolean(existing.is_paid) || incoming.is_paid,
        occurrence_index: nextOccurrence,
      },
    };
  });

  // Remaining unresolved rows are brand new inserts
  const toInsert: InsertTransactionItem[] = [];
  for (const inc of parsedIncoming) {
    if (resolvedIncomingIndices.has(inc.row.originalIndex)) continue;
    const targetKey = buildExactTupleKey(inc.row);
    const nextOccurrence = allocateNextOccurrenceIndex(occupiedOccurrences, targetKey);

    toInsert.push({
      ...inc.row,
      occurrence_index: nextOccurrence,
    });
  }

  return {
    toInsert,
    toUpdate,
    ignoredIndices,
  };
}

export interface DuplicateScanRecord {
  id: string;
  workspace_id: string;
  credit_card_id: string | null;
  due_date: string | null;
  date: string;
  description: string;
  amount: number | string;
  type: 'income' | 'expense';
  is_paid: boolean | null;
  created_at?: string | null;
  has_splits?: boolean;
  card_name?: string | null;
  category_name?: string | null;
  payer_name?: string | null;
}

export interface DuplicateGroup {
  groupId: string;
  reason: 'installment_duplicate' | 'billing_cycle_shift';
  keep: DuplicateScanRecord;
  duplicates: DuplicateScanRecord[];
}

function compareKeepPriority(a: DuplicateScanRecord, b: DuplicateScanRecord): number {
  // Higher score wins (kept).
  // 1. Prefer paid transactions
  const paidDiff = Number(Boolean(b.is_paid)) - Number(Boolean(a.is_paid));
  if (paidDiff !== 0) return paidDiff;

  // 2. Prefer transactions with splits
  const splitsDiff = Number(Boolean(b.has_splits)) - Number(Boolean(a.has_splits));
  if (splitsDiff !== 0) return splitsDiff;

  // 3. Prefer more recent purchase/closing date (e.g. closed invoice 2026-11-07 vs projected 2026-10-07)
  if (a.date !== b.date) {
    return b.date.localeCompare(a.date);
  }

  // 4. Prefer more recent created_at timestamp (later import)
  const createdA = a.created_at || '';
  const createdB = b.created_at || '';
  if (createdA !== createdB) {
    return createdB.localeCompare(createdA);
  }

  return b.id.localeCompare(a.id);
}

/**
 * Scans existing transactions in a workspace to detect duplicates caused by
 * projected installments vs. closed invoices or weekend-shifted due dates.
 * Intentionally avoids flagging legitimate identical same-day non-installment rows
 * (where date and due_date are identical).
 */
export function findDuplicateTransactionGroups(
  records: DuplicateScanRecord[]
): DuplicateGroup[] {
  const enriched = records.map((record) => ({
    record,
    amountNum: Number(record.amount),
    effectiveDueDate: record.due_date || record.date,
    normalizedDesc: normalizeText(record.description),
    installment: parseInstallmentDescription(record.description),
  }));

  // Partition by workspace + card + type to keep comparisons fast and strictly scoped
  const buckets = new Map<string, typeof enriched>();
  for (const item of enriched) {
    const bucketKey = `${item.record.workspace_id}|${item.record.credit_card_id ?? 'none'}|${item.record.type}`;
    let list = buckets.get(bucketKey);
    if (!list) {
      list = [];
      buckets.set(bucketKey, list);
    }
    list.push(item);
  }

  const groups: DuplicateGroup[] = [];

  for (const items of buckets.values()) {
    const visited = new Set<string>();

    // Pass A: Installment duplicates (same merchant + X/Y, same billing cycle, amount within tolerance)
    const installmentItems = items.filter((item) => item.installment !== null);
    for (let i = 0; i < installmentItems.length; i++) {
      const anchor = installmentItems[i];
      if (visited.has(anchor.record.id)) continue;

      const cluster: typeof enriched = [anchor];
      for (let j = i + 1; j < installmentItems.length; j++) {
        const candidate = installmentItems[j];
        if (visited.has(candidate.record.id)) continue;
        if (candidate.installment!.base !== anchor.installment!.base) continue;
        if (
          candidate.installment!.current !== anchor.installment!.current ||
          candidate.installment!.total !== anchor.installment!.total
        ) {
          continue;
        }
        if (!isSameBillingCycle(anchor.effectiveDueDate, candidate.effectiveDueDate)) continue;
        const tolerance = Math.min(
          getInstallmentAmountTolerance(anchor.amountNum),
          getInstallmentAmountTolerance(candidate.amountNum)
        );
        if (Math.abs(anchor.amountNum - candidate.amountNum) > tolerance) continue;

        cluster.push(candidate);
      }

      if (cluster.length >= 2) {
        cluster.forEach((c) => visited.add(c.record.id));
        const sorted = cluster.map((c) => c.record).sort(compareKeepPriority);
        groups.push({
          groupId: `inst:${sorted[0].id}`,
          reason: 'installment_duplicate',
          keep: sorted[0],
          duplicates: sorted.slice(1),
        });
      }
    }

    // Pass B: Non-installment duplicates with shifted due_date in the same billing cycle
    const remainingItems = items.filter((item) => !visited.has(item.record.id));
    for (let i = 0; i < remainingItems.length; i++) {
      const anchor = remainingItems[i];
      if (visited.has(anchor.record.id)) continue;

      const cluster: typeof enriched = [anchor];
      for (let j = i + 1; j < remainingItems.length; j++) {
        const candidate = remainingItems[j];
        if (visited.has(candidate.record.id)) continue;
        if (candidate.record.date !== anchor.record.date) continue;
        if (candidate.normalizedDesc !== anchor.normalizedDesc) continue;
        if (Math.abs(candidate.amountNum - anchor.amountNum) >= 0.005) continue;
        // Must have a shifted due_date (otherwise it is an intentional occurrence_index sibling)
        if (candidate.effectiveDueDate === anchor.effectiveDueDate) continue;
        if (!isSameBillingCycle(anchor.effectiveDueDate, candidate.effectiveDueDate)) continue;

        cluster.push(candidate);
      }

      if (cluster.length >= 2) {
        cluster.forEach((c) => visited.add(c.record.id));
        const sorted = cluster.map((c) => c.record).sort(compareKeepPriority);
        groups.push({
          groupId: `shift:${sorted[0].id}`,
          reason: 'billing_cycle_shift',
          keep: sorted[0],
          duplicates: sorted.slice(1),
        });
      }
    }
  }

  return groups.sort((a, b) =>
    (a.keep.due_date || a.keep.date).localeCompare(b.keep.due_date || b.keep.date)
  );
}
