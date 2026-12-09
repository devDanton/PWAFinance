import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReconciliationPlan,
  computeCandidateDateWindow,
  findDuplicateTransactionGroups,
  isSameBillingCycle,
  parseInstallmentDescription,
  type DuplicateScanRecord,
  type ExistingTransactionCandidate,
  type IncomingTransactionRow,
} from './transaction-dedup.ts';

const WORKSPACE_ID = 'ws-1';
const USER_ID = 'user-1';
const CARD_NUBANK_LAUREN = 'card-nubank-lauren';
const CARD_OTHER = 'card-other';

function makeExisting(
  id: string,
  overrides: Partial<ExistingTransactionCandidate>
): ExistingTransactionCandidate {
  return {
    id,
    workspace_id: WORKSPACE_ID,
    credit_card_id: CARD_NUBANK_LAUREN,
    due_date: '2026-12-16',
    date: '2026-10-07',
    description: 'Teste',
    amount: 100,
    type: 'expense',
    category_id: 'cat-default',
    payer_id: 'payer-default',
    is_paid: false,
    occurrence_index: 1,
    ...overrides,
  };
}

function makeIncoming(
  originalIndex: number,
  overrides: Partial<IncomingTransactionRow>
): IncomingTransactionRow {
  return {
    originalIndex,
    workspace_id: WORKSPACE_ID,
    created_by: USER_ID,
    type: 'expense',
    amount: 100,
    date: '2026-11-07',
    due_date: '2026-12-14',
    description: 'Teste',
    category_id: 'cat-csv',
    payer_id: 'payer-csv',
    credit_card_id: CARD_NUBANK_LAUREN,
    installments: 1,
    is_paid: false,
    ...overrides,
  };
}

describe('parseInstallmentDescription', () => {
  it('parses Nubank, manual app, and Brazilian installment formats consistently', () => {
    assert.deepEqual(parseInstallmentDescription('App *Lelabrandao - Parcela 6/6'), {
      base: 'app *lelabrandao',
      current: 6,
      total: 6,
    });
    assert.deepEqual(parseInstallmentDescription('Barbearia - Parcela 2/6'), {
      base: 'barbearia',
      current: 2,
      total: 6,
    });
    assert.deepEqual(parseInstallmentDescription('Barbearia (2/6)'), {
      base: 'barbearia',
      current: 2,
      total: 6,
    });
    assert.deepEqual(parseInstallmentDescription('Barbearia Parc. 02 de 06'), {
      base: 'barbearia',
      current: 2,
      total: 6,
    });
    assert.deepEqual(parseInstallmentDescription('Shein *Shein.Com - 4/5'), {
      base: 'shein *shein.com',
      current: 4,
      total: 5,
    });
  });

  it('returns null for non-installment descriptions and invalid fractions', () => {
    assert.equal(parseInstallmentDescription('iFood - NuPay'), null);
    assert.equal(parseInstallmentDescription('Google Google*One 01m'), null);
    assert.equal(parseInstallmentDescription('Posto 24/7'), null);
    assert.equal(parseInstallmentDescription('Compra 05/12'), null);
    assert.equal(parseInstallmentDescription('Fatura 01/2026'), null);
  });
});

describe('isSameBillingCycle & computeCandidateDateWindow', () => {
  it('matches same month and small month-boundary shifts while separating distinct months', () => {
    assert.equal(isSameBillingCycle('2026-12-16', '2026-12-14'), true);
    assert.equal(isSameBillingCycle('2026-11-30', '2026-12-02'), true);
    assert.equal(isSameBillingCycle('2026-12-16', '2027-01-14'), false);
  });

  it('computes padded candidate fetch window', () => {
    assert.deepEqual(computeCandidateDateWindow(['2026-12-14', '2027-04-14']), {
      start: '2026-11-16',
      end: '2027-05-15',
    });
  });
});

