'use client'

import { useState, useCallback } from 'react'
import { CopyCheck, Loader2, CheckCircle2, Trash2, AlertTriangle } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { scanDuplicateTransactions, cleanupDuplicateTransactions } from '@/app/actions/transactions'
import { useInvalidateData } from '@/hooks/use-finance-queries'
import type { DuplicateGroup } from '@/lib/transaction-dedup'

type ModalStep = 'scanning' | 'review' | 'cleaning' | 'completed'

function formatCurrency(val: number | string): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(val))
}

function formatDateBr(isoDate: string | null | undefined): string {
  if (!isoDate) return '-'
  const parts = isoDate.slice(0, 10).split('-')
  if (parts.length !== 3) return isoDate
  return `${parts[2]}/${parts[1]}/${parts[0]}`
}

export function DedupTransactionsModal({
  workspaces,
}: {
  workspaces: Array<{ id: string; name: string }>
}) {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<ModalStep>('scanning')
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id || '')
  const [groups, setGroups] = useState<DuplicateGroup[]>([])
  const [scannedCount, setScannedCount] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [deletedCount, setDeletedCount] = useState(0)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const router = useRouter()
  const { invalidateAll } = useInvalidateData()

  const runScan = useCallback(async (targetWorkspaceId: string) => {
    if (!targetWorkspaceId) return
    setStep('scanning')
    setErrorMsg(null)
    setGroups([])
    setSelectedIds(new Set())

    const res = await scanDuplicateTransactions(targetWorkspaceId)
    if (res.error) {
      setErrorMsg(res.error)
      setStep('review')
      return
    }

    const foundGroups = res.groups || []
    setGroups(foundGroups)
    setScannedCount(res.scannedCount || 0)

    const initialSelected = new Set<string>()
    foundGroups.forEach(g => {
      g.duplicates.forEach(d => initialSelected.add(d.id))
    })
    setSelectedIds(initialSelected)
    setStep('review')
  }, [])

  function handleOpenChange(val: boolean) {
    setOpen(val)
    if (!val) {
      setErrorMsg(null)
      setDeletedCount(0)
    } else {
      const targetId = workspaceId || workspaces[0]?.id || ''
      if (targetId) {
        if (!workspaceId) setWorkspaceId(targetId)
        void runScan(targetId)
      }
    }
  }

  function handleWorkspaceChange(newWorkspaceId: string) {
    setWorkspaceId(newWorkspaceId)
    if (open && newWorkspaceId) {
      void runScan(newWorkspaceId)
    }
  }

  function toggleDuplicateId(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allDuplicateIds = groups.flatMap(g => g.duplicates.map(d => d.id))
  const isAllSelected = allDuplicateIds.length > 0 && selectedIds.size === allDuplicateIds.length

  function toggleSelectAll() {
    if (isAllSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(allDuplicateIds))
    }
  }

  const totalSelectedAmount = groups.reduce((sum, g) => {
    return (
      sum +
      g.duplicates.reduce((gSum, d) => (selectedIds.has(d.id) ? gSum + Number(d.amount) : gSum), 0)
    )
  }, 0)

  async function handleConfirmCleanup() {
    if (selectedIds.size === 0) return
    setStep('cleaning')
    setErrorMsg(null)

    const res = await cleanupDuplicateTransactions(workspaceId, Array.from(selectedIds))
    if (res.error) {
      setErrorMsg(res.error)
      setStep('review')
      return
    }

    setDeletedCount(res.deletedCount ?? selectedIds.size)
    setStep('completed')
    invalidateAll()
    router.refresh()
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-9 text-xs"
          disabled={workspaces.length === 0}
          title="Detectar e remover lançamentos duplicados no banco"
        >
          <CopyCheck className="mr-1.5 h-3.5 w-3.5" />
          <span className="hidden sm:inline">Limpar Duplicatas</span>
          <span className="sm:hidden">Duplicatas</span>
        </Button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-[720px] max-h-[90vh] flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>Detectar e Limpar Duplicatas</DialogTitle>
          <DialogDescription>
            Identifica parcelas projetadas duplicadas por faturas fechadas ou vencimentos deslocados e preserva o lançamento oficial.
          </DialogDescription>
        </DialogHeader>

        {workspaces.length > 1 && step !== 'cleaning' && step !== 'completed' && (
          <div className="flex items-center gap-3">
            <Label className="text-xs whitespace-nowrap">Workspace:</Label>
            <Select value={workspaceId} onValueChange={handleWorkspaceChange}>
              <SelectTrigger className="h-8 text-xs max-w-[260px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {workspaces.map(w => (
                  <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {step === 'scanning' && (
          <div className="py-12 flex flex-col items-center justify-center space-y-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Analisando lançamentos do workspace...</p>
          </div>
        )}

        {step === 'review' && (
          <>
            {errorMsg && (
              <div className="rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {groups.length === 0 && !errorMsg ? (
              <div className="py-10 flex flex-col items-center text-center space-y-2">
                <div className="h-12 w-12 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <p className="text-base font-medium">Nenhuma duplicata encontrada!</p>
                <p className="text-xs text-muted-foreground">
                  {scannedCount} lançamentos analisados neste workspace.
                </p>
              </div>
            ) : groups.length > 0 ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={isAllSelected}
                      onCheckedChange={toggleSelectAll}
                      aria-label="Selecionar todas as duplicatas"
                    />
                    <span className="font-medium">
                      {groups.length} {groups.length === 1 ? 'grupo encontrado' : 'grupos encontrados'} ({selectedIds.size}/{allDuplicateIds.length} selecionados)
                    </span>
                  </div>
                  <span className="font-semibold text-rose-600 dark:text-rose-400">
                    Total a remover: {formatCurrency(totalSelectedAmount)}
                  </span>
                </div>

                <div className="overflow-y-auto max-h-[48vh] space-y-3 pr-1">
                  {groups.map(group => (
                    <div key={group.groupId} className="rounded-lg border p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate">{group.keep.description}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 shrink-0">
                          {group.reason === 'installment_duplicate' ? 'Parcela duplicada' : 'Vencimento deslocado'}
                        </span>
                      </div>

                      {/* Mantido */}
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-emerald-500/5 border border-emerald-500/20 px-2.5 py-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                            Mantido
                          </span>
                          <span className="text-muted-foreground">
                            Compra: <strong className="text-foreground">{formatDateBr(group.keep.date)}</strong>
                          </span>
                          <span className="text-muted-foreground">
                            Venc.: <strong className="text-foreground">{formatDateBr(group.keep.due_date)}</strong>
                          </span>
                          {group.keep.card_name && (
                            <span className="text-muted-foreground">• {group.keep.card_name}</span>
                          )}
                          {group.keep.payer_name && (
                            <span className="text-muted-foreground">• {group.keep.payer_name}</span>
                          )}
                        </div>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                          {formatCurrency(group.keep.amount)}
                        </span>
                      </div>

                      {/* Duplicados */}
                      {group.duplicates.map(dup => {
                        const checked = selectedIds.has(dup.id)
                        return (
                          <label
                            key={dup.id}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 cursor-pointer transition-colors ${
                              checked
                                ? 'bg-rose-500/5 border-rose-500/30'
                                : 'bg-muted/20 border-border opacity-70'
                            }`}
                          >
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => toggleDuplicateId(dup.id)}
                              />
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                                Excluir
                              </span>
                              <span className="text-muted-foreground">
                                Compra: <strong className="text-foreground">{formatDateBr(dup.date)}</strong>
                              </span>
                              <span className="text-muted-foreground">
                                Venc.: <strong className="text-foreground">{formatDateBr(dup.due_date)}</strong>
                              </span>
                              {dup.card_name && (
                                <span className="text-muted-foreground">• {dup.card_name}</span>
                              )}
                              {dup.payer_name && (
                                <span className="text-muted-foreground">• {dup.payer_name}</span>
                              )}
                            </div>
                            <span className="font-semibold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                              {formatCurrency(dup.amount)}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  ))}
                </div>
              </>
            ) : null}

            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>
                Fechar
              </Button>
              {groups.length > 0 && (
                <Button
                  variant="destructive"
                  disabled={selectedIds.size === 0}
                  onClick={handleConfirmCleanup}
                >
                  <Trash2 className="mr-1.5 h-4 w-4" />
                  Excluir {selectedIds.size} {selectedIds.size === 1 ? 'Duplicata' : 'Duplicatas'}
                </Button>
              )}
            </DialogFooter>
          </>
        )}

        {step === 'cleaning' && (
          <div className="py-12 flex flex-col items-center justify-center space-y-3">
            <Loader2 className="h-8 w-8 animate-spin text-rose-500" />
            <p className="text-sm font-medium">Removendo lançamentos duplicados...</p>
          </div>
        )}

        {step === 'completed' && (
          <div className="py-8 flex flex-col items-center text-center space-y-3">
            <div className="h-12 w-12 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
              <CheckCircle2 className="h-7 w-7" />
            </div>
            <p className="text-base font-semibold">Limpeza concluída!</p>
            <p className="text-sm text-muted-foreground">
              {deletedCount} {deletedCount === 1 ? 'lançamento duplicado foi removido' : 'lançamentos duplicados foram removidos'} com segurança.
            </p>
            <div className="pt-2">
              <Button onClick={() => setOpen(false)}>Concluir</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
