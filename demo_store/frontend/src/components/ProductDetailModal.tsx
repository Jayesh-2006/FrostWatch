import React, { useEffect, useState } from "react";
import { AlertTriangle, Check, Clock, Minus, Plus, RefreshCw, X } from "lucide-react";
import { ApiClientError, fetchProductDetail, formatMoney } from "../api";
import type { Product } from "../types";

interface ProductDetailModalProps {
  productId: string | null;
  initialProduct?: Product | null;
  onClose: () => void;
  onAddToCart: (product: Product, quantity: number) => Promise<void>;
}

export const ProductDetailModal: React.FC<ProductDetailModalProps> = ({
  productId,
  initialProduct,
  onClose,
  onAddToCart,
}) => {
  const [product, setProduct] = useState<Product | null>(initialProduct ?? null);
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const [cacheAge, setCacheAge] = useState<number | null>(null);
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [adding, setAdding] = useState(false);

  const loadDetail = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchProductDetail(id);
      setProduct(res.product);
      setStale(res.stale);
      setCacheAge(res.cache_age_seconds);
      setQuantity(1);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ message: err.message, requestId: err.requestId });
      } else {
        setError({ message: "Unable to load product details." });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!productId) {
      setProduct(null);
      return;
    }
    setProduct(initialProduct ?? null);
    void loadDetail(productId);
  }, [productId]);

  if (!productId) return null;

  const active = product;
  const maxSelectable = active ? Math.max(1, Math.min(20, active.stock_available)) : 1;
  const outOfStock = active ? active.stock_available <= 0 : false;

  const handleAdd = async () => {
    if (!active) return;
    setAdding(true);
    try {
      await onAddToCart(active, quantity);
      onClose();
    } finally {
      setAdding(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slateInk/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Product details"
      onClick={onClose}
    >
      <div
        className="relative max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-hairline bg-snow shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 z-10 rounded-full border border-hairline bg-white/95 p-2 text-slateInk transition-colors hover:bg-linen"
          aria-label="Close product details"
        >
          <X className="h-4 w-4" />
        </button>

        {error && !active ? (
          <div className="p-8 text-center">
            <AlertTriangle className="mx-auto h-8 w-8 text-cranberry" />
            <h3 className="mt-3 font-serif text-xl text-slateInk">Product temporarily unavailable</h3>
            <p className="mt-1 text-sm text-mutedInk">{error.message}</p>
            {error.requestId && (
              <p className="mt-2 font-mono text-xs text-mutedInk">Request ID: {error.requestId}</p>
            )}
            <button
              type="button"
              onClick={() => loadDetail(productId)}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-spruce px-4 py-2 text-sm font-semibold text-white hover:bg-spruceDark"
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
          </div>
        ) : active ? (
          <div className="grid grid-cols-1 md:grid-cols-2">
            <div className="aspect-square bg-linen">
              {active.image_url && (
                <img
                  src={active.image_url}
                  alt={active.name}
                  className="h-full w-full object-cover"
                />
              )}
            </div>

            <div className="flex flex-col p-6 sm:p-8">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-mutedInk">
                  {active.category || "Winter Goods"}
                </span>
                {active.badge && (
                  <span className="rounded-full bg-linen px-2.5 py-0.5 text-[11px] font-semibold text-spruce">
                    {active.badge}
                  </span>
                )}
              </div>

              <h2 className="mt-2 font-serif text-2xl font-medium text-slateInk sm:text-3xl">
                {active.name}
              </h2>
              {active.subtitle && (
                <p className="mt-1 text-sm text-mutedInk">{active.subtitle}</p>
              )}

              <div className="mt-4 flex items-baseline justify-between border-y border-hairline py-3">
                <span className="text-2xl font-semibold text-slateInk">
                  {formatMoney(active.price_minor, active.currency)}
                </span>
                <span
                  className={`text-xs font-semibold ${
                    outOfStock ? "text-cranberry" : "text-spruce"
                  }`}
                >
                  {outOfStock
                    ? "Currently out of stock"
                    : `${active.stock_available} available`}
                </span>
              </div>

              {loading && (
                <div className="mt-3 flex items-center gap-2 text-xs text-mutedInk">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Verifying latest catalog view...
                </div>
              )}

              {stale && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Cached snapshot shown ({cacheAge !== null ? `${Math.round(cacheAge)}s old` : "cached"}).
                    Final inventory is verified live at checkout.
                  </span>
                </div>
              )}

              {error && (
                <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-cranberry">
                  {error.message}
                  {error.requestId ? ` (${error.requestId})` : ""}
                </div>
              )}

              <p className="mt-4 text-sm leading-relaxed text-slateInk/90">
                {active.description}
              </p>

              {active.highlights && active.highlights.length > 0 && (
                <ul className="mt-4 space-y-1.5 text-xs text-mutedInk">
                  {active.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-spruce" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-auto pt-6">
                <div className="flex items-center gap-3">
                  <div className="inline-flex items-center rounded-lg border border-hairline bg-white">
                    <button
                      type="button"
                      disabled={quantity <= 1 || outOfStock}
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      className="p-2.5 text-slateInk hover:bg-linen disabled:opacity-40"
                      aria-label="Decrease quantity"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[2.25rem] text-center text-sm font-semibold">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      disabled={quantity >= maxSelectable || outOfStock}
                      onClick={() => setQuantity((q) => Math.min(maxSelectable, q + 1))}
                      className="p-2.5 text-slateInk hover:bg-linen disabled:opacity-40"
                      aria-label="Increase quantity"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={outOfStock || adding}
                    onClick={handleAdd}
                    className="flex-1 rounded-lg bg-spruce px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-spruceDark disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-600"
                  >
                    {adding
                      ? "Adding to Bag..."
                      : outOfStock
                        ? "Out of Stock"
                        : `Add to Bag — ${formatMoney(active.price_minor * quantity, active.currency)}`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2">
            <div className="aspect-square animate-pulse bg-linen" />
            <div className="space-y-4 p-8">
              <div className="h-4 w-24 animate-pulse rounded bg-linen" />
              <div className="h-8 w-3/4 animate-pulse rounded bg-linen" />
              <div className="h-24 w-full animate-pulse rounded bg-linen" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
