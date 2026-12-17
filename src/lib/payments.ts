import type { OrderBalance, Payment, PaymentStatus } from "@/lib/types";

export const rupees = (value: number | string | null | undefined) =>
  `₹${Number(value ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const METHOD_LABELS: Record<Payment["method"], string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  credit: "Credit",
  payment_on_delivery: "Pay on delivery",
};

export const STATUS_LABELS: Record<PaymentStatus, { label: string; className: string }> = {
  awaiting_confirmation: { label: "Waiting for seller", className: "bg-amber-50 text-amber-800" },
  verified: { label: "Confirmed", className: "bg-emerald-50 text-emerald-700" },
  disputed: { label: "Disputed", className: "bg-red-50 text-red-700" },
  rejected: { label: "Not received", className: "bg-red-50 text-red-700" },
  cancelled: { label: "Withdrawn", className: "bg-slate-100 text-slate-600" },
  reversed: { label: "Cheque bounced", className: "bg-red-50 text-red-700" },
};

/** Turns a 10-digit Indian mobile number into +91XXXXXXXXXX; leaves other +country numbers alone. */
export function normalisePhone(input: string) {
  const digits = input.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) return digits;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  return `+${digits}`;
}

export function balanceTone(balance: OrderBalance) {
  if (Number(balance.amount_due) <= 0) return { label: "Paid", className: "bg-emerald-50 text-emerald-700" };
  if (balance.is_overdue) return { label: "Overdue", className: "bg-red-50 text-red-700" };
  if (balance.credit_due_date) return { label: "On credit", className: "bg-sky-50 text-sky-800" };
  return { label: "Due", className: "bg-amber-50 text-amber-800" };
}

export const formatDate = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
