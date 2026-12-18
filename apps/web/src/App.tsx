import { useEffect, useMemo, useRef, useState } from "react";
import { ConservationProof } from "./components/ConservationProof";
import { OrderWatchingLab } from "./components/OrderWatchingLab";
import { TopBar, type AppMode } from "./components/TopBar";
import { TradingDesk } from "./components/TradingDesk";
import { VisibilityReadiness } from "./components/VisibilityReadiness";
import {
  initializeBrowserZamaSdk,
  type BrowserFheSession,
  type LiveFheSdkStatus,
} from "./lib/fheSdk";
import { detectWasmIsolation } from "./lib/isolation";
import { connectInjectedWallet, switchToBscTestnet, type WalletSession } from "./lib/wallet";

const GITHUB_REPO_URL = "https://github.com/boowenchen/callbook-exchange";
const DEMO_VIDEO_URL = "https://youtu.be/FtN7VjKx--c";

type TabId = "desk" | "proof" | "lab" | "visibility";

const TABS: { id: TabId; label: string; tag: string }[] = [
  { id: "desk", label: "Trading Desk", tag: "K=32 · 60s" },
  { id: "proof", label: "24-Batch & HCU Proof", tag: "0 Dust · <=15M" },
  { id: "lab", label: "Order-Watching Lab", tag: "3-Venue Sim" },
  { id: "visibility", label: "Visibility & Readiness", tag: "ACL · Chain 56" },
];

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("desk");
  const [mode, setMode] = useState<AppMode>("replay");
  const [wallet, setWallet] = useState<WalletSession | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [fheSession, setFheSession] = useState<BrowserFheSession | null>(null);
  const [liveFheSdkStatus, setLiveFheSdkStatus] = useState<LiveFheSdkStatus>("unloaded");
  const [liveFheSdkError, setLiveFheSdkError] = useState<string | null>(null);
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    desk: null,
    proof: null,
    lab: null,
    visibility: null,
  });

  const wasmStatus = useMemo(() => detectWasmIsolation(), []);

  useEffect(() => {
    return () => {
      fheSession?.dispose();
    };
  }, [fheSession]);

  const handleInitFheSdk = async (relayerUrl?: string) => {
    setLiveFheSdkError(null);
    setLiveFheSdkStatus("loading");
    try {
      fheSession?.dispose();
      const session = await initializeBrowserZamaSdk({ relayerUrl });
      setFheSession(session);
      setLiveFheSdkStatus("ready");
    } catch (err) {
      setFheSession(null);
      setLiveFheSdkStatus("error");
      setLiveFheSdkError(
        err instanceof Error
          ? err.message
          : "Failed to initialize @zama-fhe/sdk browser runtime for BSC Testnet (chain 97)."
      );
    }
  };

  const handleSelectTab = (id: TabId) => {
    setActiveTab(id);
    const el = tabRefs.current[id];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = TABS[(idx + 1) % TABS.length].id;
      handleSelectTab(next);
      tabRefs.current[next]?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = TABS[(idx - 1 + TABS.length) % TABS.length].id;
      handleSelectTab(prev);
      tabRefs.current[prev]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      handleSelectTab(TABS[0].id);
      tabRefs.current[TABS[0].id]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      const last = TABS[TABS.length - 1].id;
      handleSelectTab(last);
      tabRefs.current[last]?.focus();
    }
  };

  const handleConnectWallet = async () => {
    setWalletError(null);
    try {
      const session = await connectInjectedWallet();
      setWallet(session);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Wallet connection failed.");
    }
  };

  const handleSwitchTestnet = async () => {
    setWalletError(null);
    try {
      await switchToBscTestnet();
      const session = await connectInjectedWallet();
      setWallet(session);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Failed to switch to BSC Testnet (chain 97).");
    }
  };

  return (
    <div className="app-shell">
      <TopBar
        mode={mode}
        onModeChange={setMode}
        wasmStatus={wasmStatus}
        liveFheSdkStatus={liveFheSdkStatus}
        liveFheInitMs={fheSession?.initMs ?? null}
        wallet={wallet}
        walletError={walletError}
        onConnectWallet={handleConnectWallet}
        onSwitchTestnet={handleSwitchTestnet}
        githubRepoUrl={GITHUB_REPO_URL}
        demoVideoUrl={DEMO_VIDEO_URL}
      />

      <nav className="tab-rail" aria-label="Terminal views">
        <div
          className="tablist"
          role="tablist"
          aria-label="Callbook Exchange modules"
          onKeyDown={handleTabKeyDown}
        >
          {TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(node) => {
                  tabRefs.current[tab.id] = node;
                }}
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="tab-btn"
                onClick={() => handleSelectTab(tab.id)}
              >
                <span>{tab.label}</span>
                <span className="tab-tag mono">{tab.tag}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <main className="main-stage">
        <div role="tabpanel" aria-labelledby="tab-desk" hidden={activeTab !== "desk"}>
          {activeTab === "desk" && (
            <TradingDesk
              mode={mode}
              wasmStatus={wasmStatus}
              fheSession={fheSession}
              liveFheSdkStatus={liveFheSdkStatus}
              liveFheSdkError={liveFheSdkError}
              onInitFheSdk={handleInitFheSdk}
              wallet={wallet}
              onConnectWallet={handleConnectWallet}
              onSwitchTestnet={handleSwitchTestnet}
            />
          )}
        </div>

        <div role="tabpanel" aria-labelledby="tab-proof" hidden={activeTab !== "proof"}>
          {activeTab === "proof" && <ConservationProof />}
        </div>

        <div role="tabpanel" aria-labelledby="tab-lab" hidden={activeTab !== "lab"}>
          {activeTab === "lab" && <OrderWatchingLab />}
        </div>

        <div role="tabpanel" aria-labelledby="tab-visibility" hidden={activeTab !== "visibility"}>
          {activeTab === "visibility" && <VisibilityReadiness />}
        </div>
      </main>

      <footer className="terminal-footer mono">
        <span>
          Callbook Exchange · Zama Track (Zama Developer Program Season 6) ·{" "}
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="footer-link"
          >
            GitHub Repository
          </a>{" "}
          ·{" "}
          <a
            href={DEMO_VIDEO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="footer-link"
          >
            Demo Video ↗
          </a>
        </span>
        <span>Unaudited testnet software · Admin-free contracts · Zero external analytics · MIT License</span>
      </footer>
    </div>
  );
}
