"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { RecordPaymentForm } from "@/components/record-payment-form";
import { METHOD_LABELS, STATUS_LABELS, balanceTone, formatDate, rupees } from "@/lib/payments";
import { localDateInDays, localDateInput } from "@/lib/dates";
import type { OrderBalance, Payment } from "@/lib/types";

type Action =
  | { kind: "record"; orderId: string }
  | { kind: "credit"; orderId: string }
  | { kind: "dispute"; paymentId: string }
  | { kind: "resolve"; paymentId: string }
  | null;

type Props = {
  onMessage: (message: string) => void;
  /** Called after any change so the rest of the workspace can refresh its totals. */
  onChanged: () => void;
};

const inputClass = "w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-navy";
const smallButton = "rounded-lg px-3 py-2 text-xs font-bold disabled:opacity-50";

export function AdminPayments({ onMessage, onChanged }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [balances, setBalances] = useState<OrderBalance[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [action, setAction] = useState<Action>(null);
  const [showPaid, setShowPaid] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [balanceResult, paymentResult] = await Promise.all([
      supabase.from("order_balances").select("*").order("created_at", { ascending: false }),
      supabase.from("payments").select("*, payment_disputes(*)").order("submitted_at", { ascending: false }),
    ]);
    const failed = balanceResult.error ?? paymentResult.error;
    setError(failed ? `${failed.message}. Have migrations 007 and 009 been run in Supabase?` : "");
    setBalances((balanceResult.data ?? []) as OrderBalance[]);
    setPayments((paymentResult.data ?? []) as Payment[]);
    setLoading(false);
  }, [supabase]);

  useEffect(() => { void load(); }, [load]);

  // Runs a database function, shows its error or a success message, then reloads.
  const run = async (fn: string, args: Record<string, unknown>, success: string) => {
    setBusy(true);
    setError("");
    const { error: rpcError } = await supabase.rpc(fn, args);
    setBusy(false);
    if (rpcError) { setError(rpcError.message); return rpcError.message; }
    setAction(null);
    onMessage(success);
    onChanged();
    await load();
    return null;
  };

  const orderNumber = (orderId: string) => balances.find((row) => row.order_id === orderId)?.order_number ?? orderId.slice(0, 8);
  const customerName = (orderId: string) => balances.find((row) => row.order_id === orderId)?.customer_name ?? "";
  const needsAction = payments.filter((payment) => payment.status === "awaiting_confirmation" || payment.status === "disputed");
  const visibleBalances = balances.filter((row) => showPaid || Number(row.amount_due) > 0);
  const sum = (rows: OrderBalance[], key: keyof OrderBalance) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
  const activeBalances = balances.filter((row) => row.order_status !== "rejected");

  return (
    <section>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Shared financial record</p>
          <h1 className="mt-1 text-3xl font-black">Payments &amp; Collections</h1>
          <p className="mt-2 text-sm text-slate-500">Buyers tell you what they paid. Only payments you confirm reduce what they owe.</p>
        </div>
        <button type="button" onClick={() => void load()} className="flex items-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-sm font-bold text-navy"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh</button>
      </div>
      {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Owed to you", sum(activeBalances, "amount_due"), "text-ink"],
          ["Waiting for your confirmation", sum(activeBalances, "pending_amount"), "text-amber-700"],
          ["Overdue credit", sum(activeBalances.filter((row) => row.is_overdue), "amount_due"), "text-red-700"],
          ["Collected (confirmed)", sum(balances, "confirmed_amount"), "text-emerald-700"],
        ].map(([label, amount, color]) => (
          <div key={label as string} className="card p-5"><p className="text-sm text-slate-500">{label}</p><p className={`mt-2 text-2xl font-black ${color}`}>{rupees(amount as number)}</p></div>
        ))}
      </div>

      <div className="card mt-6 p-5">
        <h2 className="text-lg font-black">Needs your action ({needsAction.length})</h2>
        {needsAction.length === 0 && <p className="py-6 text-center text-sm text-slate-500">Nothing waiting. New payments from buyers show up here.</p>}
        <ul className="mt-3 space-y-3">
          {needsAction.map((payment) => {
            const status = STATUS_LABELS[payment.status];
            const dispute = payment.payment_disputes?.find((item) => item.status === "open");
            const isCheque = payment.method === "cheque";
            return (
              <li key={payment.id} className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-black">{rupees(payment.claimed_amount)} · {METHOD_LABELS[payment.method]} <span className={`ml-2 rounded-md px-2 py-1 text-xs font-bold ${status.className}`}>{status.label}</span>{payment.duplicate_reference_flag && <span className="ml-2 rounded-md bg-red-50 px-2 py-1 text-xs font-bold text-red-700">Reference used before — check</span>}</p>
                    <p className="mt-1 text-sm text-slate-600">{orderNumber(payment.order_id)} · {customerName(payment.order_id)} · {payment.submitted_by === "retailer" ? "buyer says paid" : "you recorded"} {formatDate(payment.submitted_at)}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {payment.transaction_reference && <>Ref <strong>{payment.transaction_reference}</strong> · </>}
                      {payment.transfer_date && <>Transferred {formatDate(payment.transfer_date)} · </>}
                      {payment.cash_handed_at && <>Cash handed {formatDate(payment.cash_handed_at)} · </>}
                      {isCheque && <>Cheque {payment.cheque_number}, {payment.cheque_bank}, dated {formatDate(payment.cheque_date)} · status <strong>{payment.cheque_status?.replaceAll("_", " ")}</strong></>}
                    </p>
                    {payment.notes && <p className="mt-1 text-xs">“{payment.notes}”</p>}
                    {dispute && <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-800">Disputed: {dispute.reason}</p>}
                  </div>
                  {payment.status === "awaiting_confirmation" && (
                    <div className="flex flex-wrap gap-2">
                      {isCheque && payment.cheque_status !== "cleared" ? (
                        <>
                          {payment.cheque_status === "issued" && <button type="button" disabled={busy} onClick={() => run("update_cheque_status", { p_payment_id: payment.id, p_status: "received" }, "Cheque marked received.")} className={`${smallButton} border border-line`}>Got the cheque</button>}
                          {(payment.cheque_status === "issued" || payment.cheque_status === "received") && <button type="button" disabled={busy} onClick={() => run("update_cheque_status", { p_payment_id: payment.id, p_status: "deposited" }, "Cheque marked deposited.")} className={`${smallButton} border border-line`}>Deposited</button>}
                          <button type="button" disabled={busy} onClick={() => run("update_cheque_status", { p_payment_id: payment.id, p_status: "cleared" }, "Cheque cleared. Confirm it to count it.")} className={`${smallButton} bg-emerald-600 text-white`}>Cleared</button>
                          <button type="button" disabled={busy} onClick={() => run("update_cheque_status", { p_payment_id: payment.id, p_status: "bounced" }, "Cheque marked bounced. It does not count as paid.")} className={`${smallButton} bg-red-600 text-white`}>Bounced</button>
                        </>
                      ) : (
                        <button type="button" disabled={busy} onClick={() => run("verify_payment", { p_payment_id: payment.id, p_acknowledged_amount: payment.claimed_amount }, `${rupees(payment.claimed_amount)} confirmed for ${orderNumber(payment.order_id)}.`)} className={`${smallButton} bg-navy text-white`}>Confirm received</button>
                      )}
                      <button type="button" disabled={busy} onClick={() => setAction({ kind: "dispute", paymentId: payment.id })} className={`${smallButton} border border-red-200 text-red-700`}>Not received / different amount</button>
                    </div>
                  )}
                  {payment.status === "disputed" && <button type="button" disabled={busy} onClick={() => setAction({ kind: "resolve", paymentId: payment.id })} className={`${smallButton} bg-navy text-white`}>Settle dispute</button>}
                </div>
                {action?.kind === "dispute" && action.paymentId === payment.id && <DisputeForm busy={busy} onCancel={() => setAction(null)} onSubmit={(reason, received) => run("dispute_payment", { p_payment_id: payment.id, p_reason: reason, p_amount_received: received }, "Payment disputed. The buyer can see your reason.")} />}
                {action?.kind === "resolve" && action.paymentId === payment.id && <ResolveForm busy={busy} suggested={payment.acknowledged_amount ?? 0} onCancel={() => setAction(null)} onSubmit={(amount, note) => run("resolve_payment_dispute", { p_payment_id: payment.id, p_final_amount: amount, p_resolution: note }, amount > 0 ? `Dispute settled at ${rupees(amount)}.` : "Dispute settled: nothing received.")} />}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="card mt-6 overflow-x-auto p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-black">Balance by order</h2>
          <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={showPaid} onChange={(event) => setShowPaid(event.target.checked)} /> Show fully paid orders</label>
        </div>
        <table className="mt-3 w-full min-w-[860px] text-left text-sm">
          <thead><tr className="border-b border-line text-xs uppercase tracking-wide text-slate-500"><th className="whitespace-nowrap px-2 pb-3">Order</th><th className="whitespace-nowrap px-2 pb-3">Buyer</th><th className="whitespace-nowrap px-2 pb-3 text-right">Total</th><th className="whitespace-nowrap px-2 pb-3 text-right">Confirmed</th><th className="whitespace-nowrap px-2 pb-3 text-right">Waiting</th><th className="whitespace-nowrap px-2 pb-3 text-right">Owed</th><th className="whitespace-nowrap px-2 pb-3">Credit</th><th className="whitespace-nowrap px-2 pb-3">Action</th></tr></thead>
          <tbody>
            {visibleBalances.map((row) => {
              const tone = balanceTone(row);
              const canRecord = Number(row.amount_due) - Number(row.pending_amount);
              return [
                <tr key={row.order_id} className="border-b border-line last:border-0 align-top">
                  <td className="px-2 py-3"><p className="font-bold">{row.order_number}</p><p className="text-xs text-slate-500">{formatDate(row.created_at)} · {row.order_status}</p></td>
                  <td className="px-2 py-3">{row.customer_name}{!row.customer_id && <p className="text-xs text-slate-400">not signed in</p>}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right">{rupees(row.order_total)}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right text-emerald-700">{rupees(row.confirmed_amount)}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right text-amber-700">{rupees(row.pending_amount)}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-black">{rupees(row.amount_due)} <span className={`ml-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-bold ${tone.className}`}>{tone.label}</span></td>
                  <td className="px-2 py-3 text-xs">{row.credit_due_date ? <>Pay by <strong className={row.is_overdue ? "text-red-700" : ""}>{formatDate(row.credit_due_date)}</strong></> : "—"}</td>
                  <td className="px-2 py-3">
                    {row.order_status !== "rejected" && Number(row.amount_due) > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {canRecord > 0 && <button type="button" onClick={() => setAction({ kind: "record", orderId: row.order_id })} className={`${smallButton} bg-navy text-white`}>Record payment</button>}
                        <button type="button" onClick={() => setAction({ kind: "credit", orderId: row.order_id })} className={`${smallButton} border border-line`}>{row.credit_due_date ? "Change due date" : "Give credit"}</button>
                      </div>
                    )}
                  </td>
                </tr>,
                action && "orderId" in action && action.orderId === row.order_id && (
                  <tr key={`${row.order_id}-action`}><td colSpan={8} className="pb-4">
                    {action.kind === "record" && <RecordPaymentForm side="seller" maxAmount={canRecord} onCancel={() => setAction(null)} onSubmit={(values) => run("record_seller_payment", { p_order_id: row.order_id, ...values }, `Payment of ${rupees(values.p_amount)} recorded for ${row.order_number}.`)} />}
                    {action.kind === "credit" && <CreditForm busy={busy} amount={Number(row.amount_due)} onCancel={() => setAction(null)} onSubmit={(dueDate, note) => run("set_order_credit", { p_order_id: row.order_id, p_due_date: dueDate, p_notes: note }, `Credit given on ${row.order_number} until ${formatDate(dueDate)}.`)} />}
                  </td></tr>
                ),
              ];
            })}
          </tbody>
        </table>
        {!loading && visibleBalances.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No money is owed on any order.</p>}
      </div>

      <div className="card mt-6 overflow-x-auto p-5">
        <h2 className="text-lg font-black">All payments</h2>
        <table className="mt-3 w-full min-w-[760px] text-left text-sm">
          <thead><tr className="border-b border-line text-xs uppercase tracking-wide text-slate-500"><th className="whitespace-nowrap px-2 pb-3">Date</th><th className="whitespace-nowrap px-2 pb-3">Order</th><th className="whitespace-nowrap px-2 pb-3">Method</th><th className="whitespace-nowrap px-2 pb-3 text-right">Claimed</th><th className="whitespace-nowrap px-2 pb-3 text-right">Counted</th><th className="whitespace-nowrap px-2 pb-3">Status</th><th className="whitespace-nowrap px-2 pb-3">Entered by</th></tr></thead>
          <tbody>
            {payments.map((payment) => (
              <tr key={payment.id} className="border-b border-line last:border-0">
                <td className="px-2 py-3">{formatDate(payment.submitted_at)}</td>
                <td className="px-2 py-3 font-bold">{orderNumber(payment.order_id)}</td>
                <td className="px-2 py-3">{METHOD_LABELS[payment.method]}</td>
                <td className="whitespace-nowrap px-2 py-3 text-right">{rupees(payment.claimed_amount)}</td>
                <td className="whitespace-nowrap px-2 py-3 text-right">{payment.status === "verified" ? rupees(payment.acknowledged_amount) : "—"}</td>
                <td className="px-2 py-3"><span className={`rounded-md px-2 py-1 text-xs font-bold ${STATUS_LABELS[payment.status].className}`}>{STATUS_LABELS[payment.status].label}</span></td>
                <td className="px-2 py-3">{payment.submitted_by === "retailer" ? "Buyer" : "You"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && payments.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No payments recorded yet.</p>}
      </div>
    </section>
  );
}

function DisputeForm({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (reason: string, received: number | null) => Promise<unknown>; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const [received, setReceived] = useState("");
  const submit = (event: FormEvent) => { event.preventDefault(); void onSubmit(reason, received === "" ? null : Number(received)); };
  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 rounded-xl bg-paper p-3 sm:grid-cols-[2fr_1fr_auto]">
      <input required minLength={3} maxLength={2000} placeholder="What's wrong? e.g. No UPI credit in bank statement" value={reason} onChange={(event) => setReason(event.target.value)} className={inputClass} aria-label="Reason" />
      <input type="number" min="0" step="0.01" placeholder="Amount you actually got (optional)" value={received} onChange={(event) => setReceived(event.target.value)} className={inputClass} aria-label="Amount actually received" />
      <div className="flex gap-2"><button type="submit" disabled={busy} className={`${smallButton} bg-red-600 text-white`}>Dispute</button><button type="button" onClick={onCancel} className={`${smallButton} border border-line`}>Cancel</button></div>
    </form>
  );
}

function ResolveForm({ busy, suggested, onSubmit, onCancel }: { busy: boolean; suggested: number; onSubmit: (amount: number, note: string) => Promise<unknown>; onCancel: () => void }) {
  const [amount, setAmount] = useState(String(suggested ?? 0));
  const [note, setNote] = useState("");
  const submit = (event: FormEvent) => { event.preventDefault(); void onSubmit(Number(amount), note); };
  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 rounded-xl bg-paper p-3 sm:grid-cols-[1fr_2fr_auto]">
      <label className="text-xs font-semibold">Final amount received (₹, 0 if none)<input required type="number" min="0" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className={inputClass} /></label>
      <label className="text-xs font-semibold">How was it settled?<input required minLength={3} maxLength={2000} placeholder="e.g. Spoke to buyer, cash was ₹120 not ₹150" value={note} onChange={(event) => setNote(event.target.value)} className={inputClass} /></label>
      <div className="flex items-end gap-2"><button type="submit" disabled={busy} className={`${smallButton} bg-navy text-white`}>Settle</button><button type="button" onClick={onCancel} className={`${smallButton} border border-line`}>Cancel</button></div>
    </form>
  );
}

function CreditForm({ busy, amount, onSubmit, onCancel }: { busy: boolean; amount: number; onSubmit: (dueDate: string, note: string) => Promise<unknown>; onCancel: () => void }) {
  const inTwoWeeks = localDateInDays(14);
  const [dueDate, setDueDate] = useState(inTwoWeeks);
  const [note, setNote] = useState("");
  const submit = (event: FormEvent) => { event.preventDefault(); void onSubmit(dueDate, note); };
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-xl bg-paper p-3 sm:grid-cols-[1fr_2fr_auto]">
      <label className="text-xs font-semibold">Credit of {rupees(amount)} — pay by<input required type="date" min={localDateInput()} value={dueDate} onChange={(event) => setDueDate(event.target.value)} className={inputClass} /></label>
      <label className="text-xs font-semibold">Note (optional)<input maxLength={1000} placeholder="e.g. 15-day credit, regular customer" value={note} onChange={(event) => setNote(event.target.value)} className={inputClass} /></label>
      <div className="flex items-end gap-2"><button type="submit" disabled={busy} className={`${smallButton} bg-navy text-white`}>Give credit</button><button type="button" onClick={onCancel} className={`${smallButton} border border-line`}>Cancel</button></div>
    </form>
  );
}
