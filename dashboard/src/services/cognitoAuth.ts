import type {
  AuthSession,
  CognitoAuthConfig,
  OperatorPermissionRole,
} from "../types/frostwatch";

const PENDING_PKCE_KEY = "frostwatch.cognito.pkce.pending";
const PKCE_TTL_MS = 10 * 60 * 1000;
export const MIN_OPERATOR_POLL_MS = 3000;
export const COGNITO_SCOPES = "openid aws.cognito.signin.user.admin";

export interface DecodedAccessClaims {
  tokenUse: "access";
  subject: string | null;
  username: string | null;
  groups: string[];
  role: OperatorPermissionRole;
  expiresAtMs: number | null;
  clientId: string | null;
  issuer: string | null;
}

export type AppRoute = "/" | "/simulator";

export function normalizeAppRoute(rawPath: string | null | undefined): AppRoute {
  if (!rawPath) return "/";
  const clean = rawPath.split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
  return clean === "/simulator" ? "/simulator" : "/";
}

export interface PendingPkceState {
  verifier: string;
  state: string;
  apiBaseUrl: string;
  workloadId: string;
  pollIntervalMs: number;
  cognito: CognitoAuthConfig;
  returnPath?: AppRoute;
  createdAtMs: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const raw = atob(normalized + pad);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  const text = new TextDecoder().decode(bytes);
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid JWT payload object.");
  }
  return parsed as Record<string, unknown>;
}

export function parseCognitoGroups(rawGroups: unknown): string[] {
  if (Array.isArray(rawGroups)) {
    return rawGroups
      .filter((g): g is string => typeof g === "string")
      .map((g) => g.trim())
      .filter(Boolean);
  }
  if (typeof rawGroups === "string") {
    return rawGroups
      .replace(/^\[|\]$/g, "")
      .split(/[, ]+/)
      .map((g) => g.trim())
      .filter(Boolean);
  }
  return [];
}

export function deriveOperatorRole(groups: string[]): OperatorPermissionRole {
  if (groups.includes("operators")) return "operator";
  if (groups.includes("readers")) return "reader";
  return "none";
}

/**
 * Decode a Cognito JWT and strictly enforce token_use === "access".
 * Rejects ID tokens cleanly before any API call is attempted.
 */
export function decodeAccessTokenClaims(token: string, nowMs = Date.now()): DecodedAccessClaims {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error("Cognito access token is required.");
  }
  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    throw new Error("Token is not a valid 3-part JWT. Sign in with Cognito or provide an access JWT.");
  }

  let payload: Record<string, unknown>;
  try {
    payload = decodeBase64UrlJson(parts[1]);
  } catch {
    throw new Error("Unable to decode JWT payload. Verify you copied the complete Cognito access token.");
  }

  if (payload.token_use === "id") {
    throw new Error(
      "Cognito ID tokens cannot access the Operator API. Provide a Cognito access token (token_use=access)."
    );
  }
  if (payload.token_use !== "access") {
    throw new Error(
      `Unsupported JWT token_use=${String(payload.token_use ?? "missing")}. Cognito access token (token_use=access) is required.`
    );
  }

  const expiresAtMs =
    typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  if (expiresAtMs !== null && expiresAtMs <= nowMs) {
    throw new Error("Cognito access token has expired. Sign in again to obtain a fresh access token.");
  }

  const groups = parseCognitoGroups(payload["cognito:groups"]);
  const username =
    typeof payload.username === "string"
      ? payload.username
      : typeof payload["cognito:username"] === "string"
        ? payload["cognito:username"]
        : null;

  return {
    tokenUse: "access",
    subject: typeof payload.sub === "string" ? payload.sub : null,
    username,
    groups,
    role: deriveOperatorRole(groups),
    expiresAtMs,
    clientId: typeof payload.client_id === "string" ? payload.client_id : null,
    issuer: typeof payload.iss === "string" ? payload.iss : null,
  };
}

export function buildAuthSessionFromAccessToken(
  accessToken: string,
  mode: "pkce" | "manual_token",
  refreshToken: string | null = null,
  nowMs = Date.now()
): AuthSession {
  const claims = decodeAccessTokenClaims(accessToken, nowMs);
  return {
    mode,
    accessToken: accessToken.trim(),
    refreshToken,
    tokenUse: "access",
    subject: claims.subject,
    username: claims.username,
    groups: claims.groups,
    role: claims.role,
    expiresAtMs: claims.expiresAtMs,
    clientId: claims.clientId,
    issuer: claims.issuer,
  };
}

/**
 * Normalize either a Cognito Hosted UI origin/domain or full /oauth2/authorize URL into authorize & token endpoints.
 */
