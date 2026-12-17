export type SchemeType = "buy_x_get_y" | "percentage" | "slab";

export type Slab = {
  minimum_quantity: number;
  maximum_quantity: number | null;
  discount_percentage: number;
};

export type Product = {
  id: string;
  sku: string;
  name: string;
  brand: string;
  category: string;
  pack_size: string;
  mrp: number;
  base_price: number;
  image_url: string | null;
  description: string | null;
  is_active: boolean;
  updated_at: string;
  schemes?: Scheme[];
};

export type Scheme = {
  id: string;
  product_id: string;
  scheme_type: SchemeType;
  minimum_quantity: number;
  free_quantity: number;
  discount_percentage: number;
  repeat_offer: boolean;
  starts_at: string;
  expires_at: string | null;
  status: "draft" | "published" | "inactive";
  stackable: boolean;
  notes: string | null;
  updated_at: string;
  scheme_slabs?: Slab[];
};

export type OrderLine = {
  product: Product;
  quantity: number;
};

export type CatalogueData = {
  products: Product[];
  isPreview: boolean;
};

export type Order = {
  id: string;
  order_number: string;
  customer_name: string;
  customer_phone: string;
  customer_business: string | null;
  delivery_address: string | null;
  notes: string | null;
  assigned_to: string | null;
  internal_notes: string | null;
  acknowledged_at: string | null;
  status: "new" | "confirmed" | "rejected" | "fulfilled";
  created_at: string;
  order_items?: Array<{
    product_name: string;
    sku: string;
    quantity: number;
    effective_price: number;
    free_quantity: number;
  }>;
};

export type PaymentMethod = "upi" | "cash" | "bank_transfer" | "credit" | "payment_on_delivery" | "cheque";
export type PaymentStatus = "awaiting_confirmation" | "verified" | "disputed" | "rejected" | "cancelled" | "reversed";

export type Payment = {
  id: string;
  order_id: string;
  method: PaymentMethod;
  status: PaymentStatus;
  submitted_by: "retailer" | "distributor";
  claimed_amount: number;
  acknowledged_amount: number | null;
  transaction_reference: string | null;
  duplicate_reference_flag: boolean;
  cheque_status: "issued" | "received" | "deposited" | "awaiting_clearance" | "cleared" | "bounced" | "cancelled" | null;
  submitted_at: string;
  acknowledged_at: string | null;
  verified_at: string | null;
  notes?: string | null;
  transfer_date?: string | null;
  cash_handed_at?: string | null;
  cheque_number?: string | null;
  cheque_bank?: string | null;
  cheque_date?: string | null;
  payment_disputes?: PaymentDispute[];
};

export type PaymentDispute = {
  id: string;
  payment_id: string;
  status: "open" | "resolved";
  reason: string;
  resolution: string | null;
  raised_at: string;
  resolved_at: string | null;
};

/** Methods a buyer or the seller can record. "credit" is set per order by the seller instead. */
export const RECORDABLE_METHODS = ["cash", "upi", "bank_transfer", "cheque"] as const;
export type RecordableMethod = (typeof RECORDABLE_METHODS)[number];

/** One row of the public.order_balances view (migration 009). */
export type OrderBalance = {
  order_id: string;
  order_number: string;
  customer_id: string | null;
  customer_name: string;
  order_status: Order["status"];
  created_at: string;
  order_total: number;
  confirmed_amount: number;
  pending_amount: number;
  disputed_amount: number;
  amount_due: number;
  credit_amount: number | null;
  credit_due_date: string | null;
  is_overdue: boolean;
};

export type Customer = {
  id: string;
  phone: string;
  name: string | null;
  business: string | null;
};
