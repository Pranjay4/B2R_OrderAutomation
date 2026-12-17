"use client";

import { FormEvent, useState } from "react";
import { RECORDABLE_METHODS, type RecordableMethod } from "@/lib/types";
import { METHOD_LABELS, rupees } from "@/lib/payments";
import { localDateInput } from "@/lib/dates";

export type RecordPaymentValues = {
  p_method: RecordableMethod;
  p_amount: number;
  p_idempotency_key: string;
  p_reference: string | null;
  p_paid_on: string | null;
  p_cheque_number: string | null;
  p_cheque_bank: string | null;
  p_cheque_date: string | null;
  p_notes: string | null;
};

type Props = {
  /** Largest amount the form will accept (what is still due minus pending claims). */
  maxAmount: number;
  /** "buyer" says "I paid"; "seller" says "I received". */
  side: "buyer" | "seller";
  onSubmit: (values: RecordPaymentValues) => Promise<string | null>;
  onCancel: () => void;
};

const today = () => localDateInput();
const inputClass = "w-full rounded-xl border border-line px-3 py-2.5 outline-none focus:border-navy";

export function RecordPaymentForm({ maxAmount, side, onSubmit, onCancel }: Props) {
  const [method, setMethod] = useState<RecordableMethod>("cash");
  const [amount, setAmount] = useState(maxAmount > 0 ? maxAmount.toFixed(2) : "");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today());
  const [chequeNumber, setChequeNumber] = useState("");
  const [chequeBank, setChequeBank] = useState("");
  const [chequeDate, setChequeDate] = useState(today());
  const [notes, setNotes] = useState("");
  // One key per form: a double click or a network retry cannot create two payments.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) return setError("Enter the amount paid.");
    if (value > maxAmount + 0.001) return setError(`That is more than the ${rupees(maxAmount)} still to be paid on this order.`);
    setBusy(true);
    setError("");
    const failure = await onSubmit({
      p_method: method,
      p_amount: Math.round(value * 100) / 100,
      p_idempotency_key: idempotencyKey,
      p_reference: method === "upi" || method === "bank_transfer" ? reference.trim() || null : null,
      p_paid_on: method === "cheque" ? null : paidOn || null,
      p_cheque_number: method === "cheque" ? chequeNumber.trim() || null : null,
      p_cheque_bank: method === "cheque" ? chequeBank.trim() || null : null,
      p_cheque_date: method === "cheque" ? chequeDate || null : null,
      p_notes: notes.trim() || null,
    });
    setBusy(false);
    if (failure) setError(failure);
  };

  return (
    <form onSubmit={submit} className="mt-4 rounded-2xl border border-line bg-paper p-4">
      <p className="font-bold">{side === "buyer" ? "Record a payment you made" : "Record a payment you received"}</p>
      <p className="mt-1 text-xs text-slate-500">
        {side === "buyer"
          ? "Your seller will confirm it. It counts towards your balance once confirmed."
          : "Cash, UPI and bank transfers count straight away. A cheque counts once it clears."}
      </p>
      <fieldset className="mt-3">
        <legend className="sr-only">Payment method</legend>
        <div className="flex flex-wrap gap-2">
          {RECORDABLE_METHODS.map((option) => (
            <label key={option} className={`cursor-pointer rounded-lg border px-3 py-2 text-sm font-bold ${method === option ? "border-navy bg-navy text-white" : "border-line bg-white text-navy"}`}>
              <input type="radio" name="method" value={option} checked={method === option} onChange={() => setMethod(option)} className="sr-only" />
              {METHOD_LABELS[option]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="font-semibold">Amount (₹)</span>
          <input required inputMode="decimal" type="number" min="0.01" step="0.01" max={maxAmount} value={amount} onChange={(event) => setAmount(event.target.value)} className={inputClass} />
        </label>
        {method !== "cheque" && (
          <label className="block text-sm">
            <span className="font-semibold">{method === "cash" ? "Date cash was handed over" : "Date of transfer"}</span>
            <input type="date" max={today()} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} className={inputClass} />
          </label>
        )}
        {(method === "upi" || method === "bank_transfer") && (
          <label className="block text-sm sm:col-span-2">
            <span className="font-semibold">{method === "upi" ? "UPI reference / UTR number" : "Bank transaction reference / UTR"}</span>
            <input required maxLength={160} value={reference} onChange={(event) => setReference(event.target.value)} className={inputClass} />
          </label>
        )}
        {method === "cheque" && (
          <>
            <label className="block text-sm">
              <span className="font-semibold">Cheque number</span>
              <input required maxLength={80} value={chequeNumber} onChange={(event) => setChequeNumber(event.target.value)} className={inputClass} />
            </label>
            <label className="block text-sm">
              <span className="font-semibold">Bank</span>
              <input required maxLength={160} value={chequeBank} onChange={(event) => setChequeBank(event.target.value)} className={inputClass} />
            </label>
            <label className="block text-sm">
              <span className="font-semibold">Cheque date</span>
              <input required type="date" value={chequeDate} onChange={(event) => setChequeDate(event.target.value)} className={inputClass} />
            </label>
          </>
        )}
        <label className="block text-sm sm:col-span-2">
          <span className="font-semibold">Note (optional)</span>
          <input maxLength={1000} placeholder={method === "cash" ? "e.g. Given to Ramesh on delivery" : ""} value={notes} onChange={(event) => setNotes(event.target.value)} className={inputClass} />
        </label>
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={busy} className="rounded-xl bg-navy px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? "Saving..." : side === "buyer" ? "Send to seller" : "Save payment"}</button>
        <button type="button" onClick={onCancel} className="rounded-xl border border-line bg-white px-4 py-2.5 text-sm font-bold text-navy">Cancel</button>
      </div>
    </form>
  );
}
