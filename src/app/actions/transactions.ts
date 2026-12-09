'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'

import { addMonths } from 'date-fns'
import {
  buildReconciliationPlan,
  computeCandidateDateWindow,
  findDuplicateTransactionGroups,
  type DuplicateGroup,
  type DuplicateScanRecord,
  type ExistingTransactionCandidate,
  type IncomingTransactionRow,
} from '@/lib/transaction-dedup'

export async function createTransaction(formData: FormData) {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Não autenticado' }

  const workspace_id = formData.get('workspace_id') as string
  const type = formData.get('type') as 'income' | 'expense'
  const totalAmount = parseFloat(formData.get('amount') as string)
  const purchaseDateStr = formData.get('date') as string
  const baseDescription = formData.get('description') as string
  const category_id = formData.get('category_id') as string | null
  const payer_id = formData.get('payer_id') as string | null
  const credit_card_id = formData.get('credit_card_id') as string | null
  const installments = parseInt(formData.get('installments') as string, 10) || 1
  const is_paid = formData.get('is_paid') === 'true' || formData.get('is_paid') === 'on'
  const manualDueDate = formData.get('due_date') as string | null

  // Fetch credit card if any
  let card = null;
  if (credit_card_id && credit_card_id !== 'none') {
    const { data: cardData } = await supabase.from('credit_cards').select('*').eq('id', credit_card_id).single()
    card = cardData
  }

  const purchaseDate = new Date(purchaseDateStr + 'T12:00:00Z') // prevent timezone shift
  const amountPerInstallment = parseFloat((totalAmount / installments).toFixed(2))

  const transactionsToInsert = []

  for (let i = 1; i <= installments; i++) {
    const isLast = i === installments
    // Fix rounding errors on last installment
    const currentAmount = isLast ? totalAmount - (amountPerInstallment * (installments - 1)) : amountPerInstallment
    const description = installments > 1 ? `${baseDescription} (${i}/${installments})` : baseDescription

    let dueDate = new Date(purchaseDateStr + 'T12:00:00Z')

    if (manualDueDate) {
      dueDate = new Date(manualDueDate + 'T12:00:00Z')
      dueDate = addMonths(dueDate, i - 1)
    } else if (card) {
      let monthOffset = 0
      const pDay = purchaseDate.getUTCDate()
      if (pDay > card.closing_day) {
        monthOffset += 1
      }
      if (card.due_day < card.closing_day) {
        monthOffset += 1
      }
      
      // Add standard month offset + installment offset
      dueDate = new Date(Date.UTC(purchaseDate.getUTCFullYear(), purchaseDate.getUTCMonth() + monthOffset + (i - 1), card.due_day))
    } else {
      // Cash/debit transaction
      dueDate = addMonths(dueDate, i - 1)
    }

    transactionsToInsert.push({
      workspace_id,
      created_by: user.id,
      type,
      amount: currentAmount,
      date: purchaseDateStr,
      due_date: dueDate.toISOString().split('T')[0],
      description,
      category_id,
      payer_id: payer_id && payer_id !== 'none' ? payer_id : null,
      credit_card_id: card ? card.id : null,
      installments: 1, // Store as 1 since it's already divided, but we keep original metadata if needed? Wait, schema has 'installments', we can keep original or 1. Let's store original.
      is_paid,
    })
  }

  const { error } = await supabase.from('transactions').insert(transactionsToInsert)

  if (error) return { error: error.message }

  revalidatePath('/', 'layout')
  return { success: true }
}

export async function deleteTransaction(id: string, deleteAll: boolean = false) {
  const supabase = await createClient()

  if (deleteAll) {
    const { data: tx, error: fetchError } = await supabase
      .from('transactions')
      .select('created_at, created_by')
      .eq('id', id)
      .single()

    if (fetchError || !tx) return { error: fetchError?.message || 'Transaction not found' }

    const { error } = await supabase
      .from('transactions')
      .delete()
      .eq('created_at', tx.created_at)
      .eq('created_by', tx.created_by)

    if (error) return { error: error.message }
  } else {
    const { error } = await supabase
      .from('transactions')
      .delete()
      .eq('id', id)

    if (error) return { error: error.message }
  }

  revalidatePath('/transactions')
  return { success: true }
}

