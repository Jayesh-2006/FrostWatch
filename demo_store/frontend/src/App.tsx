import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Clock,
  LogOut,
  RefreshCw,
  Search,
  ShoppingBag,
  Snowflake,
  User,
  X,
} from "lucide-react";
import {
  ApiClientError,
  fetchCart,
  fetchCatalog,
  fetchHealth,
  removeCartItem,
  submitCheckout,
  updateCartItem,
} from "./api";
import { CartDrawer } from "./components/CartDrawer";
import { LoginModal } from "./components/LoginModal";
import { ProductCard } from "./components/ProductCard";
import { ProductDetailModal } from "./components/ProductDetailModal";
import type {
  CartSummary,
  DemoUser,
  LoginResponse,
  OrderConfirmation,
  Product,
} from "./types";

const CATEGORIES = ["All", "Knitwear", "Outerwear", "Home & Hearth", "Festive Gifts"] as const;
const AUTH_STORAGE_KEY = "frosty_finds_auth_v1";

interface StoredAuth {
  token: string;
  user: DemoUser;
}

function loadStoredAuth(): StoredAuth | null {
  try {
    const raw = sessionStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredAuth;
    if (parsed?.token && parsed?.user?.username) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export const App: React.FC = () => {
  const [products, setProducts] = useState<Product[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [loadingSlowSeconds, setLoadingSlowSeconds] = useState(0);
  const [catalogStale, setCatalogStale] = useState(false);
  const [cacheAgeSeconds, setCacheAgeSeconds] = useState<number | null>(null);
  const [catalogError, setCatalogError] = useState<{
    message: string;
    requestId?: string;
  } | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<"featured" | "price-asc" | "price-desc">("featured");

  const [auth, setAuth] = useState<StoredAuth | null>(() => loadStoredAuth());
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [pendingAdd, setPendingAdd] = useState<{ product: Product; quantity: number } | null>(null);

  const [cart, setCart] = useState<CartSummary | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [addingProductId, setAddingProductId] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<{
    message: string;
    code?: string;
    requestId?: string;
  } | null>(null);
  const [lastOrder, setLastOrder] = useState<{
    order: OrderConfirmation;
    requestId: string;
  } | null>(null);

  const [inspectingProduct, setInspectingProduct] = useState<Product | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [healthOk, setHealthOk] = useState<boolean | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    setLoadingSlowSeconds(0);
    const start = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - start) / 1000);
      if (elapsed >= 1) {
        setLoadingSlowSeconds(elapsed);
      }
    }, 350);

    try {
      const data = await fetchCatalog();
      setProducts(data.products);
      setCatalogStale(data.stale);
      setCacheAgeSeconds(data.cache_age_seconds);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setCatalogError({ message: err.message, requestId: err.requestId });
      } else {
        setCatalogError({ message: "Unable to load catalog." });
      }
    } finally {
      window.clearInterval(timer);
      setCatalogLoading(false);
      setLoadingSlowSeconds(0);
    }
  }, []);

  const refreshCart = useCallback(async (token: string) => {
    setCartLoading(true);
    try {
      const res = await fetchCart(token);
      setCart(res.cart);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
        setAuth(null);
        setCart(null);
      }
    } finally {
      setCartLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
    void fetchHealth()
      .then((h) => setHealthOk(h.ok))
      .catch(() => setHealthOk(false));
  }, [loadCatalog]);

  useEffect(() => {
    if (auth?.token) {
      void refreshCart(auth.token);
    } else {
      setCart(null);
    }
  }, [auth?.token, refreshCart]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = products.filter((item) => {
      if (
        selectedCategory !== "All" &&
        (item.category || "").toLowerCase() !== selectedCategory.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.subtitle || "").toLowerCase().includes(q) ||
        (item.category || "").toLowerCase().includes(q)
      );
    });

    if (sortBy === "price-asc") {
      return [...list].sort((a, b) => a.price_minor - b.price_minor);
    }
    if (sortBy === "price-desc") {
      return [...list].sort((a, b) => b.price_minor - a.price_minor);
    }
    return list;
  }, [products, searchQuery, selectedCategory, sortBy]);

  const handleAddToCart = async (product: Product, quantity = 1) => {
    if (!auth?.token) {
      setPendingAdd({ product, quantity });
      setLoginNotice(`Sign in to add "${product.name}" to your bag.`);
      setLoginOpen(true);
      return;
    }

    setAddingProductId(product.id);
    setLastOrder(null);
    setCheckoutError(null);
    try {
      const res = await updateCartItem(auth.token, product.id, quantity, "add");
      setCart(res.cart);
      showToast(`Added ${quantity} × ${product.name} to bag`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          sessionStorage.removeItem(AUTH_STORAGE_KEY);
          setAuth(null);
          setPendingAdd({ product, quantity });
          setLoginNotice("Your session expired. Sign in again to continue.");
          setLoginOpen(true);
          return;
        }
        showToast(err.message);
      } else {
        showToast("Could not update bag.");
      }
    } finally {
      setAddingProductId(null);
    }
  };

  const handleLoginSuccess = async (res: LoginResponse) => {
    const nextAuth: StoredAuth = { token: res.token, user: res.user };
    sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(nextAuth));
    setAuth(nextAuth);
    setLoginOpen(false);
    setLoginNotice(null);
    showToast(`Signed in as ${res.user.display_name}`);

    if (pendingAdd) {
      const toAdd = pendingAdd;
      setPendingAdd(null);
      try {
        const updated = await updateCartItem(res.token, toAdd.product.id, toAdd.quantity, "add");
        setCart(updated.cart);
        showToast(`Added ${toAdd.product.name} to your bag`);
      } catch (err) {
        if (err instanceof ApiClientError) {
          showToast(err.message);
        }
      }
    }
  };

  const handleSignOut = () => {
    sessionStorage.removeItem(AUTH_STORAGE_KEY);
    setAuth(null);
    setCart(null);
    setLastOrder(null);
    setCheckoutError(null);
    showToast("Signed out");
  };

  const handleCartQty = async (productId: string, quantity: number) => {
    if (!auth?.token) return;
    try {
      const res =
        quantity <= 0
          ? await removeCartItem(auth.token, productId)
          : await updateCartItem(auth.token, productId, quantity, "set");
      setCart(res.cart);
      setCheckoutError(null);
    } catch (err) {
      if (err instanceof ApiClientError) {
        showToast(err.message);
      }
    }
  };

  const handleCartRemove = async (productId: string) => {
    if (!auth?.token) return;
    try {
      const res = await removeCartItem(auth.token, productId);
      setCart(res.cart);
      setCheckoutError(null);
    } catch (err) {
      if (err instanceof ApiClientError) {
        showToast(err.message);
      }
    }
  };

  const handleCheckout = async () => {
    if (!auth?.token) return;
    setCheckoutError(null);
    try {
      const res = await submitCheckout(auth.token);
      setLastOrder({ order: res.order, requestId: res.request_id });
      setCart({
        session_id: cart?.session_id || "",
        items: [],
        item_count: 0,
        subtotal_minor: 0,
        currency: res.order.currency,
      });
      void loadCatalog();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setCheckoutError({
          message: err.message,
          code: err.code,
          requestId: err.requestId,
        });
      } else {
        setCheckoutError({ message: "Simulated checkout failed unexpectedly." });
      }
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-snow text-slateInk">
      {/* Top Festive Dispatch Strip */}
      <div className="bg-spruce px-4 py-2 text-center text-xs font-medium tracking-wide text-snow/95">
        <span>Winter Solstice Collection · Complimentary gift wrapping on orders over $75</span>
        {catalogStale && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-300/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
            Cached Catalog Mode
          </span>
        )}
      </div>

      {/* Main Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-snow/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
          <a
            href="#top"
            className="flex items-center gap-2.5 text-spruce focus:outline-none"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-spruce text-snow">
              <Snowflake className="h-5 w-5" />
            </span>
            <div>
              <span className="block font-serif text-xl font-semibold leading-none tracking-tight text-slateInk">
                Frosty Finds
              </span>
              <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-mutedInk">
                Winter Woollens & Hearth
              </span>
            </div>
          </a>

          <div className="order-3 w-full md:order-2 md:max-w-sm lg:max-w-md">
            <label className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-mutedInk" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search scarves, knitwear, candles..."
                className="w-full rounded-lg border border-hairline bg-white py-2 pl-9 pr-8 text-sm text-slateInk placeholder:text-stone-400 focus:border-spruce focus:outline-none focus:ring-1 focus:ring-spruce"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-mutedInk hover:text-slateInk"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </label>
          </div>

          <div className="order-2 flex items-center gap-2.5 md:order-3">
            {auth ? (
              <div className="flex items-center gap-2 rounded-lg border border-hairline bg-white px-3 py-1.5 text-xs">
                <User className="h-3.5 w-3.5 text-spruce" />
                <span className="hidden font-semibold text-slateInk sm:inline">
                  {auth.user.display_name}
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="ml-1 inline-flex items-center gap-1 text-mutedInk hover:text-cranberry"
                  title="Sign out"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="sr-only sm:not-sr-only">Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setLoginNotice(null);
                  setLoginOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-white px-3.5 py-2 text-xs font-semibold text-slateInk transition-colors hover:border-spruce hover:text-spruce"
              >
                <User className="h-3.5 w-3.5" />
                Sign In
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setCheckoutError(null);
                setCartOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-spruce px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-spruceDark"
            >
              <ShoppingBag className="h-4 w-4" />
              <span>Bag</span>
              <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-white/20 px-1.5 py-0.5 text-[11px] font-bold">
                {cart?.item_count ?? 0}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Degraded Mode / Error State Banners */}
      {catalogStale && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-amber-950">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 text-xs sm:px-6 lg:px-8">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>High winter demand — degraded catalog mode active.</strong> Displaying cached catalog snapshot
                {cacheAgeSeconds !== null ? ` (${Math.round(cacheAgeSeconds)}s old)` : ""}. Authoritative inventory is verified live when checking out.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadCatalog()}
              className="shrink-0 font-semibold underline hover:text-amber-800"
            >
              Refresh
            </button>
          </div>
        </div>
      )}

      {catalogError && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-3 text-cranberry">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 text-xs sm:px-6 lg:px-8">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">Store catalog temporarily unavailable</p>
                <p className="text-red-800/90">
                  {catalogError.message}
                  {catalogError.requestId ? ` · Request ID: ${catalogError.requestId}` : ""}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadCatalog()}
              className="inline-flex items-center gap-1.5 rounded-md bg-cranberry px-3 py-1.5 font-semibold text-white hover:bg-red-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Catalog
            </button>
          </div>
        </div>
      )}

      <main id="top" className="flex-1">
        {/* Editorial Hero */}
        <section className="border-b border-hairline bg-linen/60">
          <div className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-8 px-4 py-8 sm:px-6 md:grid-cols-12 md:py-12 lg:px-8">
            <div className="md:col-span-6 lg:col-span-5">
              <span className="inline-block rounded-full border border-hairline bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-spruce">
                Festive Seasonal Release
              </span>
              <h1 className="mt-4 font-serif text-3xl font-medium leading-[1.12] tracking-tight text-slateInk sm:text-4xl lg:text-5xl">
                Small-batch winter woollens, woven for the cold.
              </h1>
              <p className="mt-4 max-w-lg text-sm leading-relaxed text-mutedInk sm:text-base">
                Merino knitwear, weatherproof field outerwear, and cedarwood hearth essentials curated for the winter sale season.
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <a
                  href="#catalog"
                  className="rounded-lg bg-spruce px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-spruceDark"
                >
                  Browse Collection
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategory("Festive Gifts");
                    document.getElementById("catalog")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="rounded-lg border border-hairline bg-white px-5 py-2.5 text-sm font-semibold text-slateInk transition-colors hover:border-spruce hover:text-spruce"
                >
                  Explore Gift Boxes
                </button>
              </div>
            </div>

            <div className="md:col-span-6 lg:col-span-7">
              <div className="overflow-hidden rounded-2xl border border-hairline bg-white shadow-sm">
                <img
                  src="/images/winter-hero.jpg"
                  alt="Frosty Finds folded wool sweaters, amber candle, and pine branches on a winter cabin table"
                  className="aspect-[16/9] w-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Catalog Filters & Product Grid */}
        <section id="catalog" className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
          <div className="flex flex-col justify-between gap-4 border-b border-hairline pb-5 md:flex-row md:items-center">
            <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Product categories">
              {CATEGORIES.map((category) => {
                const active = selectedCategory === category;
                return (
                  <button
                    key={category}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSelectedCategory(category)}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? "bg-spruce text-white"
                        : "border border-hairline bg-white text-slateInk hover:border-spruce/60"
                    }`}
                  >
                    {category}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-3 sm:justify-end">
              <span className="text-xs text-mutedInk">
                {catalogLoading
                  ? "Loading..."
                  : `${filteredProducts.length} ${filteredProducts.length === 1 ? "item" : "items"}`}
              </span>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                aria-label="Sort products"
                className="rounded-lg border border-hairline bg-white px-3 py-1.5 text-xs font-medium text-slateInk focus:border-spruce focus:outline-none"
              >
                <option value="featured">Sort: Featured</option>
                <option value="price-asc">Price: Low to High</option>
                <option value="price-desc">Price: High to Low</option>
              </select>

              <button
                type="button"
                onClick={() => void loadCatalog()}
                disabled={catalogLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-white px-3 py-1.5 text-xs font-medium text-slateInk hover:border-spruce disabled:opacity-50"
                title="Refresh live catalog"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${catalogLoading ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>

          {catalogLoading && loadingSlowSeconds >= 1 && (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-hairline bg-white px-4 py-2.5 text-xs text-mutedInk">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-spruce" />
              <span>
                Checking live store inventory… ({loadingSlowSeconds}s elapsed)
              </span>
            </div>
          )}

          {catalogLoading ? (
            <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="overflow-hidden rounded-xl border border-hairline bg-white"
                >
                  <div className="aspect-square animate-pulse bg-linen" />
                  <div className="space-y-3 p-4">
                    <div className="h-3 w-20 animate-pulse rounded bg-linen" />
                    <div className="h-5 w-3/4 animate-pulse rounded bg-linen" />
                    <div className="h-8 w-full animate-pulse rounded bg-linen" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="mt-10 rounded-2xl border border-hairline bg-white px-6 py-12 text-center">
              <h3 className="font-serif text-xl text-slateInk">
                {catalogError ? "Catalog unavailable" : "No winter goods match your search"}
              </h3>
              <p className="mt-1 text-sm text-mutedInk">
                {catalogError
                  ? "The live catalog could not be reached right now."
                  : "Try clearing your search term or selecting All categories."}
              </p>
              <button
                type="button"
                onClick={() => {
                  if (catalogError) {
                    void loadCatalog();
                  } else {
                    setSearchQuery("");
                    setSelectedCategory("All");
                  }
                }}
                className="mt-4 rounded-lg bg-spruce px-4 py-2 text-xs font-semibold text-white hover:bg-spruceDark"
              >
                {catalogError ? "Retry Loading Catalog" : "Reset Filters"}
              </button>
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {filteredProducts.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  adding={addingProductId === product.id}
                  onInspect={(prod) => setInspectingProduct(prod)}
                  onAddToCart={(prod) => void handleAddToCart(prod, 1)}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-hairline bg-white">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-4 px-4 py-6 text-xs text-mutedInk sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div>
            <span className="font-serif text-sm font-semibold text-slateInk">Frosty Finds</span>
            <span className="mx-2">·</span>
            <span>Demo e-commerce storefront (synthetic catalog & simulated checkout only).</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                healthOk === true
                  ? "bg-emerald-600"
                  : healthOk === false
                    ? "bg-cranberry"
                    : "bg-stone-300"
              }`}
            />
            <span>
              Storefront API:{" "}
              {healthOk === true ? "Online" : healthOk === false ? "Unreachable" : "Checking..."}
            </span>
          </div>
        </div>
      </footer>

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-40 rounded-lg border border-spruce/20 bg-spruce px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}

      <ProductDetailModal
        productId={inspectingProduct?.id ?? null}
        initialProduct={inspectingProduct}
        onClose={() => setInspectingProduct(null)}
        onAddToCart={handleAddToCart}
      />

      <LoginModal
        open={loginOpen}
        notice={loginNotice}
        onClose={() => {
          setLoginOpen(false);
          setPendingAdd(null);
        }}
        onSuccess={handleLoginSuccess}
      />

      <CartDrawer
        open={cartOpen}
        user={auth?.user ?? null}
        cart={cart}
        loading={cartLoading}
        checkoutError={checkoutError}
        lastOrder={lastOrder}
        onClose={() => setCartOpen(false)}
        onRequestSignIn={() => {
          setCartOpen(false);
          setLoginOpen(true);
        }}
        onUpdateQuantity={handleCartQty}
        onRemoveItem={handleCartRemove}
        onCheckout={handleCheckout}
        onClearOrderReceipt={() => setLastOrder(null)}
      />
    </div>
  );
};

export default App;
