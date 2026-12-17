import React, { useState } from "react";
import { AlertCircle, Radio, Unplug, X } from "lucide-react";
import type { LiveApiConfig } from "../types/frostwatch";

interface LiveApiModalProps {
  open: boolean;
  connected: boolean;
  initialConfig: LiveApiConfig;
  error: string | null;
  connecting: boolean;
  onClose: () => void;
  onConnect: (config: LiveApiConfig) => Promise<void>;
  onDisconnect: () => void;
}

export const LiveApiModal: React.FC<LiveApiModalProps> = ({
  open,
  connected,
  initialConfig,
  error,
  connecting,
  onClose,
  onConnect,
  onDisconnect,
}) => {
  const [baseUrl, setBaseUrl] = useState(initialConfig.baseUrl);
  const [workloadId, setWorkloadId] = useState(initialConfig.workloadId);
  const [bearerToken, setBearerToken] = useState(initialConfig.bearerToken);
  const [pollIntervalMs, setPollIntervalMs] = useState(initialConfig.pollIntervalMs);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConnect({
      baseUrl: baseUrl.trim(),
      workloadId: workloadId.trim() || "frosty-finds",
      bearerToken: bearerToken.trim(),
      pollIntervalMs,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Connect authenticated operator API"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2 text-slate-800">
          <Radio className="h-4 w-4 text-emerald-700" />
          <h2 className="text-base font-semibold">Authenticated Operator API (P1.12–P1.13)</h2>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
          Polls <span className="font-mono">GET /health</span>,{" "}
          <span className="font-mono">GET /workloads/&#123;id&#125;/metrics</span>,{" "}
          <span className="font-mono">GET /incidents</span>, and{" "}
          <span className="font-mono">GET /incidents/&#123;id&#125;</span>, and unlocks
          authenticated <span className="font-mono">POST /incidents/&#123;id&#125;/approve|reject</span> and{" "}
          <span className="font-mono">POST /workloads/&#123;id&#125;/pause</span> when a Cognito/Bearer token is provided.
        </p>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Operator API Base URL
            </label>
            <input
              type="url"
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://xxxxxxxxxx.execute-api.ap-southeast-2.amazonaws.com/prod"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Workload ID
              </label>
              <input
                type="text"
                required
                value={workloadId}
                onChange={(e) => setWorkloadId(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Poll Interval
              </label>
              <select
                value={pollIntervalMs}
                onChange={(e) => setPollIntervalMs(Number(e.target.value))}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                <option value={10000}>Every 10s</option>
                <option value={30000}>Every 30s</option>
                <option value={60000}>Every 60s</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Operator Bearer Token (Cognito ID/Access JWT — held in memory only)
            </label>
            <input
              type="password"
              value={bearerToken}
              onChange={(e) => setBearerToken(e.target.value)}
              placeholder="Required for authenticated endpoints and approve/reject/pause actions"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-2">
            {connected ? (
              <button
                type="button"
                onClick={() => {
                  onDisconnect();
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                <Unplug className="h-3.5 w-3.5" />
                Disconnect &amp; Return to Fixtures
              </button>
            ) : (
              <span />
            )}

            <button
              type="submit"
              disabled={connecting}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {connecting ? "Connecting..." : "Connect & Poll API"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