export async function toggleTransactionPaid(id: string, is_paid: boolean) {
  const supabase = await createClient()

  const { error } = await supabase
    .from('transactions')
    .update({ is_paid })
    .eq('id', id)

  if (error) return { error: error.message }

  revalidatePath('/', 'layout')
  return { success: true }
}

export async function updateTransaction(id: string, formData: FormData) {
  const supabase = await createClient()
  
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Não autenticado' }

  const workspace_id = formData.get('workspace_id') as string
  const type = formData.get('type') as 'income' | 'expense'
  const amount = parseFloat(formData.get('amount') as string)
  const date = formData.get('date') as string
  const description = formData.get('description') as string
  const category_id = formData.get('category_id') as string | null
  const payer_id = formData.get('payer_id') as string | null
  const credit_card_id = formData.get('credit_card_id') as string | null
  const installments = parseInt(formData.get('installments') as string, 10) || 1
  const is_paid = formData.get('is_paid') === 'true' || formData.get('is_paid') === 'on'
  const due_date = formData.get('due_date') as string | null

  const data = {
    workspace_id,
    type,
    amount,
    date,
    due_date: due_date ? due_date : date,
    description,
    category_id,
    payer_id: payer_id && payer_id !== 'none' ? payer_id : null,
    credit_card_id: credit_card_id && credit_card_id !== 'none' ? credit_card_id : null,
    installments,
    is_paid,
  }

  const { error } = await supabase
    .from('transactions')
    .update(data)
    .eq('id', id)
    .eq('created_by', user.id)

  if (error) return { error: error.message }
  
  revalidatePath('/', 'layout')
  return { success: true }
}

export interface TransactionSplitInput {
  payer_name: string;
  amount: number;
  is_paid?: boolean;
}