export function resolveCognitoUrls(loginOrDomain: string, explicitTokenUrl?: string): {
  loginUrl: string;
  tokenUrl: string;
} {
  const rawLogin = loginOrDomain.trim().replace(/\/+$/, "");
  const rawToken = explicitTokenUrl?.trim() ?? "";

  if (!rawLogin) {
    return { loginUrl: "", tokenUrl: rawToken };
  }

  if (rawLogin.endsWith("/oauth2/authorize")) {
    const derivedToken = `${rawLogin.slice(0, -"/oauth2/authorize".length)}/oauth2/token`;
    return { loginUrl: rawLogin, tokenUrl: rawToken || derivedToken };
  }

  const base = rawLogin.replace(/\/oauth2\/token$/, "");
  return {
    loginUrl: `${base}/oauth2/authorize`,
    tokenUrl: rawToken || `${base}/oauth2/token`,
  };
}

export function randomBase64Url(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

export async function createPkceChallenge(verifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function buildCognitoAuthorizeUrl(params: {
  cognito: CognitoAuthConfig;
  verifier: string;
  state: string;
}): Promise<string> {
  const { loginUrl } = resolveCognitoUrls(params.cognito.loginUrl, params.cognito.tokenUrl);
  if (!loginUrl) {
    throw new Error("Cognito Hosted UI login URL is required.");
  }
  if (!params.cognito.clientId.trim()) {
    throw new Error("Cognito App Client ID is required.");
  }
  if (!params.cognito.redirectUri.trim()) {
    throw new Error("Cognito redirect URI is required.");
  }

  const challenge = await createPkceChallenge(params.verifier);
  const url = new URL(loginUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.cognito.clientId.trim());
  url.searchParams.set("redirect_uri", params.cognito.redirectUri.trim());
  url.searchParams.set("scope", COGNITO_SCOPES);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", params.state);
  return url.toString();
}

export async function beginCognitoPkceRedirect(params: {
  apiBaseUrl: string;
  workloadId: string;
  pollIntervalMs: number;
  cognito: CognitoAuthConfig;
  returnPath?: AppRoute;
}): Promise<void> {
  const urls = resolveCognitoUrls(params.cognito.loginUrl, params.cognito.tokenUrl);
  const normalizedCognito: CognitoAuthConfig = {
    loginUrl: urls.loginUrl,
    tokenUrl: urls.tokenUrl,
    clientId: params.cognito.clientId.trim(),
    redirectUri: params.cognito.redirectUri.trim(),
  };

  if (!normalizedCognito.loginUrl || !normalizedCognito.tokenUrl || !normalizedCognito.clientId) {
    throw new Error(
      "Cognito Hosted UI Login URL, Token URL, and App Client ID are required for PKCE sign-in."
    );
  }

  const verifier = randomBase64Url(48);
  const state = randomBase64Url(24);
  const authorizeUrl = await buildCognitoAuthorizeUrl({
    cognito: normalizedCognito,
    verifier,
    state,
  });

  const pending: PendingPkceState = {
    verifier,
    state,
    apiBaseUrl: params.apiBaseUrl.trim(),
    workloadId: params.workloadId.trim() || "frosty-finds",
    pollIntervalMs: Math.max(MIN_OPERATOR_POLL_MS, params.pollIntervalMs),
    cognito: normalizedCognito,
    returnPath: normalizeAppRoute(params.returnPath),
    createdAtMs: Date.now(),
  };
  // Only ephemeral PKCE verifier/state is written transiently during the OAuth redirect;
  // tokens themselves never enter browser storage.
  window.sessionStorage.setItem(PENDING_PKCE_KEY, JSON.stringify(pending));
  window.location.assign(authorizeUrl);
}

export function clearPendingPkceState(): void {
  try {
    window.sessionStorage.removeItem(PENDING_PKCE_KEY);
  } catch {
    // Ignore storage unavailability cleanly.
  }
}

export interface CognitoCallbackOutcome {
  handled: boolean;
  session?: AuthSession;
  returnPath?: AppRoute;
  pendingConfig?: {
    apiBaseUrl: string;
    workloadId: string;
    pollIntervalMs: number;
    cognito: CognitoAuthConfig;
  };
}

/**
 * Inspect browser query parameters for a Cognito authorization code callback.
 * Exchanges code + verifier for tokens at OperatorTokenUrl and requires an access token.
 */
export async function completeCognitoCallbackIfPresent(params: {
  search: string;
  fetchImpl?: typeof fetch;
  onCleanUrl?: () => void;
}): Promise<CognitoCallbackOutcome> {
  const query = new URLSearchParams(params.search);
  const errorCode = query.get("error");
  const errorDescription = query.get("error_description");
  const code = query.get("code");
  const state = query.get("state");

  if (!errorCode && !code) {
    return { handled: false };
  }

  const rawPending = window.sessionStorage.getItem(PENDING_PKCE_KEY);
  clearPendingPkceState();
  params.onCleanUrl?.();

  if (errorCode) {
    throw new Error(errorDescription ? `Cognito sign-in failed: ${errorDescription}` : `Cognito sign-in failed (${errorCode}).`);
  }

  if (!rawPending) {
    throw new Error(
      "Cognito authorization callback could not be verified because the pending PKCE session is missing or already consumed."
    );
  }

  const pending = JSON.parse(rawPending) as PendingPkceState;
  if (Date.now() - pending.createdAtMs > PKCE_TTL_MS) {
    throw new Error("Cognito sign-in attempt timed out. Start sign-in again.");
  }
  if (!state || state !== pending.state) {
    throw new Error("Cognito OAuth state mismatch. Rejected authorization callback for safety.");
  }
  if (!code) {
    throw new Error("Cognito callback did not contain an authorization code.");
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: pending.cognito.clientId,
    code,
    redirect_uri: pending.cognito.redirectUri,
    code_verifier: pending.verifier,
  });

  const fetcher = params.fetchImpl ?? fetch;
  const res = await fetcher(pending.cognito.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const tokenPayload = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    id_token?: string;
    refresh_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!res.ok) {
    throw new Error(
      tokenPayload.error_description ||
        tokenPayload.error ||
        `Cognito token exchange failed with HTTP ${res.status}.`
    );
  }

  if (!tokenPayload.access_token) {
    throw new Error("Cognito token response did not include an access_token.");
  }

  const session = buildAuthSessionFromAccessToken(
    tokenPayload.access_token,
    "pkce",
    tokenPayload.refresh_token ?? null
  );

  return {
    handled: true,
    session,
    returnPath: normalizeAppRoute(pending.returnPath),
    pendingConfig: {
      apiBaseUrl: pending.apiBaseUrl,
      workloadId: pending.workloadId,
      pollIntervalMs: Math.max(MIN_OPERATOR_POLL_MS, pending.pollIntervalMs),
      cognito: pending.cognito,
    },
  };
}

/**
 * Derive Cognito Hosted UI domain base (without /oauth2/authorize or /oauth2/token).
 */
export function resolveCognitoDomainBase(loginOrDomain: string, explicitTokenUrl?: string): string {
  const rawLogin = loginOrDomain.trim().replace(/\/+$/, "");
  if (rawLogin) {
    return rawLogin
      .replace(/\/oauth2\/authorize$/, "")
      .replace(/\/oauth2\/token$/, "")
      .replace(/\/logout$/, "");
  }
  const rawToken = explicitTokenUrl?.trim().replace(/\/+$/, "") ?? "";
  return rawToken.replace(/\/oauth2\/token$/, "");
}

/**
 * Build the Cognito Hosted UI logout URL matching OperatorLoginUrl's registered logout_urls.
 */
export function buildCognitoLogoutUrl(params: {
  loginUrl: string;
  tokenUrl?: string;
  clientId: string;
  logoutUri: string;
}): string {
  const base = resolveCognitoDomainBase(params.loginUrl, params.tokenUrl);
  if (!base) {
    throw new Error("Cognito Hosted UI domain is required for hosted sign-out.");
  }
  if (!params.clientId.trim()) {
    throw new Error("Cognito App Client ID is required for hosted sign-out.");
  }
  if (!params.logoutUri.trim()) {
    throw new Error("Cognito logout redirect URI is required for hosted sign-out.");
  }
  const url = new URL(`${base}/logout`);
  url.searchParams.set("client_id", params.clientId.trim());
  url.searchParams.set("logout_uri", params.logoutUri.trim());
  return url.toString();
}

/**
 * Refresh an in-memory Cognito session using the OAuth2 refresh_token grant.
 * Keeps all tokens strictly in memory.
 */
export async function refreshCognitoAccessToken(params: {
  tokenUrl: string;
  clientId: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}): Promise<AuthSession> {
  const tokenUrl = params.tokenUrl.trim();
  const clientId = params.clientId.trim();
  const refreshToken = params.refreshToken.trim();
  if (!tokenUrl || !clientId || !refreshToken) {
    throw new Error("Cognito token endpoint, client ID, and refresh token are required to refresh.");
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: refreshToken,
  });

  const fetcher = params.fetchImpl ?? fetch;
  const res = await fetcher(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const tokenPayload = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!res.ok) {
    throw new Error(
      tokenPayload.error_description ||
        tokenPayload.error ||
        `Cognito token refresh failed with HTTP ${res.status}.`
    );
  }
  if (!tokenPayload.access_token) {
    throw new Error("Cognito token refresh response did not include an access_token.");
  }

  return buildAuthSessionFromAccessToken(
    tokenPayload.access_token,
    "pkce",
    tokenPayload.refresh_token ?? refreshToken
  );
}

/**
 * Best-effort revocation of an in-memory Cognito refresh token via /oauth2/revoke.
 * Never throws so local sign-out always completes cleanly.
 */
export async function revokeCognitoRefreshToken(params: {
  tokenUrl?: string;
  clientId?: string;
  refreshToken?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  if (!params.tokenUrl || !params.clientId || !params.refreshToken) {
    return;
  }
  const revokeUrl = params.tokenUrl.replace(/\/oauth2\/token$/, "/oauth2/revoke");
  try {
    const fetcher = params.fetchImpl ?? fetch;
    await fetcher(revokeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: params.refreshToken,
        client_id: params.clientId,
      }).toString(),
    });
  } catch {
    // Best-effort only; client memory has already been cleared.
  }
}
