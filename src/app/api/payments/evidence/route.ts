import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "application/pdf"]);

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: isOwner, error: ownerError } = await supabase.rpc("is_owner");
  if (ownerError || isOwner !== true) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const formData = await request.formData();
  const paymentId = formData.get("payment_id");
  const file = formData.get("file");
  if (typeof paymentId !== "string" || !(file instanceof File)) return NextResponse.json({ error: "Payment and evidence file are required." }, { status: 400 });
  if (!ALLOWED_TYPES.has(file.type) || file.size < 1 || file.size > MAX_FILE_SIZE) {
    return NextResponse.json({ error: "Evidence must be a JPG, PNG, or PDF file up to 10 MB." }, { status: 400 });
  }
  const { data: payment, error: paymentError } = await supabase.from("payments").select("id, order_id").eq("id", paymentId).single();
  if (paymentError || !payment) return NextResponse.json({ error: "Payment not found." }, { status: 404 });
  const path = `${payment.order_id}/${payment.id}/${crypto.randomUUID()}`;
  const { error: uploadError } = await supabase.storage.from("payment-evidence").upload(path, file, { contentType: file.type, upsert: false });
  if (uploadError) return NextResponse.json({ error: uploadError.message }, { status: 400 });
  const { data: user } = await supabase.auth.getUser();
  const { data: evidence, error: evidenceError } = await supabase.from("payment_evidence").insert({
    payment_id: payment.id,
    storage_path: path,
    original_filename: file.name.slice(0, 255),
    mime_type: file.type,
    file_size: file.size,
    uploaded_by: "distributor",
    uploaded_by_user: user.user?.id,
  }).select().single();
  if (evidenceError) {
    await supabase.storage.from("payment-evidence").remove([path]);
    return NextResponse.json({ error: evidenceError.message }, { status: 400 });
  }
  await supabase.from("payment_audit_logs").insert({
    payment_id: payment.id,
    order_id: payment.order_id,
    event_type: "evidence_uploaded",
    actor_party: "distributor",
    actor_user: user.user?.id,
    details: { evidence_id: evidence.id, filename: evidence.original_filename },
  });
  return NextResponse.json({ evidence }, { status: 201 });
}
