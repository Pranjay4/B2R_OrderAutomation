import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const disputeSchema = z.object({
  payment_id: z.string().uuid(),
  reason: z.string().trim().min(3).max(2000),
  amount_received: z.number().min(0).max(100000000).optional(),
});

// The dispute_payment database function checks the caller is the owner and writes the
// dispute, payment status, audit entry and buyer notification in one transaction.
export async function POST(request: Request) {
  try {
    const body = disputeSchema.parse(await request.json());
    const supabase = await createClient();
    const { data: payment, error } = await supabase.rpc("dispute_payment", {
      p_payment_id: body.payment_id,
      p_reason: body.reason,
      p_amount_received: body.amount_received ?? null,
    });
    if (error) {
      const status = error.code === "42501" ? 401 : error.code === "P0002" ? 404 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }
    return NextResponse.json({ payment }, { status: 201 });
  } catch (caught) {
    if (caught instanceof z.ZodError) return NextResponse.json({ error: "Dispute details are invalid." }, { status: 400 });
    return NextResponse.json({ error: caught instanceof Error ? caught.message : "Unable to create dispute." }, { status: 500 });
  }
}
