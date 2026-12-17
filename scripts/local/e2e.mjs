// End-to-end test of the order + payment ledger against the LOCAL Supabase stack, through the
// real Auth service (phone OTP for buyers, email/password for the owner) and PostgREST, exactly
// as the browser does. Run after `npx supabase start` and `node scripts/local/seed.mjs`.
//
// Usage: node scripts/local/e2e.mjs
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { LOCAL } from "./local-config.mjs";

if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(LOCAL.url)) throw new Error("Refusing to test a non-local Supabase.");

let passed = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  if (condition) { passed++; console.log(`  ok  ${label}`); }
  else { failures.push(label); console.log(`  FAIL ${label} ${detail}`); }
};
const eq = (label, got, want) => ok(label, Number(got) === Number(want) || got === want, `(got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
const rejects = async (label, promise, pattern) => {
  const { error } = await promise;
  ok(label, error && new RegExp(pattern, "i").test(error.message), error ? `(got "${error.message}")` : "(no error)");
};
const client = () => createClient(LOCAL.url, LOCAL.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });

async function buyerSession(index) {
  const { phone, code } = LOCAL.buyers[index];
  const supabase = client();
  const { error: sendError } = await supabase.auth.signInWithOtp({ phone });
  if (sendError) throw new Error(`OTP send failed: ${sendError.message}`);
  const { error } = await supabase.auth.verifyOtp({ phone, token: code, type: "sms" });
  if (error) throw new Error(`OTP verify failed: ${error.message}`);
  return supabase;
}
async function ownerSession() {
  const supabase = client();
  const { error } = await supabase.auth.signInWithPassword({ email: LOCAL.owner.email, password: LOCAL.owner.password });
  if (error) throw new Error(`Owner login failed: ${error.message}`);
  return supabase;
}
const balanceOf = async (supabase, orderId) => (await supabase.from("order_balances").select("*").eq("order_id", orderId).single()).data;

const anon = client();
const { data: products, error: productError } = await anon.from("products").select("id, sku, base_price, schemes(*, scheme_slabs(*))").eq("is_active", true);
if (productError) throw productError;
const sku = Object.fromEntries(products.map((p) => [p.sku, p]));

console.log("\n1. Buyer signs in with phone OTP and sets up profile");
const buyer = await buyerSession(0);
const { data: customerId } = await buyer.rpc("ensure_customer");
ok("verified phone gets a customer profile", Boolean(customerId));
const { data: profile, error: profileError } = await buyer.rpc("save_my_customer_profile", { p_name: "Test Buyer One", p_business: "One Stores" });
ok("buyer saves name and shop", !profileError && profile?.name === "Test Buyer One", profileError?.message);
const { data: isOwnerBuyer } = await buyer.rpc("is_owner");
ok("buyer is not owner", isOwnerBuyer === false);

console.log("\n2. Buyer places an order (all three scheme types)");
// Rice: 20 x 375, buy-10-get-1 repeating -> 2 free, pays 7500
// Oil: 12 x 472 at 8% -> 434.24 x 12 = 5210.88
// Soap: 15 x 298 at slab 8% -> 274.16 x 15 = 4112.40
const expectedTotal = 7500 + 5210.88 + 4112.4;
const orderKey = `e2e-${randomUUID()}`;
const { data: placed, error: orderError } = await buyer.rpc("submit_order_request", {
  p_customer_name: "Test Buyer One", p_customer_phone: "+91 99999 00001", p_customer_business: "One Stores",
  p_delivery_address: "Shop 4, Market Road", p_notes: "", p_idempotency_key: orderKey,
  p_lines: [{ product_id: sku["RICE-10"].id, quantity: 20 }, { product_id: sku["OIL-1L"].id, quantity: 12 }, { product_id: sku["SOAP-48"].id, quantity: 15 }],
});
ok("order submitted", !orderError, orderError?.message);
const orderId = placed?.[0]?.order_id;
const { data: retry } = await buyer.rpc("submit_order_request", {
  p_customer_name: "Test Buyer One", p_customer_phone: "+91 99999 00001", p_customer_business: "", p_delivery_address: "", p_notes: "",
  p_idempotency_key: orderKey, p_lines: [{ product_id: sku["RICE-10"].id, quantity: 1 }],
});
eq("resubmitting the same order returns the same order (no duplicate)", retry?.[0]?.order_id, orderId);
const { data: items } = await buyer.from("order_items").select("sku, quantity, effective_price, free_quantity").eq("order_id", orderId);
const item = (s) => items?.find((i) => i.sku === s);
eq("rice free units (buy 10 get 1, x2)", item("RICE-10")?.free_quantity, 2);
eq("oil price after 8% off", item("OIL-1L")?.effective_price, 434.24);
eq("soap price at 8% slab", item("SOAP-48")?.effective_price, 274.16);
let balance = await balanceOf(buyer, orderId);
eq("order total", balance?.order_total, expectedTotal);
eq("amount due starts at total", balance?.amount_due, expectedTotal);
ok("order linked to buyer", balance?.customer_id === customerId);

console.log("\n3. Privacy: other buyer and anonymous visitors");
const buyer2 = await buyerSession(1);
await buyer2.rpc("ensure_customer");
eq("second buyer sees none of buyer one's orders", (await buyer2.from("order_balances").select("order_id").eq("order_id", orderId)).data?.length, 0);
eq("second buyer sees none of buyer one's payments", (await buyer2.from("payments").select("id").eq("order_id", orderId)).data?.length, 0);
await rejects("second buyer cannot pay on buyer one's order", buyer2.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 10, p_idempotency_key: randomUUID() }), "your own orders");
eq("anonymous visitor sees no orders", (await anon.from("orders").select("id")).data?.length, 0);
await rejects("anonymous visitor cannot read balances", anon.from("order_balances").select("*"), "permission denied");
await rejects("anonymous visitor cannot record payments", anon.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 10, p_idempotency_key: randomUUID() }), "permission denied");
await rejects("buyer cannot call seller functions", buyer.rpc("record_seller_payment", { p_order_id: orderId, p_method: "cash", p_amount: 10, p_idempotency_key: randomUUID() }), "Only the seller");
await rejects("buyer cannot insert a verified payment directly", buyer.from("payments").insert({ order_id: orderId, method: "cash", submitted_by: "retailer", claimed_amount: 1, idempotency_key: randomUUID(), status: "verified" }), "row-level security");
const { data: hacked } = await buyer.from("orders").update({ status: "fulfilled" }).eq("id", orderId).select();
eq("buyer cannot change order status", hacked?.length ?? 0, 0);

console.log("\n4. Buyer records payments");
const cashKey = randomUUID();
const { data: cash, error: cashError } = await buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 5000, p_idempotency_key: cashKey, p_paid_on: new Date().toISOString().slice(0, 10), p_notes: "Given to driver" });
ok("cash claim recorded as waiting", !cashError && cash?.status === "awaiting_confirmation", cashError?.message);
await buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 5000, p_idempotency_key: cashKey });
eq("double-submit creates one payment", (await buyer.from("payments").select("id").eq("order_id", orderId)).data?.length, 1);
balance = await balanceOf(buyer, orderId);
eq("waiting amount shown", balance.pending_amount, 5000);
eq("amount due unchanged until confirmed", balance.amount_due, expectedTotal);
await rejects("UPI needs a reference", buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "upi", p_amount: 100, p_idempotency_key: randomUUID() }), "reference");
await rejects("cannot claim more than still due", buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: expectedTotal, p_idempotency_key: randomUUID() }), "more than the amount still due");
await rejects("future dates rejected", buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 1, p_idempotency_key: randomUUID(), p_paid_on: "2099-01-01" }), "future");
// Regression: India is 5½ hours ahead of the UTC database. "Today in India" must be accepted.
const indiaToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const indiaTomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000));
const { data: serverToday } = await buyer.rpc("business_today");
eq("database uses India's date", serverToday, indiaToday);
const { data: todayCash, error: todayError } = await buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 1, p_idempotency_key: randomUUID(), p_paid_on: indiaToday });
ok("payment dated today (India) accepted", !todayError, todayError?.message);
if (todayCash) await buyer.rpc("cancel_my_payment", { p_payment_id: todayCash.id });
await rejects("payment dated tomorrow (India) rejected", buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 1, p_idempotency_key: randomUUID(), p_paid_on: indiaTomorrow }), "future");
const { data: upi } = await buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "upi", p_amount: 3000, p_idempotency_key: randomUUID(), p_reference: "UTR-E2E-001" });
const { data: cheque } = await buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cheque", p_amount: 4000, p_idempotency_key: randomUUID(), p_cheque_number: "000777", p_cheque_bank: "SBI", p_cheque_date: new Date().toISOString().slice(0, 10) });
ok("cheque claim starts as issued", cheque?.cheque_status === "issued");
const { data: mistake } = await buyer.rpc("record_buyer_payment", { p_order_id: orderId, p_method: "cash", p_amount: 1, p_idempotency_key: randomUUID() });
const { data: withdrawn } = await buyer.rpc("cancel_my_payment", { p_payment_id: mistake.id });
ok("buyer withdraws a mistaken claim", withdrawn?.status === "cancelled");

console.log("\n5. Seller confirms, disputes, tracks cheques, records and gives credit");
const owner = await ownerSession();
const { data: isOwner } = await owner.rpc("is_owner");
ok("owner login is recognised as owner", isOwner === true);
ok("owner sees the buyer's order", Boolean(await balanceOf(owner, orderId)));
const { data: verified, error: verifyError } = await owner.rpc("verify_payment", { p_payment_id: cash.id, p_acknowledged_amount: 5000 });
ok("owner confirms cash", verified?.status === "verified", verifyError?.message);
await rejects("cheque cannot be confirmed before it clears", owner.rpc("verify_payment", { p_payment_id: cheque.id, p_acknowledged_amount: 4000 }), "cleared");
for (const status of ["received", "deposited", "cleared"]) await owner.rpc("update_cheque_status", { p_payment_id: cheque.id, p_status: status });
const { data: chequeOk } = await owner.rpc("verify_payment", { p_payment_id: cheque.id, p_acknowledged_amount: 4000 });
ok("cleared cheque confirmed", chequeOk?.status === "verified");
const { data: disputed } = await owner.rpc("dispute_payment", { p_payment_id: upi.id, p_reason: "Only 2500 arrived in the bank", p_amount_received: 2500 });
ok("owner disputes UPI amount", disputed?.status === "disputed");
const { data: settled } = await owner.rpc("resolve_payment_dispute", { p_payment_id: upi.id, p_final_amount: 2500, p_resolution: "Buyer agreed 2500 was sent" });
ok("dispute settled at 2500", settled?.status === "verified" && Number(settled.acknowledged_amount) === 2500);
balance = await balanceOf(owner, orderId);
const dueAfter = Math.round((expectedTotal - 5000 - 4000 - 2500) * 100) / 100;
eq("amount due after confirmations", balance.amount_due, dueAfter);
const { data: sellerCash, error: sellerError } = await owner.rpc("record_seller_payment", { p_order_id: orderId, p_method: "cash", p_amount: 1000, p_idempotency_key: randomUUID(), p_notes: "Collected at shop" });
ok("seller-recorded cash counts immediately", sellerCash?.status === "verified", sellerError?.message);
const due = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 15 * 86400000));
const { data: credit, error: creditError } = await owner.rpc("set_order_credit", { p_order_id: orderId, p_due_date: due, p_notes: "15-day credit" });
ok("owner gives credit", !creditError && credit?.due_date === due, creditError?.message);
await rejects("credit due date in the past rejected", owner.rpc("set_order_credit", { p_order_id: orderId, p_due_date: "2020-01-01" }), "today or later");

// A second order to check a bounced cheque never counts.
const { data: order2 } = await buyer.rpc("submit_order_request", { p_customer_name: "Test Buyer One", p_customer_phone: "+919999900001", p_customer_business: "", p_delivery_address: "", p_notes: "", p_idempotency_key: `e2e-${randomUUID()}`, p_lines: [{ product_id: sku["TEA-500"].id, quantity: 4 }] });
const order2Id = order2[0].order_id;
const { data: badCheque } = await buyer.rpc("record_buyer_payment", { p_order_id: order2Id, p_method: "cheque", p_amount: 920, p_idempotency_key: randomUUID(), p_cheque_number: "000888", p_cheque_bank: "HDFC", p_cheque_date: new Date().toISOString().slice(0, 10) });
const { data: bounced } = await owner.rpc("update_cheque_status", { p_payment_id: badCheque.id, p_status: "bounced" });
ok("bounced cheque is reversed", bounced?.status === "reversed");
eq("bounced cheque does not reduce what is owed", (await balanceOf(buyer, order2Id)).amount_due, 920);

console.log("\n6. Buyer sees the final picture");
balance = await balanceOf(buyer, orderId);
eq("buyer sees amount due", balance.amount_due, Math.round((dueAfter - 1000) * 100) / 100);
eq("buyer sees confirmed total", balance.confirmed_amount, 12500);
ok("buyer sees credit due date", balance.credit_due_date === due && balance.is_overdue === false);
const { data: disputes } = await buyer.from("payment_disputes").select("reason, resolution");
ok("buyer sees seller's dispute reason and settlement", disputes?.some((d) => d.reason.includes("2500") && d.resolution));
const { data: notes } = await buyer.from("payment_notifications").select("event_type");
ok("buyer gets notifications (confirmed, disputed, credit, bounced)", ["payment_verified", "payment_disputed", "credit_given", "cheque_bounced"].every((e) => notes?.some((n) => n.event_type === e)));
const { data: history } = await buyer.from("payment_audit_logs").select("event_type").eq("order_id", orderId);
ok("full payment history kept", (history?.length ?? 0) >= 10, `(got ${history?.length})`);

console.log("\n7. Anonymous order with secret link still works");
const anonKey = `e2e-${randomUUID()}`;
const { data: anonOrder, error: anonError } = await anon.rpc("submit_order_request", { p_customer_name: "Walk In", p_customer_phone: "9800000009", p_customer_business: "", p_delivery_address: "", p_notes: "", p_idempotency_key: anonKey, p_lines: [{ product_id: sku["TEA-500"].id, quantity: 1 }] });
ok("anonymous order submitted", !anonError, anonError?.message);
const { data: token, error: tokenError } = await anon.rpc("issue_order_access_token", { p_order_id: anonOrder[0].order_id, p_idempotency_key: anonKey });
ok("access token issued (pgcrypto found)", !tokenError && token?.length === 64, tokenError?.message);
const { data: anonClaim, error: claimError } = await anon.rpc("submit_retailer_payment_claim", { p_access_token: token, p_method: "cash", p_claimed_amount: 100, p_idempotency_key: randomUUID() });
ok("anonymous claim via secret link", anonClaim?.status === "awaiting_confirmation", claimError?.message);

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log("Failed:\n - " + failures.join("\n - ")); process.exit(1); }