export async function importTransactions(payload: {
  workspace_id: string;
  credit_card_id?: string | null;
  transactions: {
    date: string;
    due_date?: string;
    description: string;
    amount: number;
    type: 'income' | 'expense';
    category_name?: string;
    payer_name?: string;
    card_name?: string;
    is_paid?: boolean;
    splits?: TransactionSplitInput[];
  }[];
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Não autenticado' };

  const { workspace_id, credit_card_id, transactions } = payload;
  
  if (!transactions || transactions.length === 0) return { error: 'Nenhuma transação para importar' };

  // 1. Process categories
  const uniqueCategoryNames = Array.from(new Set(
    transactions.map(t => t.category_name?.trim()).filter(Boolean)
  )) as string[];

  const categoryMap: Record<string, string> = {};

  if (uniqueCategoryNames.length > 0) {
    const { data: existingCategories } = await supabase
      .from('categories')
      .select('id, name')
      .eq('workspace_id', workspace_id);

    const existingNames = new Set((existingCategories || []).map(c => c.name.toLowerCase()));
    const missingNames = uniqueCategoryNames.filter(name => !existingNames.has(name.toLowerCase()));

    if (missingNames.length > 0) {
      const newCategories = missingNames.map(name => ({
        workspace_id,
        name,
        color: '#808080' // default color
      }));

      const { data: insertedCategories, error: insertCatError } = await supabase
        .from('categories')
        .insert(newCategories)
        .select('id, name');

      if (insertCatError) {
        return { error: 'Erro ao criar categorias automáticas: ' + insertCatError.message };
      }
      
      const allCats = [...(existingCategories || []), ...(insertedCategories || [])];
      allCats.forEach(c => {
        categoryMap[c.name.toLowerCase()] = c.id;
      });
    } else {
      (existingCategories || []).forEach(c => {
        categoryMap[c.name.toLowerCase()] = c.id;
      });
    }
  }

  // 2. Process payers (from both direct payer_name and splits)
  const allPayerNames: string[] = [];
  transactions.forEach(t => {
    if (t.payer_name?.trim()) allPayerNames.push(t.payer_name.trim());
    if (t.splits && t.splits.length > 0) {
      t.splits.forEach(s => {
        if (s.payer_name?.trim()) allPayerNames.push(s.payer_name.trim());
      });
    }
  });
  const uniquePayerNames = Array.from(new Set(allPayerNames));

  const payerMap: Record<string, string> = {};

  if (uniquePayerNames.length > 0) {
    const { data: existingPayers } = await supabase
      .from('payers')
      .select('id, name')
      .eq('workspace_id', workspace_id);

    const existingPayerNames = new Set((existingPayers || []).map(p => p.name.toLowerCase()));
    const missingPayers = uniquePayerNames.filter(name => !existingPayerNames.has(name.toLowerCase()));

    if (missingPayers.length > 0) {
      const newPayers = missingPayers.map(name => ({
        workspace_id,
        name
      }));

      const { data: insertedPayers, error: insertPayerError } = await supabase
        .from('payers')
        .insert(newPayers)
        .select('id, name');

      if (insertPayerError) {
        return { error: 'Erro ao criar pagadores automáticos: ' + insertPayerError.message };
      }

      const allPayers = [...(existingPayers || []), ...(insertedPayers || [])];
      allPayers.forEach(p => {
        payerMap[p.name.toLowerCase()] = p.id;
      });
    } else {
      (existingPayers || []).forEach(p => {
        payerMap[p.name.toLowerCase()] = p.id;
      });
    }
  }

  // 3. Process credit cards
  const uniqueCardNames = Array.from(new Set(
    transactions.map(t => t.card_name?.trim()).filter(Boolean)
  )) as string[];

  const cardMap: Record<string, string> = {};

  if (uniqueCardNames.length > 0) {
    const { data: existingCards } = await supabase
      .from('credit_cards')
      .select('id, name')
      .eq('workspace_id', workspace_id);

    const existingCardNames = new Set((existingCards || []).map(c => c.name.toLowerCase()));
    const missingCards = uniqueCardNames.filter(name => !existingCardNames.has(name.toLowerCase()));

    if (missingCards.length > 0) {
      const newCards = missingCards.map(name => ({
        workspace_id,
        owner_id: user.id,
        name,
        total_limit: 5000,
        closing_day: 1,
        due_day: 10,
        color: '#6366f1'
      }));

      const { data: insertedCards, error: insertCardError } = await supabase
        .from('credit_cards')
        .insert(newCards)
        .select('id, name');

      if (insertCardError) {
        return { error: 'Erro ao criar cartões automáticos: ' + insertCardError.message };
      }

      const allCards = [...(existingCards || []), ...(insertedCards || [])];
      allCards.forEach(c => {
        cardMap[c.name.toLowerCase()] = c.id;
      });
    } else {
      (existingCards || []).forEach(c => {
        cardMap[c.name.toLowerCase()] = c.id;
      });
    }
  }

  // Format incoming transactions and reconcile against existing entries in the same billing cycles
  // to avoid duplicates when projected installments or weekend-shifted due dates differ from closed invoices
  const incomingRows: IncomingTransactionRow[] = transactions.map((t, idx) => {
    let category_id = null;
    if (t.category_name) {
      category_id = categoryMap[t.category_name.trim().toLowerCase()] || null;
    }

    let payer_id = null;
    if (t.payer_name) {
      payer_id = payerMap[t.payer_name.trim().toLowerCase()] || null;
    }

    let tx_card_id = credit_card_id && credit_card_id !== 'none' ? credit_card_id : null;
    if (t.card_name) {
      const matched = cardMap[t.card_name.trim().toLowerCase()];
      if (matched) {
        tx_card_id = matched;
      }
    }

    const dueDate = t.due_date || t.date;

    return {
      originalIndex: idx,
      workspace_id,
      created_by: user.id,
      type: t.type,
      amount: Number(t.amount.toFixed(2)),
      date: t.date,
      due_date: dueDate,
      description: t.description.trim(),
      category_id,
      payer_id,
      credit_card_id: tx_card_id,
      installments: 1,
      is_paid: t.is_paid !== undefined ? t.is_paid : true,
    };
  });

  // Fetch existing candidate transactions within the padded billing date window
  const dateWindow = computeCandidateDateWindow(incomingRows.map(r => r.due_date));
  const existingCandidates: ExistingTransactionCandidate[] = [];

  if (dateWindow) {
    const pageSize = 1000;
    let offset = 0;

    while (true) {
      const { data: page, error: fetchError } = await supabase
        .from('transactions')
        .select('id, workspace_id, credit_card_id, due_date, date, description, amount, type, category_id, payer_id, is_paid, occurrence_index')
        .eq('workspace_id', workspace_id)
        .or(
          `and(due_date.gte.${dateWindow.start},due_date.lte.${dateWindow.end}),and(due_date.is.null,date.gte.${dateWindow.start},date.lte.${dateWindow.end})`
        )
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);

      if (fetchError) {
        console.error('Erro ao buscar transações existentes para conciliação:', fetchError);
        return { error: 'Erro ao verificar duplicatas existentes: ' + fetchError.message };
      }

      if (!page || page.length === 0) break;
      existingCandidates.push(...(page as ExistingTransactionCandidate[]));
      if (page.length < pageSize) break;
      offset += pageSize;
    }
  }

  const plan = buildReconciliationPlan(incomingRows, existingCandidates);

  // Reconcile/update previously projected or weekend-shifted entries in-place
  let updatedCount = 0;
  const updatedIdByOriginalIndex = new Map<number, string>();

  const UPDATE_BATCH_SIZE = 10;
  for (let i = 0; i < plan.toUpdate.length; i += UPDATE_BATCH_SIZE) {
    const batch = plan.toUpdate.slice(i, i + UPDATE_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(item =>
        supabase
          .from('transactions')
          .update(item.updateData)
          .eq('id', item.existingId)
          .eq('workspace_id', workspace_id)
          .select('id')
          .single()
      )
    );

    for (let j = 0; j < results.length; j++) {
      const res = results[j];
      if (res.error) {
        console.error('Erro ao conciliar transação existente:', res.error);
        return { error: 'Erro ao unificar lançamentos existentes: ' + res.error.message };
      }
      updatedCount += 1;
      updatedIdByOriginalIndex.set(batch[j].originalIndex, batch[j].existingId);
    }
  }

  // Insert brand-new transactions (keeping DB unique constraint as final concurrency guard)
  let insertedTxs: Array<{
    id: string;
    workspace_id: string;
    credit_card_id: string | null;
    due_date: string | null;
    date: string;
    description: string;
    amount: number | string;
    occurrence_index: number;
  }> = [];

  if (plan.toInsert.length > 0) {
    const dbInsertPayload = plan.toInsert.map(item => ({
      workspace_id: item.workspace_id,
      created_by: item.created_by,
      type: item.type,
      amount: item.amount,
      date: item.date,
      due_date: item.due_date,
      description: item.description,
      category_id: item.category_id,
      payer_id: item.payer_id,
      credit_card_id: item.credit_card_id,
      installments: item.installments,
      is_paid: item.is_paid,
      occurrence_index: item.occurrence_index,
    }));

    const { data, error } = await supabase
      .from('transactions')
      .upsert(dbInsertPayload, {
        onConflict: 'workspace_id, credit_card_id, due_date, date, description, amount, occurrence_index',
        ignoreDuplicates: true
      })
      .select('id, workspace_id, credit_card_id, due_date, date, description, amount, occurrence_index');

    if (error) {
      console.error('Erro ao importar despesas/transações:', error);
      return { error: error.message };
    }

    insertedTxs = data || [];
  }

  const insertedCount = insertedTxs.length;
  const ignoredCount = Math.max(0, incomingRows.length - insertedCount - updatedCount);

  // If there are splits, insert them into transaction_splits for newly inserted transactions
  // and for reconciled transactions that do not yet have splits
  const splitsToInsert: Array<{
    transaction_id: string;
    payer_id: string;
    amount: number;
    is_paid: boolean;
  }> = [];

  if (insertedTxs.length > 0) {
    plan.toInsert.forEach(itemToInsert => {
      const t = transactions[itemToInsert.originalIndex];
      if (!t?.splits || t.splits.length === 0) return;

      const matchedInserted = insertedTxs.find(it =>
        it.workspace_id === itemToInsert.workspace_id &&
        (it.credit_card_id ?? null) === (itemToInsert.credit_card_id ?? null) &&
        (it.due_date ?? null) === (itemToInsert.due_date ?? null) &&
        it.date === itemToInsert.date &&
        it.description === itemToInsert.description &&
        Math.abs(Number(it.amount) - Number(itemToInsert.amount)) < 0.005 &&
        it.occurrence_index === itemToInsert.occurrence_index
      );

      if (matchedInserted?.id) {
        t.splits.forEach(s => {
          const pId = payerMap[s.payer_name.trim().toLowerCase()];
          if (pId) {
            splitsToInsert.push({
              transaction_id: matchedInserted.id,
              payer_id: pId,
              amount: s.amount,
              is_paid: s.is_paid !== undefined ? s.is_paid : false,
            });
          }
        });
      }
    });
  }

  const updatedIdsWithIncomingSplits: Array<{ transactionId: string; splits: TransactionSplitInput[] }> = [];
  updatedIdByOriginalIndex.forEach((transactionId, originalIndex) => {
    const t = transactions[originalIndex];
    if (t?.splits && t.splits.length > 0) {
      updatedIdsWithIncomingSplits.push({ transactionId, splits: t.splits });
    }
  });

  if (updatedIdsWithIncomingSplits.length > 0) {
    const { data: existingSplits } = await supabase
      .from('transaction_splits')
      .select('transaction_id')
      .in('transaction_id', updatedIdsWithIncomingSplits.map(item => item.transactionId));

    const existingSplitTxIds = new Set((existingSplits || []).map(s => s.transaction_id));

    updatedIdsWithIncomingSplits.forEach(({ transactionId, splits }) => {
      if (existingSplitTxIds.has(transactionId)) return;
      splits.forEach(s => {
        const pId = payerMap[s.payer_name.trim().toLowerCase()];
        if (pId) {
          splitsToInsert.push({
            transaction_id: transactionId,
            payer_id: pId,
            amount: s.amount,
            is_paid: s.is_paid !== undefined ? s.is_paid : false,
          });
        }
      });
    });
  }

  if (splitsToInsert.length > 0) {
    const { error: splitError } = await supabase
      .from('transaction_splits')
      .insert(splitsToInsert);
    if (splitError) {
      console.warn('Erro ao inserir splits (verifique se a tabela transaction_splits foi criada):', splitError.message);
    }
  }

  revalidatePath('/', 'layout');
  return {
    success: true,
    count: insertedCount,
    updatedCount,
    total: incomingRows.length,
    ignoredCount
  };
}

