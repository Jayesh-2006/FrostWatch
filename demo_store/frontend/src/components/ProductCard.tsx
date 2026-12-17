import React from "react";
import { Plus, Sparkles } from "lucide-react";
import { formatMoney } from "../api";
import type { Product } from "../types";

interface ProductCardProps {
  product: Product;
  adding: boolean;
  onInspect: (product: Product) => void;
  onAddToCart: (product: Product) => void;
}

export const ProductCard: React.FC<ProductCardProps> = ({
  product,
  adding,
  onInspect,
  onAddToCart,
}) => {
  const outOfStock = product.stock_available <= 0;
  const lowStock = !outOfStock && product.stock_available <= 30;

  return (
    <article className="group flex flex-col overflow-hidden rounded-xl border border-hairline bg-white transition-shadow duration-200 hover:shadow-md">
      <button
        type="button"
        onClick={() => onInspect(product)}
        className="relative aspect-square w-full overflow-hidden bg-linen text-left focus:outline-none focus:ring-2 focus:ring-spruce focus:ring-inset"
        aria-label={`Inspect ${product.name}`}
      >
        {product.image_url ? (
          <img
            src={product.image_url}
            alt={product.name}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-sm text-mutedInk">
            No image
          </div>
        )}

        {product.badge && (
          <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-spruce shadow-sm">
            <Sparkles className="h-3 w-3 text-cranberry" />
            {product.badge}
          </span>
        )}
      </button>

      <div className="flex flex-1 flex-col p-4">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-mutedInk">
            {product.category || "Winter Goods"}
          </span>
          <span
            className={`text-[11px] font-medium ${
              outOfStock
                ? "text-cranberry"
                : lowStock
                  ? "text-amber-700"
                  : "text-spruce/80"
            }`}
          >
            {outOfStock
              ? "Sold out"
              : lowStock
                ? `Only ${product.stock_available} left`
                : `${product.stock_available} in stock`}
          </span>
        </div>

        <button
          type="button"
          onClick={() => onInspect(product)}
          className="text-left focus:outline-none"
        >
          <h3 className="font-serif text-lg font-medium leading-snug text-slateInk transition-colors group-hover:text-spruce">
            {product.name}
          </h3>
        </button>

        {product.subtitle && (
          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-mutedInk">
            {product.subtitle}
          </p>
        )}

        <div className="mt-auto flex items-center justify-between gap-3 pt-4">
          <span className="text-base font-semibold tracking-tight text-slateInk">
            {formatMoney(product.price_minor, product.currency)}
          </span>

          <button
            type="button"
            disabled={outOfStock || adding}
            onClick={() => onAddToCart(product)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-spruce px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-spruceDark disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-600"
          >
            <Plus className="h-3.5 w-3.5" />
            {adding ? "Adding..." : outOfStock ? "Unavailable" : "Add to Bag"}
          </button>
        </div>
      </div>
    </article>
  );
};
