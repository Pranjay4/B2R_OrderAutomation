"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { ArrowLeft, ChevronDown, ChevronUp, LogOut, Phone, Wallet } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { RecordPaymentForm, type RecordPaymentValues } from "@/components/record-payment-form";
import { METHOD_LABELS, STATUS_LABELS, balanceTone, formatDate, normalisePhone, rupees } from "@/lib/payments";
import type { Customer, OrderBalance, Payment } from "@/lib/types";

type OrderItem = { order_id: string; product_name: string; sku: string; quantity: number; effective_price: number; free_quantity: number };

const inputClass = "w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-navy";

export default function AccountPage() {
  const supabase = useMemo(() => createClient(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setChecking(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => listener.subscription.unsubscribe();
  }, [supabase]);

  return (
    <main className="min-h-screen">
      <header className="border-b border-line bg-white">
        <div className="container-shell flex min-h-16 items-center justify-between gap-4">
          <a href="/" className="flex items-center gap-2 text-sm font-bold text-navy"><ArrowLeft size={16} /> Catalogue</a>
          <p className="text-lg font-black text-navy">My orders &amp; payments</p>
          {session ? (
            <button type="button" onClick={() => supabase.auth.signOut()} className="flex items-center gap-1 rounded-lg border border-line px-3 py-2 text-sm font-bold text-navy"><LogOut size={15} /> Sign out</button>
          ) : <span className="w-20" />}
        </div>
      </header>
      <div className="container-shell max-w-3xl py-8">
        {checking ? <p className="text-sm text-slate-500">Loading…</p> : session ? <Ledger session={session} /> : <PhoneLogin />}
      </div>
    </main>
  );
}

function PhoneLogin() {
  const supabase = useMemo(() => createClient(), []);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    const normalised = normalisePhone(phone);
    if (normalised.replace(/\D/g, "").length < 10) return setError("Enter your 10-digit mobile number.");
    setBusy(true);
    setError("");
    const { error: otpError } = await supabase.auth.signInWithOtp({ phone: normalised });
    setBusy(false);
    if (otpError) return setError(otpError.message);
    setSentTo(normalised);
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const { error: verifyError } = await supabase.auth.verifyOtp({ phone: sentTo, token: code.trim(), type: "sms" });
    setBusy(false);
    if (verifyError) setError(verifyError.message);
  };

  return (
    <section className="card mx-auto max-w-md p-6">
      <Phone className="text-mint" />
      <h1 className="mt-3 text-2xl font-black">Sign in with your phone</h1>
      <p className="mt-2 text-sm text-slate-500">See your orders, what you still owe, and tell your seller about payments you have made.</p>
      {!sentTo ? (
        <form onSubmit={sendCode} className="mt-5 space-y-3">
          <label className="block text-sm"><span className="font-semibold">Mobile number</span>
            <input required type="tel" autoComplete="tel" placeholder="98765 43210" value={phone} onChange={(event) => setPhone(event.target.value)} className={inputClass} />
          </label>
          <button type="submit" disabled={busy} className="w-full rounded-xl bg-navy px-4 py-3 font-bold text-white disabled:opacity-50">{busy ? "Sending code…" : "Send code by SMS"}</button>
        </form>
      ) : (
        <form onSubmit={verify} className="mt-5 space-y-3">
          <p className="text-sm">We sent a 6-digit code to <strong>{sentTo}</strong>.</p>
          <label className="block text-sm"><span className="font-semibold">Code</span>
            <input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} className={inputClass} />
          </label>
          <button type="submit" disabled={busy} className="w-full rounded-xl bg-navy px-4 py-3 font-bold text-white disabled:opacity-50">{busy ? "Checking…" : "Sign in"}</button>
          <button type="button" onClick={() => { setSentTo(""); setCode(""); }} className="w-full text-sm font-bold text-navy">Use a different number</button>
        </form>
      )}
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    </section>
  );
}