describe('buildReconciliationPlan - Nubank Lauren December CSV scenario', () => {
  const existingFromNovImport: ExistingTransactionCandidate[] = [
    // 9 December projected installments (Vencimento 16/12/2026, Compra em 10/2026)
    makeExisting('ex-dec-1', { date: '2026-10-07', due_date: '2026-12-16', description: 'App *Lelabrandao - Parcela 6/6', amount: 50.4 }),
    makeExisting('ex-dec-2', { date: '2026-10-16', due_date: '2026-12-16', description: 'Barbearia - Parcela 2/6', amount: 333.35 }),
    makeExisting('ex-dec-3', { date: '2026-10-07', due_date: '2026-12-16', description: 'Barbearia - Parcela 3/5', amount: 340.0 }),
    makeExisting('ex-dec-4', { date: '2026-10-07', due_date: '2026-12-16', description: 'Conexesfestivalperic - Parcela 9/10', amount: 49.42 }),
    makeExisting('ex-dec-5', { date: '2026-10-07', due_date: '2026-12-16', description: 'Mercadolivre*Mercadol - Parcela 7/8', amount: 49.44 }),
    makeExisting('ex-dec-6', { date: '2026-10-07', due_date: '2026-12-16', description: 'Mp *Kriandocomka - Parcela 4/4', amount: 300.0 }),
    makeExisting('ex-dec-7', { date: '2026-10-07', due_date: '2026-12-16', description: 'Shein *Shein.Com - Parcela 4/5', amount: 63.46 }),
    makeExisting('ex-dec-8', { date: '2026-10-07', due_date: '2026-12-16', description: 'Shein *Shein.Com - Parcela 5/6', amount: 35.01 }),
    makeExisting('ex-dec-9', { date: '2026-10-16', due_date: '2026-12-16', description: 'iFood - Parcela 2/3', amount: 28.34 }),

    // 11 future projected installments (Jan-Apr 2027, Vencimento dia 16)
    makeExisting('ex-jan-1', { date: '2026-10-07', due_date: '2027-01-16', description: 'Conexesfestivalperic - Parcela 10/10', amount: 49.42 }),
    makeExisting('ex-jan-2', { date: '2026-10-07', due_date: '2027-01-16', description: 'Mercadolivre*Mercadol - Parcela 8/8', amount: 49.44 }),
    makeExisting('ex-jan-3', { date: '2026-10-16', due_date: '2027-01-16', description: 'Barbearia - Parcela 3/6', amount: 333.35 }),
    makeExisting('ex-jan-4', { date: '2026-10-07', due_date: '2027-01-16', description: 'Shein *Shein.Com - Parcela 6/6', amount: 35.01 }),
    makeExisting('ex-jan-5', { date: '2026-10-07', due_date: '2027-01-16', description: 'Shein *Shein.Com - Parcela 5/5', amount: 63.46 }),
    makeExisting('ex-jan-6', { date: '2026-10-07', due_date: '2027-01-16', description: 'Barbearia - Parcela 4/5', amount: 340.0 }),
    makeExisting('ex-jan-7', { date: '2026-10-16', due_date: '2027-01-16', description: 'iFood - Parcela 3/3', amount: 28.34 }),
    makeExisting('ex-feb-1', { date: '2026-10-16', due_date: '2027-02-16', description: 'Barbearia - Parcela 4/6', amount: 333.35 }),
    makeExisting('ex-feb-2', { date: '2026-10-07', due_date: '2027-02-16', description: 'Barbearia - Parcela 5/5', amount: 340.0 }),
    makeExisting('ex-mar-1', { date: '2026-10-16', due_date: '2027-03-16', description: 'Barbearia - Parcela 5/6', amount: 333.35 }),
    makeExisting('ex-apr-1', { date: '2026-10-16', due_date: '2027-04-16', description: 'Barbearia - Parcela 6/6', amount: 333.35 }),
  ];

  const decCsvRows: IncomingTransactionRow[] = [
    makeIncoming(0, { date: '2026-11-07', description: 'Conexesfestivalperic - Parcela 9/10', amount: 49.42, due_date: '2026-12-14' }),
    makeIncoming(1, { date: '2026-11-07', description: 'App *Lelabrandao - Parcela 6/6', amount: 50.4, due_date: '2026-12-14' }),
    makeIncoming(2, { date: '2026-11-07', description: 'Mp *Kriandocomka - Parcela 4/4', amount: 300.0, due_date: '2026-12-14' }),
    makeIncoming(3, { date: '2026-11-07', description: 'Mercadolivre*Mercadol - Parcela 7/8', amount: 49.44, due_date: '2026-12-14' }),
    makeIncoming(4, { date: '2026-11-07', description: 'Barbearia - Parcela 2/6', amount: 333.33, due_date: '2026-12-14' }),
    makeIncoming(5, { date: '2026-11-07', description: 'Shein *Shein.Com - Parcela 5/6', amount: 35.01, due_date: '2026-12-14' }),
    makeIncoming(6, { date: '2026-11-07', description: 'Shein *Shein.Com - Parcela 4/5', amount: 63.46, due_date: '2026-12-14' }),
    makeIncoming(7, { date: '2026-11-07', description: 'Barbearia - Parcela 3/5', amount: 340.0, due_date: '2026-12-14' }),
    makeIncoming(8, { date: '2026-11-07', description: 'iFood - Parcela 2/3', amount: 28.34, due_date: '2026-12-14' }),
    makeIncoming(9, { date: '2026-11-10', description: 'iFood - NuPay', amount: 48.73, due_date: '2026-12-14' }),
    makeIncoming(10, { date: '2026-11-11', description: 'Google Google*One 01m', amount: 23.99, due_date: '2026-12-14' }),
    makeIncoming(11, { date: '2026-11-16', description: 'Barbearia - Parcela 1/5', amount: 330.0, due_date: '2026-12-14' }),
    makeIncoming(12, { date: '2026-12-05', description: 'iFood - NuPay', amount: 28.99, due_date: '2026-12-14' }),
    makeIncoming(13, { date: '2026-11-07', description: 'Conexesfestivalperic - Parcela 10/10', amount: 49.42, due_date: '2027-01-14' }),
    makeIncoming(14, { date: '2026-11-07', description: 'Mercadolivre*Mercadol - Parcela 8/8', amount: 49.44, due_date: '2027-01-14' }),
    makeIncoming(15, { date: '2026-11-07', description: 'Barbearia - Parcela 3/6', amount: 333.33, due_date: '2027-01-14' }),
    makeIncoming(16, { date: '2026-11-07', description: 'Shein *Shein.Com - Parcela 6/6', amount: 35.01, due_date: '2027-01-14' }),
    makeIncoming(17, { date: '2026-11-07', description: 'Shein *Shein.Com - Parcela 5/5', amount: 63.46, due_date: '2027-01-14' }),
    makeIncoming(18, { date: '2026-11-07', description: 'Barbearia - Parcela 4/5', amount: 340.0, due_date: '2027-01-14' }),
    makeIncoming(19, { date: '2026-11-07', description: 'iFood - Parcela 3/3', amount: 28.34, due_date: '2027-01-14' }),
    makeIncoming(20, { date: '2026-11-16', description: 'Barbearia - Parcela 2/5', amount: 330.0, due_date: '2027-01-14' }),
    makeIncoming(21, { date: '2026-11-07', description: 'Barbearia - Parcela 4/6', amount: 333.33, due_date: '2027-02-14' }),
    makeIncoming(22, { date: '2026-11-07', description: 'Barbearia - Parcela 5/5', amount: 340.0, due_date: '2027-02-14' }),
    makeIncoming(23, { date: '2026-11-16', description: 'Barbearia - Parcela 3/5', amount: 330.0, due_date: '2027-02-14' }),
    makeIncoming(24, { date: '2026-11-07', description: 'Barbearia - Parcela 5/6', amount: 333.33, due_date: '2027-03-14' }),
    makeIncoming(25, { date: '2026-11-16', description: 'Barbearia - Parcela 4/5', amount: 330.0, due_date: '2027-03-14' }),
    makeIncoming(26, { date: '2026-11-07', description: 'Barbearia - Parcela 6/6', amount: 333.33, due_date: '2027-04-14' }),
    makeIncoming(27, { date: '2026-11-16', description: 'Barbearia - Parcela 5/5', amount: 330.0, due_date: '2027-04-14' }),
  ];

  it('unifies all 9 Dec + 11 future projected installments and inserts only the 8 genuinely new rows', () => {
    const plan = buildReconciliationPlan(decCsvRows, existingFromNovImport);

    assert.equal(plan.toUpdate.length, 20);
    assert.equal(plan.toInsert.length, 8);
    assert.equal(plan.ignoredIndices.length, 0);

    // Check Barbearia 2/6 specifically (date, due_date, AND R$ 0.02 rounding updated)
    const barbearia2of6 = plan.toUpdate.find((u) => u.existingId === 'ex-dec-2');
    assert.ok(barbearia2of6);
    assert.equal(barbearia2of6.updateData.date, '2026-11-07');
    assert.equal(barbearia2of6.updateData.due_date, '2026-12-14');
    assert.equal(barbearia2of6.updateData.amount, 333.33);
    assert.equal(barbearia2of6.updateData.occurrence_index, 1);

    // Verify all 8 inserted rows are the exact new December items + new Barbearia 330.00 series
    const insertedIndices = plan.toInsert.map((r) => r.originalIndex).sort((a, b) => a - b);
    assert.deepEqual(insertedIndices, [9, 10, 11, 12, 20, 23, 25, 27]);
  });

  it('ignores all 28 rows when the exact same December CSV is imported a second time', () => {
    const existingAfterDecImport: ExistingTransactionCandidate[] = decCsvRows.map((r, idx) =>
      makeExisting(`after-${idx}`, {
        date: r.date,
        due_date: r.due_date,
        description: r.description,
        amount: r.amount,
      })
    );

    const plan = buildReconciliationPlan(decCsvRows, existingAfterDecImport);
    assert.equal(plan.toInsert.length, 0);
    assert.equal(plan.toUpdate.length, 0);
    assert.equal(plan.ignoredIndices.length, 28);
  });
});

