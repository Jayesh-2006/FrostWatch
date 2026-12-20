import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  LogOut,
  Radio,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  buildAuthSessionFromAccessToken,
  resolveCognitoUrls,
} from "../services/cognitoAuth";
import { MIN_POLL_INTERVAL_MS } from "../services/dataLoader";
import type { AuthSession, LiveApiConfig } from "../types/frostwatch";
import { formatRemainingUntil, formatUtcTime } from "../utils/formatters";

interface LiveApiModalProps {
  open: boolean;
  connected: boolean;
  sessionExpired: boolean;
  authSession: AuthSession | null;
  liveApplyEnabled: boolean | null;
  initialConfig: LiveApiConfig;
  error: string | null;
  connecting: boolean;
  refreshingSession: boolean;
  onClose: () => void;
  onStartPkceLogin: (config: LiveApiConfig) => Promise<void>;
  onConnectWithToken: (config: LiveApiConfig, session: AuthSession) => Promise<void>;
  onRefreshSession: () => Promise<void>;
  onLogout: (hostedLogout?: boolean) => Promise<void>;
}

export const LiveApiModal: React.FC<LiveApiModalProps> = ({
  open,
  connected,
  sessionExpired,
  authSession,
  liveApplyEnabled,
  initialConfig,
  error,
  connecting,
  refreshingSession,
  onClose,
  onStartPkceLogin,
  onConnectWithToken,
  onRefreshSession,
  onLogout,
}) => {
  const [authTab, setAuthTab] = useState<"pkce" | "token">("pkce");
  const [baseUrl, setBaseUrl] = useState(initialConfig.baseUrl);
  const [workloadId, setWorkloadId] = useState(initialConfig.workloadId);
  const [pollIntervalMs, setPollIntervalMs] = useState(
    Math.max(MIN_POLL_INTERVAL_MS, initialConfig.pollIntervalMs)
  );
  const [loginUrl, setLoginUrl] = useState(initialConfig.cognito.loginUrl);
  const [tokenUrl, setTokenUrl] = useState(initialConfig.cognito.tokenUrl);
  const [clientId, setClientId] = useState(initialConfig.cognito.clientId);
  const [redirectUri, setRedirectUri] = useState(initialConfig.cognito.redirectUri);
  const [accessTokenInput, setAccessTokenInput] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const hasEnvDefaults = Boolean(
    initialConfig.baseUrl && initialConfig.cognito.loginUrl && initialConfig.cognito.clientId
  );
  const [showAdvancedConfig, setShowAdvancedConfig] = useState(!hasEnvDefaults);

  useEffect(() => {
    if (!open) return;
    setBaseUrl(initialConfig.baseUrl);
    setWorkloadId(initialConfig.workloadId);
    setPollIntervalMs(Math.max(MIN_POLL_INTERVAL_MS, initialConfig.pollIntervalMs));
    setLoginUrl(initialConfig.cognito.loginUrl);
    setTokenUrl(initialConfig.cognito.tokenUrl);
    setClientId(initialConfig.cognito.clientId);
    setRedirectUri(initialConfig.cognito.redirectUri);
    setLocalError(null);
    setShowAdvancedConfig(
      !(initialConfig.baseUrl && initialConfig.cognito.loginUrl && initialConfig.cognito.clientId)
    );
  }, [open, initialConfig]);

  const tokenInspection = useMemo(() => {
    const trimmed = accessTokenInput.trim();
    if (!trimmed) return null;
    try {
      const session = buildAuthSessionFromAccessToken(trimmed, "manual_token");
      return { valid: true as const, session };
    } catch (err) {
      return {
        valid: false as const,
        message: err instanceof Error ? err.message : "Invalid Cognito token.",
      };
    }
  }, [accessTokenInput]);

  if (!open) return null;

  const resolvedUrls = resolveCognitoUrls(loginUrl, tokenUrl);
  const buildUpdatedConfig = (): LiveApiConfig => ({
    baseUrl: baseUrl.trim(),
    workloadId: workloadId.trim() || "frosty-finds",
    pollIntervalMs: Math.max(MIN_POLL_INTERVAL_MS, pollIntervalMs),
    cognito: {
      loginUrl: resolvedUrls.loginUrl,
      tokenUrl: resolvedUrls.tokenUrl,
      clientId: clientId.trim(),
      redirectUri: redirectUri.trim() || `${window.location.origin}/`,
    },
  });

  const handlePkceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    try {
      await onStartPkceLogin(buildUpdatedConfig());
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to start Cognito PKCE login.");
    }
  };

  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    try {
      const session = buildAuthSessionFromAccessToken(accessTokenInput, "manual_token");
      await onConnectWithToken(buildUpdatedConfig(), session);
      setAccessTokenInput("");
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Failed to authenticate with Cognito access token."
      );
    }
  };

  const displayError = localError || error;
  const expiryPreview = authSession?.expiresAtMs
    ? formatRemainingUntil(new Date(authSession.expiresAtMs).toISOString())
    : null;
  const canRefreshToken = Boolean(
    authSession?.refreshToken && resolvedUrls.tokenUrl && (authSession.clientId || clientId.trim())
  );
  const canHostedLogout = Boolean(
    authSession?.mode === "pkce" &&
      resolvedUrls.loginUrl &&
      (authSession.clientId || clientId.trim()) &&
      (redirectUri.trim() || window.location.origin)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Cognito operator sign-in and live API connection"
      onClick={onClose}
    >
      <div
        className="relative max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          aria-label="Close authentication dialog"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2 text-slate-900">
          <Radio className="h-4 w-4 text-emerald-700" />
          <h2 className="text-base font-semibold">Operator Authentication &amp; Live API</h2>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
          Connects to the Operator REST API using an admin-provisioned Cognito{" "}
          <strong>access token</strong> (<span className="font-mono">token_use=access</span>; ID
          tokens are rejected). Tokens remain strictly in memory and never persist to storage.
        </p>

        {/* Active or Expired Session Banner */}
        {(connected || sessionExpired) && authSession && (
          <div
            className={`mt-4 rounded-lg border p-3.5 text-xs ${
              sessionExpired
                ? "border-red-300 bg-red-50 text-red-950"
                : "border-emerald-200 bg-emerald-50/70 text-emerald-950"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  {sessionExpired
                    ? "Session Expired / Unauthorized"
                    : `Signed in as ${authSession.username || authSession.subject || "Cognito user"}`}
                </span>
              </div>
              <span className="rounded border border-current/25 bg-white/80 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase">
                role: {authSession.role === "none" ? "unprivileged (403)" : authSession.role}
              </span>
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1 font-mono text-[11px] sm:grid-cols-2">
              <div>
                <span className="text-slate-600">groups:</span>{" "}
                {authSession.groups.length > 0 ? authSession.groups.join(", ") : "none"}
              </div>
              <div>
                <span className="text-slate-600">live_apply_enabled:</span>{" "}
                {liveApplyEnabled === null ? "—" : String(liveApplyEnabled)}
              </div>
              <div>
                <span className="text-slate-600">expires:</span>{" "}
                {authSession.expiresAtMs
                  ? `${formatUtcTime(new Date(authSession.expiresAtMs).toISOString())} (${expiryPreview?.label ?? "—"})`
                  : "—"}
              </div>
              <div>
                <span className="text-slate-600">auth mode:</span>{" "}
                {authSession.mode === "pkce" ? "Cognito PKCE" : "Access Token"}
              </div>
            </dl>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              {canRefreshToken && (
                <button
                  type="button"
                  disabled={refreshingSession}
                  onClick={() => void onRefreshSession()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingSession ? "animate-spin" : ""}`} />
                  {refreshingSession ? "Refreshing..." : "Refresh Token"}
                </button>
              )}
              {canHostedLogout && (
                <button
                  type="button"
                  onClick={() => void onLogout(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                  title="Clears local tokens and signs out of the Cognito Hosted UI cookie (recommended when switching teammates)"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Switch Account (Hosted Logout)
                </button>
              )}
              <button
                type="button"
                onClick={() => void onLogout(false)}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        )}

        {displayError && (
          <div className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{displayError}</span>
          </div>
        )}

        {/* Auth Method Switcher */}
        <div className="mt-4 grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setAuthTab("pkce");
              setLocalError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 transition-colors ${
              authTab === "pkce"
                ? "bg-white font-semibold text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Cognito Hosted UI (PKCE)
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthTab("token");
              setLocalError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 transition-colors ${
              authTab === "token"
                ? "bg-white font-semibold text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            Cognito Access Token
          </button>
        </div>

        <form
          onSubmit={authTab === "pkce" ? handlePkceSubmit : handleTokenSubmit}
          className="mt-4 space-y-3.5"
        >
          {/* Compact summary when hosted environment pre-populated endpoints */}
          {hasEnvDefaults && (
            <div className="rounded-lg border border-teal-200 bg-teal-50/50 px-3 py-2 text-[11px] text-teal-950">
              <div className="flex items-center justify-between gap-2">
                <span>
                  Environment configured for workload{" "}
                  <span className="font-mono font-semibold">{workloadId}</span>.
                </span>
                <button
                  type="button"
                  onClick={() => setShowAdvancedConfig((prev) => !prev)}
                  className="inline-flex items-center gap-1 font-semibold text-teal-800 hover:text-teal-950"
                >
                  {showAdvancedConfig ? "Hide settings" : "Edit settings"}
                  {showAdvancedConfig ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              {!showAdvancedConfig && (
                <p className="mt-1 truncate font-mono text-[10px] text-teal-800">
                  api={baseUrl} · callback={redirectUri}
                </p>
              )}
            </div>
          )}

          {showAdvancedConfig && (
            <div className="space-y-3.5">
              <div>
                <label
                  htmlFor="operator-api-url"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Operator API Base URL
                </label>
                <input
                  id="operator-api-url"
                  type="url"
                  required
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://xxxxxxxxxx.execute-api.ap-southeast-2.amazonaws.com/operator/"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="operator-workload-id"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Workload ID
                  </label>
                  <input
                    id="operator-workload-id"
                    type="text"
                    required
                    value={workloadId}
                    onChange={(e) => setWorkloadId(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="operator-poll-interval"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Snapshot Poll Interval (target 3s)
                  </label>
                  <select
                    id="operator-poll-interval"
                    value={pollIntervalMs}
                    onChange={(e) => setPollIntervalMs(Number(e.target.value))}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    <option value={3000}>Every 3s (Target)</option>
                    <option value={5000}>Every 5s</option>
                    <option value={10000}>Every 10s</option>
                    <option value={30000}>Every 30s</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {authTab === "pkce" ? (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
              {showAdvancedConfig && (
                <>
                  <div>
                    <label
                      htmlFor="cognito-login-url"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Cognito Hosted UI Domain or Authorize URL
                    </label>
                    <input
                      id="cognito-login-url"
                      type="url"
                      required
                      value={loginUrl}
                      onChange={(e) => setLoginUrl(e.target.value)}
                      placeholder="https://frostwatch-demo-....auth.ap-southeast-2.amazoncognito.com/oauth2/authorize"
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="cognito-client-id"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Cognito App Client ID (public)
                      </label>
                      <input
                        id="cognito-client-id"
                        type="text"
                        required
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="Stack output OperatorClientId"
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="cognito-redirect-uri"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Registered Callback URI
                      </label>
                      <input
                        id="cognito-redirect-uri"
                        type="url"
                        required
                        value={redirectUri}
                        onChange={(e) => setRedirectUri(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="cognito-token-url"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Cognito Token URL (auto-derived if omitted)
                    </label>
                    <input
                      id="cognito-token-url"
                      type="url"
                      value={tokenUrl}
                      onChange={(e) => setTokenUrl(e.target.value)}
                      placeholder={
                        resolvedUrls.tokenUrl ||
                        "https://frostwatch-demo-....auth.ap-southeast-2.amazoncognito.com/oauth2/token"
                      }
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500">
                  OAuth 2.0 Authorization Code + S256 PKCE
                </span>
                <button
                  type="submit"
                  disabled={connecting}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Sign In via Cognito Hosted UI
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
              <div>
                <label
                  htmlFor="cognito-access-token"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Cognito Access Token (JWT with <span className="font-mono">token_use=access</span>)
                </label>
                <textarea
                  id="cognito-access-token"
                  rows={3}
                  required
                  value={accessTokenInput}
                  onChange={(e) => setAccessTokenInput(e.target.value)}
                  placeholder="Paste short-lived Cognito Access Token (never an ID token)"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {tokenInspection && (
                <div
                  className={`rounded-md border px-3 py-2 text-[11px] ${
                    tokenInspection.valid
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                      : "border-red-200 bg-red-50 text-red-900"
                  }`}
                >
                  {tokenInspection.valid ? (
                    <div className="font-mono">
                      Validated access token · user={tokenInspection.session.username || "—"} ·
                      groups=[{tokenInspection.session.groups.join(", ") || "none"}] · role=
                      {tokenInspection.session.role}
                    </div>
                  ) : (
                    <div>{tokenInspection.message}</div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="submit"
                  disabled={connecting || (tokenInspection !== null && !tokenInspection.valid)}
                  className="rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {connecting ? "Connecting..." : "Connect with Access Token"}
                </button>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
