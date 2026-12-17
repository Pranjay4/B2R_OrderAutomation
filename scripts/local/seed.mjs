// Seeds the LOCAL Supabase stack (npx supabase start) with a test owner, products and schemes.
// Never point this at the live project: it refuses any URL that is not on this computer.
//
// Usage: node scripts/local/seed.mjs
import { createClient } from "@supabase/supabase-js";
import { LOCAL } from "./local-config.mjs";

if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(LOCAL.url)) throw new Error("Refusing to seed a non-local Supabase.");

const admin = createClient(LOCAL.url, LOCAL.serviceRoleKey, { auth: { persistSession: false } });

async function ensureOwner() {
  const { data: list } = await admin.auth.admin.listUsers();
  let user = list.users.find((u) => u.email === LOCAL.owner.email);
  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({ email: LOCAL.owner.email, password: LOCAL.owner.password, email_confirm: true });
    if (error) throw error;
    user = data.user;
  }
  const { error } = await admin.from("admin_users").upsert({ user_id: user.id, role: "owner" });
  if (error) throw error;
  return user;
}

const products = [
  { sku: "RICE-10", name: "Premium Rice 10kg", brand: "Bharat Foods", category: "Staples", pack_size: "10kg", mrp: 430, base_price: 375 },
  { sku: "OIL-1L", name: "Coconut Oil 1L", brand: "Sundar Agro", category: "Cooking Oil", pack_size: "1L x 12", mrp: 520, base_price: 472 },
  { sku: "SOAP-48", name: "Herbal Soap Pack", brand: "CleanCare", category: "Home Care", pack_size: "48 bars", mrp: 360, base_price: 298 },
  { sku: "TEA-500", name: "Assam Tea 500g", brand: "Hill Leaf", category: "Beverages", pack_size: "500g", mrp: 260, base_price: 230 },
];

async function seedCatalogue() {
  const { data: rows, error } = await admin.from("products").upsert(products, { onConflict: "sku" }).select();
  if (error) throw error;
  const bySku = Object.fromEntries(rows.map((r) => [r.sku, r]));
  await admin.from("schemes").delete().in("product_id", rows.map((r) => r.id));
  const day = 86400000;
  const { data: schemes, error: schemeError } = await admin.from("schemes").insert([
    { product_id: bySku["RICE-10"].id, scheme_type: "buy_x_get_y", minimum_quantity: 10, free_quantity: 1, repeat_offer: true, status: "published", notes: "Buy 10, get 1 free (repeats)", starts_at: new Date(Date.now() - day).toISOString() },
    { product_id: bySku["OIL-1L"].id, scheme_type: "percentage", minimum_quantity: 12, discount_percentage: 8, status: "published", notes: "8% off from 12 units", starts_at: new Date(Date.now() - day).toISOString() },
    { product_id: bySku["SOAP-48"].id, scheme_type: "slab", minimum_quantity: 1, status: "published", notes: "Slab discounts", starts_at: new Date(Date.now() - day).toISOString() },
  ], { defaultToNull: false }).select();
  if (schemeError) throw schemeError;
  const slabScheme = schemes.find((s) => s.scheme_type === "slab");
  const { error: slabError } = await admin.from("scheme_slabs").insert([
    { scheme_id: slabScheme.id, minimum_quantity: 1, maximum_quantity: 9, discount_percentage: 0 },
    { scheme_id: slabScheme.id, minimum_quantity: 10, maximum_quantity: 19, discount_percentage: 8 },
    { scheme_id: slabScheme.id, minimum_quantity: 20, maximum_quantity: null, discount_percentage: 12 },
  ]);
  if (slabError) throw slabError;
  return bySku;
}

const owner = await ensureOwner();
const bySku = await seedCatalogue();
console.log(`Seeded owner ${owner.email} and ${Object.keys(bySku).length} products with 3 schemes.`);