describe('buildReconciliationPlan - edge cases', () => {
  it('reconciles non-installment transactions when due_date shifts within the same billing cycle', () => {
    const existing = [
      makeExisting('ex-1', {
        date: '2026-11-10',
        due_date: '2026-12-16',
        description: 'iFood - NuPay',
        amount: 48.73,
      }),
    ];
    const incoming = [
      makeIncoming(0, {
        date: '2026-11-10',
        due_date: '2026-12-14',
        description: 'iFood - NuPay',
        amount: 48.73,
      }),
    ];

    const plan = buildReconciliationPlan(incoming, existing);
    assert.equal(plan.toUpdate.length, 1);
    assert.equal(plan.toUpdate[0].matchReason, 'same_billing_cycle');
    assert.equal(plan.toUpdate[0].updateData.due_date, '2026-12-14');
    assert.equal(plan.toInsert.length, 0);
  });

  it('preserves legitimate multiple identical transactions on the same day with incremental occurrence_index', () => {
    const existing = [
      makeExisting('ex-uber-1', {
        date: '2026-12-01',
        due_date: '2026-12-16',
        description: 'Uber *Trip',
        amount: 25.0,
        occurrence_index: 1,
      }),
    ];
    const incoming = [
      makeIncoming(0, { date: '2026-12-01', due_date: '2026-12-14', description: 'Uber *Trip', amount: 25.0 }),
      makeIncoming(1, { date: '2026-12-01', due_date: '2026-12-14', description: 'Uber *Trip', amount: 25.0 }),
    ];

    const plan = buildReconciliationPlan(incoming, existing);
    assert.equal(plan.toUpdate.length, 1);
    assert.equal(plan.toUpdate[0].updateData.occurrence_index, 1);
    assert.equal(plan.toInsert.length, 1);
    assert.equal(plan.toInsert[0].occurrence_index, 2);
  });

  it('does NOT merge two distinct purchases at the same store with the same installment X/Y but different amounts', () => {
    const existing = [
      makeExisting('ex-barbearia-340', {
        date: '2026-10-07',
        due_date: '2026-12-16',
        description: 'Barbearia - Parcela 3/5',
        amount: 340.0,
      }),
    ];
    const incoming = [
      makeIncoming(0, {
        date: '2026-11-16',
        due_date: '2026-12-14',
        description: 'Barbearia - Parcela 3/5',
        amount: 330.0,
      }),
    ];

    const plan = buildReconciliationPlan(incoming, existing);
    assert.equal(plan.toUpdate.length, 0);
    assert.equal(plan.toInsert.length, 1);
  });

  it('does NOT merge installments across different credit cards', () => {
    const existing = [
      makeExisting('ex-card-a', {
        credit_card_id: CARD_NUBANK_LAUREN,
        date: '2026-10-07',
        due_date: '2026-12-16',
        description: 'Barbearia - Parcela 3/5',
        amount: 340.0,
      }),
    ];
    const incoming = [
      makeIncoming(0, {
        credit_card_id: CARD_OTHER,
        date: '2026-11-07',
        due_date: '2026-12-14',
        description: 'Barbearia - Parcela 3/5',
        amount: 340.0,
      }),
    ];

    const plan = buildReconciliationPlan(incoming, existing);
    assert.equal(plan.toUpdate.length, 0);
    assert.equal(plan.toInsert.length, 1);
  });

  it('unifies manually created app installments "(2/6)" with imported Nubank "- Parcela 2/6"', () => {
    const existing = [
      makeExisting('ex-manual', {
        date: '2026-10-16',
        due_date: '2026-12-14',
        description: 'Barbearia (2/6)',
        amount: 333.33,
        is_paid: true,
        category_id: 'cat-manual',
        payer_id: null,
      }),
    ];
    const incoming = [
      makeIncoming(0, {
        date: '2026-11-07',
        due_date: '2026-12-14',
        description: 'Barbearia - Parcela 2/6',
        amount: 333.33,
        is_paid: false,
        category_id: 'cat-csv',
        payer_id: 'payer-karina',
      }),
    ];

    const plan = buildReconciliationPlan(incoming, existing);
    assert.equal(plan.toUpdate.length, 1);
    assert.equal(plan.toUpdate[0].existingId, 'ex-manual');
    // Preserves already-paid status and existing category, fills missing payer
    assert.equal(plan.toUpdate[0].updateData.is_paid, true);
    assert.equal(plan.toUpdate[0].updateData.category_id, 'cat-manual');
    assert.equal(plan.toUpdate[0].updateData.payer_id, 'payer-karina');
  });
});

