import type {
  ApiErrorPayload,
  CartResponse,
  CatalogResponse,
  CheckoutResponse,
  HealthResponse,
  LoginResponse,
  ProductDetailResponse,
} from "./types";

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL;
export const API_BASE_URL = (
  rawBaseUrl !== undefined ? String(rawBaseUrl) : "http://127.0.0.1:8000"
).replace(/\/+$/, "");

export class ApiClientError extends Error {
  status: number;
  code: string;
  requestId: string;

  constructor(status: number, code: string, message: string, requestId: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

function generateRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ui-${crypto.randomUUID()}`;
  }
  return `ui-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<{ data: T; requestId: string }> {
  const { token, headers: customHeaders, ...fetchOptions } = options;
  const requestId = generateRequestId();

  const headers: Record<string, string> = {
    "X-Request-Id": requestId,
    ...(customHeaders as Record<string, string> | undefined),
  };

  if (fetchOptions.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...fetchOptions,
      headers,
    });
  } catch {
    throw new ApiClientError(
      0,
      "network_error",
      "Unable to reach Frosty Finds backend API. Verify the server is running and CORS is allowed.",
      requestId
    );
  }

  const echoedId = response.headers.get("X-Request-Id") || requestId;
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const errPayload = (payload && typeof payload === "object" ? payload : {}) as Partial<ApiErrorPayload>;
    throw new ApiClientError(
      response.status,
      errPayload.error || "request_failed",
      errPayload.message || `Request failed with status ${response.status}`,
      errPayload.request_id || echoedId
    );
  }

  return { data: payload as T, requestId: echoedId };
}

export function formatMoney(amountMinor: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(amountMinor / 100);
}

export async function fetchHealth(): Promise<HealthResponse> {
  const { data } = await requestJson<HealthResponse>("/health");
  return data;
}

export async function fetchCatalog(params?: {
  category?: string;
  q?: string;
}): Promise<CatalogResponse> {
  const search = new URLSearchParams();
  if (params?.category && params.category !== "All") {
    search.set("category", params.category);
  }
  if (params?.q && params.q.trim()) {
    search.set("q", params.q.trim());
  }
  const suffix = search.toString() ? `?${search.toString()}` : "";
  const { data } = await requestJson<CatalogResponse>(`/products${suffix}`);
  return data;
}

export async function fetchProductDetail(productId: string): Promise<ProductDetailResponse> {
  const { data } = await requestJson<ProductDetailResponse>(
    `/products/${encodeURIComponent(productId)}`
  );
  return data;
}

export async function loginCustomer(
  username: string,
  password: string
): Promise<LoginResponse> {
  const { data } = await requestJson<LoginResponse>("/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  return data;
}

export async function fetchCart(token: string): Promise<CartResponse> {
  const { data } = await requestJson<CartResponse>("/cart", {
    method: "GET",
    token,
  });
  return data;
}

export async function updateCartItem(
  token: string,
  productId: string,
  quantity: number,
  mode: "add" | "set" = "add"
): Promise<CartResponse> {
  const { data } = await requestJson<CartResponse>("/cart", {
    method: "POST",
    token,
    body: JSON.stringify({ product_id: productId, quantity, mode }),
  });
  return data;
}

export async function removeCartItem(
  token: string,
  productId: string
): Promise<CartResponse> {
  const { data } = await requestJson<CartResponse>(
    `/cart/${encodeURIComponent(productId)}`,
    {
      method: "DELETE",
      token,
    }
  );
  return data;
}

export async function submitCheckout(token: string): Promise<CheckoutResponse> {
  const { data } = await requestJson<CheckoutResponse>("/checkout", {
    method: "POST",
    token,
    body: JSON.stringify({}),
  });
  return data;
}
