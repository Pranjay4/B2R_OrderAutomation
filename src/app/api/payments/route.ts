import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const paymentSchema = z.object({
  order_id: z.string().uuid(),
  method: z.enum(["upi", "cash", "bank_transfer", "credit", "payment_on_delivery", "cheque"]),
  claimed_amount: z.number().positive().max(100000000),
  idempotency_key: z.string().uuid(),
  transaction_reference: z.string().trim().max(160).optional(),
  sending_bank: z.string().trim().max(160).optional(),
  receiving_bank: z.string().trim().max(160).optional(),
  transfer_date: z.string().date().optional(),
  cash_handed_at: z.string().datetime().optional(),
  cheque_number: z.string().trim().max(80).optional(),
  cheque_bank: z.string().trim().max(160).optional(),
  cheque_date: z.string().date().optional(),
  cheque_received_at: z.string().datetime().optional(),
  cheque_status: z.enum(["issued", "received", "deposited", "awaiting_clearance", "cleared", "bounced", "cancelled"]).optional(),
  credit_due_date: z.string().date().optional(),
  notes: z.string().trim().max(2000).optional(),
  access_token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

async function requireOwner() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("is_owner");
  if (error || data !== true) return { supabase, response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }) };
  return { supabase };
}

export async function GET(request: Request) {
  const { supabase, response } = await requireOwner();
  if (response) return response;
  const orderId = new URL(request.url).searchParams.get("order_id");
  let query = supabase.from("payments").select("*, payment_evidence(*), payment_disputes(*)").order("submitted_at", { ascending: false });
  if (orderId) query = query.eq("order_id", orderId);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ payments: data });
}

export async function POST(request: Request) {
  try {
    const body = paymentSchema.parse(await request.json());
    if (body.access_token) {
      const supabase = await createClient();
      const { data: payment, error } = await supabase.rpc("submit_retailer_payment_claim", {
        p_access_token: body.access_token,
        p_method: body.method,
        p_claimed_amount: body.claimed_amount,
        p_idempotency_key: body.idempotency_key,
        p_transaction_reference: body.transaction_reference || null,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ payment, duplicate: payment?.idempotency_key === body.idempotency_key }, { status: 201 });
    }
    const { supabase, response } = await requireOwner();
    if (response) return response;
    // One database call records the payment, its audit entry and the buyer notification together.
    const { data: payment, error } = await supabase.rpc("record_seller_payment", {
      p_order_id: body.order_id,
      p_method: body.method,
      p_amount: body.claimed_amount,
      p_idempotency_key: body.idempotency_key,
      p_reference: body.transaction_reference || null,
      p_paid_on: body.transfer_date || null,
      p_cheque_number: body.cheque_number || null,
      p_cheque_bank: body.cheque_bank || null,
      p_cheque_date: body.cheque_date || null,
      p_notes: body.notes || null,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ payment, duplicate_reference_flag: payment?.duplicate_reference_flag ?? false }, { status: 201 });
  } catch (caught) {
    if (caught instanceof z.ZodError) return NextResponse.json({ error: "Payment details are invalid." }, { status: 400 });
    return NextResponse.json({ error: caught instanceof Error ? caught.message : "Unable to submit payment." }, { status: 500 });
  }
}
