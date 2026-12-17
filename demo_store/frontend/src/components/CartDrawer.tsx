import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { formatMoney } from "../api";
import type { CartSummary, DemoUser, OrderConfirmation } from "../types";

interface CartDrawerProps {
  open: boolean;
  user: DemoUser | null;
  cart: CartSummary | null;
  loading: boolean;
  checkoutError: { message: string; code?: string; requestId?: string } | null;
  lastOrder: { order: OrderConfirmation; requestId: string } | null;
  onClose: () => void;
  onRequestSignIn: () => void;
  onUpdateQuantity: (productId: string, quantity: number) => Promise<void>;
  onRemoveItem: (productId: string) => Promise<void>;
  onCheckout: () => Promise<void>;
  onClearOrderReceipt: () => void;
}

export const CartDrawer: React.FC<CartDrawerProps> = ({
  open,
  user,
  cart,
  loading,
  checkoutError,
  lastOrder,
  onClose,
  onRequestSignIn,
  onUpdateQuantity,
  onRemoveItem,
  onCheckout,
  onClearOrderReceipt,
}) => {
  const [step, setStep] = useState<"bag" | "checkout">("bag");
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [recipientName, setRecipientName] = useState(user?.display_name || "Demo Shopper");
  const [deliveryNote, setDeliveryNote] = useState("Leave on porch bench — festive packaging");

  if (!open) return null;

  const items = cart?.items ?? [];
  const subtotal = cart?.subtotal_minor ?? 0;
  const currency = cart?.currency ?? "USD";
  const freeWrapThreshold = 7500;
  const remainingForFreeWrap = Math.max(0, freeWrapThreshold - subtotal);

  const handleQty = async (productId: string, nextQty: number) => {
    setBusyItemId(productId);
    try {
      await onUpdateQuantity(productId, nextQty);
    } finally {
      setBusyItemId(null);
    }
  };

  const handleRemove = async (productId: string) => {
    setBusyItemId(productId);
    try {
      await onRemoveItem(productId);
    } finally {
      setBusyItemId(null);
    }
  };

  const handleConfirmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckingOut(true);
    try {
      await onCheckout();
      setStep("bag");
    } finally {
      setCheckingOut(false);
    }
  };

  const handleClose = () => {
    setStep("bag");
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slateInk/50 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Shopping bag"
      onClick={handleClose}
    >
      <aside
        className="flex h-full w-full max-w-md flex-col border-l border-hairline bg-snow shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-hairline bg-white px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="h-5 w-5 text-spruce" />
            <h2 className="font-serif text-xl font-medium text-slateInk">
              {lastOrder
                ? "Order Confirmed"
                : step === "checkout"
                  ? "Simulated Checkout"
                  : `Your Bag (${cart?.item_count ?? 0})`}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-full p-1.5 text-mutedInk hover:bg-linen hover:text-slateInk"
            aria-label="Close bag"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {!user ? (
            <div className="mt-10 rounded-xl border border-hairline bg-white p-6 text-center">
              <ShoppingBag className="mx-auto h-8 w-8 text-spruce/70" />
              <h3 className="mt-3 font-serif text-lg text-slateInk">Sign in to use your shopping bag</h3>
              <p className="mt-1 text-xs leading-relaxed text-mutedInk">
                Cart items and simulated checkouts require an authenticated customer session.
              </p>
              <button
                type="button"
                onClick={onRequestSignIn}
                className="mt-5 w-full rounded-lg bg-spruce px-4 py-2.5 text-sm font-semibold text-white hover:bg-spruceDark"
              >
                Sign In with Demo Account
              </button>
            </div>
          ) : lastOrder ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-spruce/25 bg-white p-5">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-spruce" />
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-spruce">
                      Simulated Order Confirmed
                    </p>
                    <h3 className="mt-0.5 font-serif text-xl text-slateInk">
                      Thank you, {user.display_name}
                    </h3>
                    <p className="mt-1 text-xs text-mutedInk">
                      Authoritative inventory has been verified and reserved. No real payment was charged.
                    </p>
                  </div>
                </div>

                <dl className="mt-4 space-y-1.5 border-t border-hairline pt-3 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-mutedInk">Order Reference</dt>
                    <dd className="font-mono font-semibold text-slateInk">{lastOrder.order.order_id}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-mutedInk">Request ID</dt>
                    <dd className="font-mono text-slateInk">{lastOrder.requestId}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-mutedInk">Total (Simulated)</dt>
                    <dd className="font-semibold text-slateInk">
                      {formatMoney(lastOrder.order.subtotal_minor, lastOrder.order.currency)}
                    </dd>
                  </div>
                </dl>

                <ul className="mt-4 divide-y divide-hairline border-t border-hairline pt-2">
                  {lastOrder.order.items.map((line) => (
                    <li key={line.product_id} className="flex justify-between py-2 text-xs">
                      <span className="text-slateInk">
                        {line.name} × {line.quantity}
                      </span>
                      <span className="font-medium text-slateInk">
                        {formatMoney(line.line_total_minor, line.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={() => {
                  onClearOrderReceipt();
                  handleClose();
                }}
                className="w-full rounded-lg bg-spruce px-4 py-2.5 text-sm font-semibold text-white hover:bg-spruceDark"
              >
                Continue Browsing
              </button>
            </div>
          ) : loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-sm text-mutedInk">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
              Loading your bag...
            </div>
          ) : items.length === 0 ? (
            <div className="mt-10 rounded-xl border border-hairline bg-white p-6 text-center">
              <ShoppingBag className="mx-auto h-8 w-8 text-mutedInk/60" />
              <h3 className="mt-3 font-serif text-lg text-slateInk">Your bag is empty</h3>
              <p className="mt-1 text-xs text-mutedInk">
                Explore winter knitwear, outerwear, and hearth gifts to begin.
              </p>
            </div>
          ) : step === "checkout" ? (
            <form id="sim-checkout-form" onSubmit={handleConfirmOrder} className="space-y-4">
              <div className="rounded-xl border border-spruce/20 bg-linen/70 p-3.5 text-xs text-slateInk">
                <div className="flex items-center gap-2 font-semibold text-spruce">
                  <CreditCard className="h-4 w-4" />
                  Simulated Demo Checkout — No Real Payment
                </div>
                <p className="mt-1 text-mutedInk">
                  Stock is verified authoritatively against the live store repository before confirmation.
                </p>
              </div>

              {checkoutError && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-cranberry">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>
                      <p className="font-semibold">
                        {checkoutError.code === "dependency_timeout" ||
                        checkoutError.code === "dependency_unavailable"
                          ? "Live Inventory Unavailable"
                          : "Checkout Could Not Complete"}
                      </p>
                      <p className="mt-0.5 leading-relaxed">{checkoutError.message}</p>
                      <p className="mt-1 opacity-85">
                        Cached catalog snapshots are never used to approve orders.
                      </p>
                      {checkoutError.requestId && (
                        <p className="mt-1 font-mono text-[11px]">
                          Request ID: {checkoutError.requestId}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-3 rounded-xl border border-hairline bg-white p-4">
                <div>
                  <label className="block text-xs font-semibold text-slateInk">
                    Recipient Name (Simulated)
                  </label>
                  <input
                    type="text"
                    required
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-hairline bg-snow px-3 py-2 text-sm text-slateInk focus:border-spruce focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slateInk">
                    Delivery Note (Simulated)
                  </label>
                  <input
                    type="text"
                    value={deliveryNote}
                    onChange={(e) => setDeliveryNote(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-hairline bg-snow px-3 py-2 text-sm text-slateInk focus:border-spruce focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-hairline bg-white p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-mutedInk">
                  Order Summary
                </h3>
                <ul className="mt-3 divide-y divide-hairline">
                  {items.map((item) => (
                    <li key={item.product_id} className="flex justify-between py-2 text-xs">
                      <span className="text-slateInk">
                        {item.name} × {item.quantity}
                      </span>
                      <span className="font-semibold text-slateInk">
                        {formatMoney(item.line_total_minor, item.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={() => setStep("bag")}
                className="text-xs font-semibold text-spruce hover:underline"
              >
                ← Back to Bag
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-hairline bg-white p-3.5 text-xs">
                {remainingForFreeWrap === 0 ? (
                  <p className="font-medium text-spruce">
                    Complimentary solstice gift wrapping unlocked.
                  </p>
                ) : (
                  <p className="text-mutedInk">
                    Add <span className="font-semibold text-slateInk">{formatMoney(remainingForFreeWrap, currency)}</span> more for complimentary solstice gift wrapping.
                  </p>
                )}
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-linen">
                  <div
                    className="h-full rounded-full bg-spruce transition-all duration-300"
                    style={{
                      width: `${Math.min(100, Math.round((subtotal / freeWrapThreshold) * 100))}%`,
                    }}
                  />
                </div>
              </div>

              <ul className="space-y-3">
                {items.map((item) => {
                  const busy = busyItemId === item.product_id;
                  return (
                    <li
                      key={item.product_id}
                      className="flex gap-3.5 rounded-xl border border-hairline bg-white p-3"
                    >
                      {item.image_url && (
                        <img
                          src={item.image_url}
                          alt={item.name}
                          className="h-20 w-20 shrink-0 rounded-lg bg-linen object-cover"
                        />
                      )}
                      <div className="flex flex-1 flex-col">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-serif text-base font-medium leading-tight text-slateInk">
                            {item.name}
                          </h3>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRemove(item.product_id)}
                            className="text-mutedInk hover:text-cranberry disabled:opacity-40"
                            aria-label={`Remove ${item.name}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        <p className="mt-0.5 text-xs text-mutedInk">
                          {formatMoney(item.price_minor, item.currency)} each
                        </p>

                        <div className="mt-auto flex items-center justify-between pt-2">
                          <div className="inline-flex items-center rounded-md border border-hairline bg-snow">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleQty(item.product_id, item.quantity - 1)}
                              className="p-1.5 text-slateInk hover:bg-linen disabled:opacity-40"
                              aria-label="Decrease quantity"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="min-w-[1.75rem] text-center text-xs font-semibold">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              disabled={busy || item.quantity >= item.stock_available}
                              onClick={() => handleQty(item.product_id, item.quantity + 1)}
                              className="p-1.5 text-slateInk hover:bg-linen disabled:opacity-40"
                              aria-label="Increase quantity"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>

                          <span className="text-sm font-semibold text-slateInk">
                            {formatMoney(item.line_total_minor, item.currency)}
                          </span>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {user && !lastOrder && items.length > 0 && (
          <div className="border-t border-hairline bg-white p-5">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm text-mutedInk">Subtotal</span>
              <span className="text-lg font-semibold text-slateInk">
                {formatMoney(subtotal, currency)}
              </span>
            </div>

            {step === "bag" ? (
              <button
                type="button"
                onClick={() => setStep("checkout")}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-spruce px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-spruceDark"
              >
                <ShieldCheck className="h-4 w-4" />
                Proceed to Simulated Checkout
              </button>
            ) : (
              <button
                type="submit"
                form="sim-checkout-form"
                disabled={checkingOut}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-spruce px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-spruceDark disabled:opacity-60"
              >
                {checkingOut ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Verifying Live Stock...
                  </>
                ) : (
                  "Confirm Simulated Order"
                )}
              </button>
            )}
          </div>
        )}
      </aside>
    </div>
  );
};
