import React, { useState } from "react";
import { AlertCircle, KeyRound, UserCheck, X } from "lucide-react";
import { ApiClientError, loginCustomer } from "../api";
import type { LoginResponse } from "../types";

interface LoginModalProps {
  open: boolean;
  notice?: string | null;
  onClose: () => void;
  onSuccess: (loginData: LoginResponse) => void;
}

const DEMO_ACCOUNTS = [
  { label: "Clara Frost", username: "clara.winter", password: "frost-demo-clara" },
  { label: "Rohan Verma", username: "rohan.snow", password: "frost-demo-rohan" },
  { label: "Demo Shopper", username: "shopper1", password: "frost-demo-shopper" },
] as const;

export const LoginModal: React.FC<LoginModalProps> = ({
  open,
  notice,
  onClose,
  onSuccess,
}) => {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await loginCustomer(username.trim(), password);
      setPassword("");
      onSuccess(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ message: err.message, requestId: err.requestId });
      } else {
        setError({ message: "Sign in failed. Please try again." });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const applyFixture = (u: string, p: string) => {
    setUsername(u);
    setPassword(p);
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slateInk/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Sign in to Frosty Finds"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-md rounded-2xl border border-hairline bg-snow p-6 shadow-2xl sm:p-8"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-full border border-hairline bg-white p-2 text-slateInk hover:bg-linen"
          aria-label="Close sign in"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2.5 text-spruce">
          <KeyRound className="h-5 w-5" />
          <span className="text-xs font-semibold uppercase tracking-wider">Customer Session</span>
        </div>

        <h2 className="mt-2 font-serif text-2xl font-medium text-slateInk">
          Sign in to Frosty Finds
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-mutedInk">
          Sign in with a synthetic demo shopper account to save items to your bag and run simulated checkout.
        </p>

        {notice && (
          <div className="mt-4 rounded-lg border border-spruce/20 bg-linen px-3.5 py-2.5 text-xs text-spruce">
            {notice}
          </div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-cranberry">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{error.message}</p>
              {error.requestId && (
                <p className="mt-0.5 font-mono text-[11px] opacity-80">Request ID: {error.requestId}</p>
              )}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="login-username" className="block text-xs font-semibold text-slateInk">
              Username
            </label>
            <input
              id="login-username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. clara.winter"
              className="mt-1.5 w-full rounded-lg border border-hairline bg-white px-3.5 py-2.5 text-sm text-slateInk placeholder:text-stone-400 focus:border-spruce focus:outline-none focus:ring-1 focus:ring-spruce"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-semibold text-slateInk">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter demo password"
              className="mt-1.5 w-full rounded-lg border border-hairline bg-white px-3.5 py-2.5 text-sm text-slateInk placeholder:text-stone-400 focus:border-spruce focus:outline-none focus:ring-1 focus:ring-spruce"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-spruce px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-spruceDark disabled:opacity-60"
          >
            {submitting ? "Signing in..." : "Sign In"}
          </button>
        </form>

        <div className="mt-6 rounded-xl border border-hairline bg-linen/70 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-mutedInk">
            <UserCheck className="h-3.5 w-3.5 text-spruce" />
            Synthetic Demo Accounts (Test Only)
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.username}
                type="button"
                onClick={() => applyFixture(acct.username, acct.password)}
                className="rounded-md border border-hairline bg-white px-2.5 py-1 text-xs font-medium text-slateInk transition-colors hover:border-spruce hover:text-spruce"
              >
                {acct.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