function Ledger({ session }: { session: Session }) {
  const supabase = useMemo(() => createClient(), []);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [balances, setBalances] = useState<OrderBalance[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [isOwner, setIsOwner] = useState(false);

  const load = useCallback(async () => {
    setError("");
    const { data: owner } = await supabase.rpc("is_owner");
    if (owner === true) { setIsOwner(true); setLoading(false); return; }
    // Creates the buyer's profile on first sign-in.
    await supabase.rpc("ensure_customer");
    const [customerResult, balanceResult, paymentResult, itemResult] = await Promise.all([
      supabase.from("customers").select("id, phone, name, business").maybeSingle(),
      supabase.from("order_balances").select("*").order("created_at", { ascending: false }),
      supabase.from("payments").select("*, payment_disputes(*)").order("submitted_at", { ascending: false }),
      supabase.from("order_items").select("order_id, product_name, sku, quantity, effective_price, free_quantity"),
    ]);
    const failed = [customerResult, balanceResult, paymentResult, itemResult].find((result) => result.error);
    if (failed?.error) setError(failed.error.message);
    setCustomer((customerResult.data ?? null) as Customer | null);
    setBalances((balanceResult.data ?? []) as OrderBalance[]);
    setPayments((paymentResult.data ?? []) as Payment[]);
    setItems((itemResult.data ?? []) as OrderItem[]);
    setLoading(false);
  }, [supabase]);

  useEffect(() => { void load(); }, [load, session.user.id]);

  if (loading) return <p className="text-sm text-slate-500">Loading your orders…</p>;
  if (isOwner) return <div className="card p-6"><p className="font-bold">You are signed in as the seller.</p><a href="/admin" className="mt-3 inline-block rounded-xl bg-navy px-4 py-2.5 text-sm font-bold text-white">Open the owner workspace</a></div>;
  if (!customer) return <div className="card p-6 text-sm">This page is for buyers who sign in with their phone number. {error && <span className="text-red-700">{error}</span>}</div>;

  const totalDue = balances.reduce((sum, row) => sum + Number(row.amount_due), 0);
  const totalPending = balances.reduce((sum, row) => sum + Number(row.pending_amount), 0);

  return (
    <div className="space-y-6">
      {!customer.name && <ProfileForm onSaved={(saved) => setCustomer(saved)} />}
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="card p-5"><Wallet className="text-coral" /><p className="mt-3 text-sm text-slate-500">You still owe</p><p className="text-3xl font-black">{rupees(totalDue)}</p></div>
        <div className="card p-5"><p className="text-sm text-slate-500">Waiting for the seller to confirm</p><p className="mt-3 text-3xl font-black text-amber-700">{rupees(totalPending)}</p><p className="mt-1 text-xs text-slate-500">Counts towards what you owe once the seller confirms it.</p></div>
      </section>
      {message && <p role="status" className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-800">{message}</p>}
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      <section className="space-y-4">
        <h2 className="text-xl font-black">Your orders</h2>
        {balances.length === 0 && <p className="card p-6 text-sm text-slate-500">No orders yet. Orders you place while signed in show up here. <a href="/" className="font-bold text-navy">Browse the catalogue</a></p>}
        {balances.map((balance) => (
          <OrderCard
            key={balance.order_id}
            balance={balance}
            items={items.filter((item) => item.order_id === balance.order_id)}
            payments={payments.filter((payment) => payment.order_id === balance.order_id)}
            onRecord={async (values) => {
              const { error: rpcError } = await supabase.rpc("record_buyer_payment", { p_order_id: balance.order_id, ...values });
              if (rpcError) return rpcError.message;
              setMessage(`Payment of ${rupees(values.p_amount)} sent to your seller for confirmation.`);
              await load();
              return null;
            }}
            onWithdraw={async (paymentId) => {
              const { error: rpcError } = await supabase.rpc("cancel_my_payment", { p_payment_id: paymentId });
              if (rpcError) setError(rpcError.message);
              else { setMessage("Payment withdrawn."); await load(); }
            }}
          />
        ))}
      </section>
    </div>
  );
}

function ProfileForm({ onSaved }: { onSaved: (customer: Customer) => void }) {
  const supabase = useMemo(() => createClient(), []);
  const [name, setName] = useState("");
  const [business, setBusiness] = useState("");
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const { data, error: rpcError } = await supabase.rpc("save_my_customer_profile", { p_name: name, p_business: business });
    if (rpcError) setError(rpcError.message);
    else onSaved(data as Customer);
  };
  return (
    <form onSubmit={save} className="card space-y-3 p-5">
      <p className="font-bold">Tell your seller who you are</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <input required minLength={2} maxLength={160} placeholder="Your name" value={name} onChange={(event) => setName(event.target.value)} className={inputClass} aria-label="Your name" />
        <input maxLength={160} placeholder="Shop / business name (optional)" value={business} onChange={(event) => setBusiness(event.target.value)} className={inputClass} aria-label="Shop or business name" />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" className="rounded-xl bg-navy px-4 py-2.5 text-sm font-bold text-white">Save</button>
    </form>
  );
}

function OrderCard({ balance, items, payments, onRecord, onWithdraw }: {
  balance: OrderBalance;
  items: OrderItem[];
  payments: Payment[];
  onRecord: (values: RecordPaymentValues) => Promise<string | null>;
  onWithdraw: (paymentId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(Number(balance.amount_due) > 0);
  const [recording, setRecording] = useState(false);
  const tone = balanceTone(balance);
  const canStillPay = Number(balance.amount_due) - Number(balance.pending_amount);

  return (
    <article className="card p-5">
      <button type="button" onClick={() => setOpen((value) => !value)} className="flex w-full items-start justify-between gap-4 text-left" aria-expanded={open}>
        <div>
          <p className="font-black">{balance.order_number}</p>
          <p className="text-xs text-slate-500">{formatDate(balance.created_at)} · Order {balance.order_status}</p>
        </div>
        <div className="flex items-center gap-3 text-right">
          <div>
            <span className={`rounded-md px-2 py-1 text-xs font-bold ${tone.className}`}>{tone.label}</span>
            <p className="mt-1 text-lg font-black">{rupees(balance.amount_due)}</p>
            <p className="text-xs text-slate-500">of {rupees(balance.order_total)}</p>
          </div>
          {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </div>
      </button>
      {open && (
        <div className="mt-4 border-t border-line pt-4">
          {balance.credit_due_date && (
            <p className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${balance.is_overdue ? "bg-red-50 text-red-700" : "bg-sky-50 text-sky-800"}`}>
              Credit of {rupees(balance.credit_amount)} given · pay by {formatDate(balance.credit_due_date)}{balance.is_overdue ? " (overdue)" : ""}
            </p>
          )}
          <ul className="space-y-1 text-sm">
            {items.map((item) => (
              <li key={`${item.sku}-${item.quantity}`} className="flex justify-between gap-3">
                <span>{item.product_name} × {item.quantity}{item.free_quantity > 0 ? ` (+${item.free_quantity} free)` : ""}</span>
                <span className="font-semibold">{rupees(item.effective_price * item.quantity)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-paper p-3 text-center text-xs">
            <div><dt className="text-slate-500">Confirmed paid</dt><dd className="text-base font-black text-emerald-700">{rupees(balance.confirmed_amount)}</dd></div>
            <div><dt className="text-slate-500">Waiting</dt><dd className="text-base font-black text-amber-700">{rupees(balance.pending_amount)}</dd></div>
            <div><dt className="text-slate-500">Still owed</dt><dd className="text-base font-black">{rupees(balance.amount_due)}</dd></div>
          </dl>
          <h3 className="mt-4 text-sm font-bold">Payments</h3>
          {payments.length === 0 ? <p className="mt-1 text-sm text-slate-500">No payments recorded yet.</p> : (
            <ul className="mt-2 space-y-2">
              {payments.map((payment) => {
                const status = STATUS_LABELS[payment.status];
                const dispute = payment.payment_disputes?.[0];
                return (
                  <li key={payment.id} className="rounded-xl border border-line p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold">{rupees(payment.status === "verified" ? payment.acknowledged_amount : payment.claimed_amount)} · {METHOD_LABELS[payment.method]}</span>
                      <span className={`rounded-md px-2 py-1 text-xs font-bold ${status.className}`}>{status.label}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {payment.submitted_by === "retailer" ? "You recorded this" : "Recorded by seller"} on {formatDate(payment.submitted_at)}
                      {payment.transaction_reference ? ` · Ref ${payment.transaction_reference}` : ""}
                      {payment.cheque_number ? ` · Cheque ${payment.cheque_number} (${payment.cheque_status?.replaceAll("_", " ")})` : ""}
                    </p>
                    {payment.notes && <p className="mt-1 text-xs">{payment.notes}</p>}
                    {dispute && <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-800"><strong>Seller says:</strong> {dispute.reason}{dispute.resolution ? ` — Settled: ${dispute.resolution}` : ""}</p>}
                    {payment.status === "awaiting_confirmation" && payment.submitted_by === "retailer" && (
                      <button type="button" onClick={() => onWithdraw(payment.id)} className="mt-2 text-xs font-bold text-red-700">Withdraw (entered by mistake)</button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {balance.order_status !== "rejected" && canStillPay > 0 && (recording ? (
            <RecordPaymentForm side="buyer" maxAmount={canStillPay} onCancel={() => setRecording(false)} onSubmit={async (values) => {
              const failure = await onRecord(values);
              if (!failure) setRecording(false);
              return failure;
            }} />
          ) : (
            <button type="button" onClick={() => setRecording(true)} className="mt-4 rounded-xl bg-navy px-4 py-2.5 text-sm font-bold text-white">I made a payment</button>
          ))}
        </div>
      )}
    </article>
  );
}
