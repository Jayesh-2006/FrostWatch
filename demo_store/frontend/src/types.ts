export interface Product {
  id: string;
  name: string;
  subtitle?: string;
  category?: string;
  price_minor: number;
  currency: string;
  description: string;
  badge?: string | null;
  image_url?: string;
  highlights?: string[];
  stock_available: number;
  updated_at?: string;
}

export interface CatalogResponse {
  products: Product[];
  stale: boolean;
  cache_age_seconds: number | null;
}

export interface ProductDetailResponse {
  product: Product;
  stale: boolean;
  cache_age_seconds: number | null;
}

export interface DemoUser {
  id: string;
  username: string;
  display_name: string;
}

export interface LoginResponse {
  token: string;
  token_type: string;
  expires_at: string;
  user: DemoUser;
}

export interface CartItem {
  product_id: string;
  name: string;
  price_minor: number;
  currency: string;
  quantity: number;
  line_total_minor: number;
  stock_available: number;
  image_url?: string;
}

export interface CartSummary {
  session_id: string;
  items: CartItem[];
  item_count: number;
  subtotal_minor: number;
  currency: string;
}

export interface CartResponse {
  cart: CartSummary;
  message?: string;
  stale?: boolean;
  cache_age_seconds?: number | null;
}

export interface OrderLineItem {
  product_id: string;
  name: string;
  quantity: number;
  unit_price_minor: number;
  line_total_minor: number;
  currency: string;
}

export interface OrderConfirmation {
  order_id: string;
  status: string;
  simulated: boolean;
  items: OrderLineItem[];
  subtotal_minor: number;
  currency: string;
  created_at: string;
}

export interface CheckoutResponse {
  order: OrderConfirmation;
  request_id: string;
}

export interface HealthResponse {
  ok: boolean;
  workload_id?: string;
  degraded_mode?: boolean;
}

export interface ApiErrorPayload {
  error: string;
  message: string;
  request_id: string;
}