export async function bulkDeleteTransactions(ids: string[]) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Não autenticado' };

  if (!ids || ids.length === 0) return { error: 'Nenhum ID fornecido' };

  const { error } = await supabase
    .from('transactions')
    .delete()
    .in('id', ids)
    .eq('created_by', user.id);

  if (error) return { error: error.message };

  revalidatePath('/', 'layout');
  return { success: true };
}

export async function bulkUpdateTransactions(ids: string[], data: {
  category_id?: string | null;
  credit_card_id?: string | null;
  workspace_id?: string;
  is_paid?: boolean;
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Não autenticado' };

  if (!ids || ids.length === 0) return { error: 'Nenhum ID fornecido' };
  
  // clean up data to only include defined values
  const payload: Record<string, unknown> = {};
  if (data.category_id !== undefined) payload.category_id = data.category_id;
  if (data.credit_card_id !== undefined) payload.credit_card_id = data.credit_card_id;
  if (data.workspace_id !== undefined) payload.workspace_id = data.workspace_id;
  if (data.is_paid !== undefined) payload.is_paid = data.is_paid;

  if (Object.keys(payload).length === 0) return { error: 'Nenhum dado para atualizar' };

  const { error } = await supabase
    .from('transactions')
    .update(payload)
    .in('id', ids)
    .eq('created_by', user.id);

  if (error) return { error: error.message };

  revalidatePath('/', 'layout');
  return { success: true };
}

export async function scanDuplicateTransactions(workspaceId: string): Promise<{
  error?: string;
  groups?: DuplicateGroup[];
  scannedCount?: number;
}> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Não autenticado' };
  if (!workspaceId) return { error: 'Workspace não informado' };

  const pageSize = 1000;
  let offset = 0;
  const allRows: Array<{
    id: string;
    workspace_id: string;
    credit_card_id: string | null;
    due_date: string | null;
    date: string;
    description: string;
    amount: number | string;
    type: 'income' | 'expense';
    is_paid: boolean | null;
    created_at: string | null;
    credit_cards: { name: string } | { name: string }[] | null;
    categories: { name: string } | { name: string }[] | null;
    payers: { name: string } | { name: string }[] | null;
  }> = [];

  while (true) {
    const { data: page, error } = await supabase
      .from('transactions')
      .select('id, workspace_id, credit_card_id, due_date, date, description, amount, type, is_paid, created_at, credit_cards(name), categories(name), payers(name)')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) return { error: error.message };
    if (!page || page.length === 0) break;

    allRows.push(...(page as typeof allRows));
    if (page.length < pageSize) break;
    offset += pageSize;
  }

  const splitTxIds = new Set<string>();
  const SPLIT_BATCH = 500;
  for (let i = 0; i < allRows.length; i += SPLIT_BATCH) {
    const batchIds = allRows.slice(i, i + SPLIT_BATCH).map(r => r.id);
    const { data: splitsData } = await supabase
      .from('transaction_splits')
      .select('transaction_id')
      .in('transaction_id', batchIds);

    (splitsData || []).forEach(s => {
      splitTxIds.add(s.transaction_id);
    });
  }

  const extractName = (rel: { name: string } | { name: string }[] | null | undefined) => {
    if (!rel) return null;
    if (Array.isArray(rel)) return rel[0]?.name ?? null;
    return rel.name ?? null;
  };

  const scanRecords: DuplicateScanRecord[] = allRows.map(row => ({
    id: row.id,
    workspace_id: row.workspace_id,
    credit_card_id: row.credit_card_id,
    due_date: row.due_date,
    date: row.date,
    description: row.description,
    amount: row.amount,
    type: row.type,
    is_paid: row.is_paid,
    created_at: row.created_at,
    has_splits: splitTxIds.has(row.id),
    card_name: extractName(row.credit_cards),
    category_name: extractName(row.categories),
    payer_name: extractName(row.payers),
  }));

  const groups = findDuplicateTransactionGroups(scanRecords);

  return {
    groups,
    scannedCount: scanRecords.length,
  };
}

export async function cleanupDuplicateTransactions(
  workspaceId: string,
  idsToDelete: string[]
): Promise<{
  error?: string;
  success?: boolean;
  deletedCount?: number;
}> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Não autenticado' };
  if (!workspaceId) return { error: 'Workspace não informado' };
  if (!idsToDelete || idsToDelete.length === 0) {
    return { error: 'Nenhum lançamento selecionado para exclusão' };
  }

  const uniqueIds = Array.from(new Set(idsToDelete));
  const DELETE_BATCH = 200;
  let deletedCount = 0;

  for (let i = 0; i < uniqueIds.length; i += DELETE_BATCH) {
    const batch = uniqueIds.slice(i, i + DELETE_BATCH);
    const { data, error } = await supabase
      .from('transactions')
      .delete()
      .in('id', batch)
      .eq('workspace_id', workspaceId)
      .select('id');

    if (error) return { error: error.message };
    deletedCount += data?.length ?? 0;
  }

  revalidatePath('/', 'layout');
  return { success: true, deletedCount };
}