describe('buildReconciliationPlan - Amazon Lauren CSV scenario', () => {
  const CARD_AMAZON_LAUREN = 'card-amazon-lauren';

  const amazonCsvRows: IncomingTransactionRow[] = [
    makeIncoming(0, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-01-09', description: 'AMAZON MARKETPLACE (11/12)', amount: 31.38, due_date: '2026-12-15' }),
    makeIncoming(1, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-03-02', description: 'AMAZONMKTPLC*KCTRANCOL (09/12)', amount: 24.86, due_date: '2026-12-15' }),
    makeIncoming(2, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-03-15', description: 'AMAZON BR (09/10)', amount: 20.87, due_date: '2026-12-15' }),
    makeIncoming(3, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (05/12)', amount: 25.25, due_date: '2026-12-15' }),
    makeIncoming(4, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-17', description: 'AMAZON MARKETPLACE (05/09)', amount: 20.09, due_date: '2026-12-15' }),
    makeIncoming(5, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-18', description: 'AMAZON BR (05/06)', amount: 20.42, due_date: '2026-12-15' }),
    makeIncoming(6, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-09-06', description: 'AMAZONMKTPLC*Amazon BR (03/04)', amount: 47.45, due_date: '2026-12-15' }),
    makeIncoming(7, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-11-25', description: 'AMAZONMKTPLC*Amazon BR (01/04)', amount: 40.43, due_date: '2026-12-15' }),
    makeIncoming(8, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-01-09', description: 'AMAZON MARKETPLACE (12/12)', amount: 31.38, due_date: '2027-01-15' }),
    makeIncoming(9, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-03-02', description: 'AMAZONMKTPLC*KCTRANCOL (10/12)', amount: 24.86, due_date: '2027-01-15' }),
    makeIncoming(10, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-03-15', description: 'AMAZON BR (10/10)', amount: 20.87, due_date: '2027-01-15' }),
    makeIncoming(11, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (06/12)', amount: 25.25, due_date: '2027-01-15' }),
    makeIncoming(12, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-17', description: 'AMAZON MARKETPLACE (06/09)', amount: 20.09, due_date: '2027-01-15' }),
    makeIncoming(13, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-18', description: 'AMAZON BR (06/06)', amount: 20.42, due_date: '2027-01-15' }),
    makeIncoming(14, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-09-06', description: 'AMAZONMKTPLC*Amazon BR (04/04)', amount: 47.45, due_date: '2027-01-15' }),
    makeIncoming(15, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-11-25', description: 'AMAZONMKTPLC*Amazon BR (02/04)', amount: 40.43, due_date: '2027-01-15' }),
    makeIncoming(16, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-03-02', description: 'AMAZONMKTPLC*KCTRANCOL (11/12)', amount: 24.86, due_date: '2027-02-15' }),
    makeIncoming(17, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (07/12)', amount: 25.25, due_date: '2027-02-15' }),
    makeIncoming(18, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-17', description: 'AMAZON MARKETPLACE (07/09)', amount: 20.09, due_date: '2027-02-15' }),
    makeIncoming(19, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-11-25', description: 'AMAZONMKTPLC*Amazon BR (03/04)', amount: 40.43, due_date: '2027-02-15' }),
    makeIncoming(20, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-03-02', description: 'AMAZONMKTPLC*KCTRANCOL (12/12)', amount: 24.86, due_date: '2027-03-15' }),
    makeIncoming(21, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (08/12)', amount: 25.25, due_date: '2027-03-15' }),
    makeIncoming(22, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-17', description: 'AMAZON MARKETPLACE (08/09)', amount: 20.09, due_date: '2027-03-15' }),
    makeIncoming(23, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-11-25', description: 'AMAZONMKTPLC*Amazon BR (04/04)', amount: 40.43, due_date: '2027-03-15' }),
    makeIncoming(24, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (09/12)', amount: 25.25, due_date: '2027-04-15' }),
    makeIncoming(25, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-17', description: 'AMAZON MARKETPLACE (09/09)', amount: 20.09, due_date: '2027-04-15' }),
    makeIncoming(26, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (10/12)', amount: 25.25, due_date: '2027-05-15' }),
    makeIncoming(27, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (11/12)', amount: 25.25, due_date: '2027-06-15' }),
    makeIncoming(28, { credit_card_id: CARD_AMAZON_LAUREN, date: '2026-07-03', description: 'AMAZON BR (12/12)', amount: 25.25, due_date: '2027-07-15' }),
  ];

  it('inserts all 29 rows cleanly on first import without false merges', () => {
    const plan = buildReconciliationPlan(amazonCsvRows, []);
    assert.equal(plan.toInsert.length, 29);
    assert.equal(plan.toUpdate.length, 0);
    assert.equal(plan.ignoredIndices.length, 0);
  });

  it('ignores all 29 rows when re-imported a second time', () => {
    const existing: ExistingTransactionCandidate[] = amazonCsvRows.map((r, idx) =>
      makeExisting(`amz-${idx}`, {
        credit_card_id: CARD_AMAZON_LAUREN,
        date: r.date,
        due_date: r.due_date,
        description: r.description,
        amount: r.amount,
      })
    );

    const plan = buildReconciliationPlan(amazonCsvRows, existing);
    assert.equal(plan.toInsert.length, 0);
    assert.equal(plan.toUpdate.length, 0);
    assert.equal(plan.ignoredIndices.length, 29);
  });

  it('unifies prior projected installments even if due_date was shifted or formatted as "- Parcela X/Y"', () => {
    const priorProjected: ExistingTransactionCandidate[] = [
      makeExisting('amz-proj-1', {
        credit_card_id: CARD_AMAZON_LAUREN,
        date: '2026-11-15',
        due_date: '2026-12-17',
        description: 'AMAZON MARKETPLACE - Parcela 11/12',
        amount: 31.38,
      }),
      makeExisting('amz-proj-2', {
        credit_card_id: CARD_AMAZON_LAUREN,
        date: '2026-11-15',
        due_date: '2027-01-18',
        description: 'AMAZON BR (6/12)',
        amount: 25.25,
      }),
    ];

    const plan = buildReconciliationPlan(amazonCsvRows, priorProjected);
    assert.equal(plan.toUpdate.length, 2);
    assert.equal(plan.toInsert.length, 27);
  });
});

describe('findDuplicateTransactionGroups', () => {
  it('flags projected vs closed-invoice duplicates while preserving legitimate same-day purchases', () => {
    const records: DuplicateScanRecord[] = [
      {
        id: 'dup-old',
        workspace_id: WORKSPACE_ID,
        credit_card_id: CARD_NUBANK_LAUREN,
        date: '2026-10-16',
        due_date: '2026-12-16',
        description: 'Barbearia - Parcela 2/6',
        amount: 333.35,
        type: 'expense',
        is_paid: false,
      },
      {
        id: 'dup-new',
        workspace_id: WORKSPACE_ID,
        credit_card_id: CARD_NUBANK_LAUREN,
        date: '2026-11-07',
        due_date: '2026-12-14',
        description: 'Barbearia - Parcela 2/6',
        amount: 333.33,
        type: 'expense',
        is_paid: false,
      },
      // Two legitimate identical Uber rides on the exact same date & due_date
      {
        id: 'uber-1',
        workspace_id: WORKSPACE_ID,
        credit_card_id: CARD_NUBANK_LAUREN,
        date: '2026-12-01',
        due_date: '2026-12-14',
        description: 'Uber *Trip',
        amount: 25.0,
        type: 'expense',
        is_paid: false,
      },
      {
        id: 'uber-2',
        workspace_id: WORKSPACE_ID,
        credit_card_id: CARD_NUBANK_LAUREN,
        date: '2026-12-01',
        due_date: '2026-12-14',
        description: 'Uber *Trip',
        amount: 25.0,
        type: 'expense',
        is_paid: false,
      },
    ];

    const groups = findDuplicateTransactionGroups(records);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].keep.id, 'dup-new');
    assert.deepEqual(groups[0].duplicates.map((d) => d.id), ['dup-old']);
  });
});
