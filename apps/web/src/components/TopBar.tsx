import type { WasmThreadingStatus } from "../lib/isolation";
import { shortenHash } from "../lib/ladder";
import type { WalletSession } from "../lib/wallet";

export type AppMode = "replay" | "testnet";

interface TopBarProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  wasmStatus: WasmThreadingStatus;
  liveFheSdkLoaded: boolean;
  wallet: WalletSession | null;
  walletError: string | null;
  onConnectWallet: () => void;
  onSwitchTestnet: () => void;
}

export function TopBar({
  mode,
  onModeChange,
  wasmStatus,
  liveFheSdkLoaded,
  wallet,
  walletError,
  onConnectWallet,
  onSwitchTestnet,
}: TopBarProps) {
  const sdkBadgeClass =
    mode === "replay"
      ? "status-pill pill-neutral"
      : liveFheSdkLoaded
        ? "status-pill pill-ok"
        : "status-pill pill-warn";

  const sdkBadgeText =
    mode === "replay"
      ? "Deterministic Replay (Offline)"
      : liveFheSdkLoaded
        ? "Live Zama FHE SDK Loaded"
        : "Live FHE SDK: Not Loaded";

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand-block">
          <svg
            className="brand-mark"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <rect x="2" y="2" width="20" height="20" rx="2" stroke="#D4AF6A" strokeWidth="1.5" />
            <line x1="6" y1="8" x2="18" y2="8" stroke="#4CA3FF" strokeWidth="1.5" />
            <line x1="6" y1="12" x2="14" y2="12" stroke="#D4AF6A" strokeWidth="1.5" />
            <line x1="6" y1="16" x2="18" y2="16" stroke="#2FBF8F" strokeWidth="1.5" />
          </svg>
          <div>
            <div className="brand-title">Callbook Exchange</div>
            <div className="brand-pair mono">cWBNB / cUSDCMock · K=32 · 60s Batch</div>
          </div>
        </div>

        <div className="mode-switch" role="group" aria-label="Execution mode">
          <button
            type="button"
            className={mode === "replay" ? "mode-btn active" : "mode-btn"}
            aria-pressed={mode === "replay"}
            onClick={() => onModeChange("replay")}
          >
            <span className="dot dot-gold" aria-hidden="true" />
            Recorded 24-Batch Replay
          </button>
          <button
            type="button"
            className={mode === "testnet" ? "mode-btn active" : "mode-btn"}
            aria-pressed={mode === "testnet"}
            onClick={() => onModeChange("testnet")}
          >
            <span className="dot dot-blue" aria-hidden="true" />
            BSC Testnet (Chain 97)
          </button>
        </div>
      </div>

      <div className="topbar-right">
        <div
          className={wasmStatus.isolated ? "status-pill pill-ok" : "status-pill pill-warn"}
          title={wasmStatus.detail}
        >
          <span className="mono">{wasmStatus.label}</span>
        </div>

        <div
          className={sdkBadgeClass}
          title={
            mode === "replay"
              ? "Offline deterministic replay of ContinuousBatchesTest (no live Zama relayer encryption required)."
              : liveFheSdkLoaded
                ? "Browser @zama-fhe/sdk relayer instance active."
                : "Browser @zama-fhe/sdk relayer instance not loaded; live encrypted order submission is fail-closed disabled."
          }
        >
          <span className="mono">{sdkBadgeText}</span>
        </div>

        {wallet ? (
          <div className="wallet-group">
            {!wallet.isTestnet97 && (
              <button type="button" className="btn btn-warn btn-sm" onClick={onSwitchTestnet}>
                Switch to Chain 97
              </button>
            )}
            <div className="wallet-badge mono">
              {wallet.isTestnet97 ? "BSC-97" : `Chain ${wallet.chainId}`} · {shortenHash(wallet.address, 6, 4)}
            </div>
          </div>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" onClick={onConnectWallet}>
            Connect Wallet
          </button>
        )}
      </div>
      {walletError && (
        <div className="topbar-alert" role="status">
          {walletError}
        </div>
      )}
    </header>
  );
}
