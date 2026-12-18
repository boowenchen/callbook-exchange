import { useEffect, useMemo, useState } from "react";
import { isAddress, parseEther, type Address, type Hex } from "viem";
import {
  CHAIN_97_ADDRESSES,
  PROTOCOL_CONSTANTS,
  type BatchStateName,
} from "../contracts/abi";
import { RECORDED_24_BATCHES, type RecordedBatch } from "../data/batches24";
import type { WasmThreadingStatus } from "../lib/isolation";
import {
  buildLadderTicks,
  computeLadderId,
  formatBnbFromLots,
  formatLots,
  formatUsdPrice,
  shortenHash,
} from "../lib/ladder";
import {
  buildFundingHelperTxs,
  buildGrantViewerAccessTx,
  buildSubmitOrderTx,
  readLiveMarketState,
  sendPreparedTransaction,
  type LiveMarketSnapshot,
  type WalletSession,
} from "../lib/wallet";
import type { AppMode } from "./TopBar";

interface LocalOrderRecord {
  id: number;
  batch: number;
  side: "buy" | "sell";
  lots: number;
  limitLevel: number;
  limitPrice: number;
  escrowLabel: string;
  ciphertextHandle: string;
  claimed: boolean;
  decryptedFill: number | null;
  decryptedRefund: string | null;
  viewers: string[];
  mode: AppMode;
}

const CLEARING_PHASES = [
  { step: 0, label: "Phase 0 · 32 Flags + Tree", hcu: "7.59M HCU" },
  { step: 1, label: "Phase 1 · 32 Edges + Tree", hcu: "14.34M HCU" },
  { step: 2, label: "Phase 2 · Choose k*, T, Quorum", hcu: "0.76M HCU" },
  { step: 3, label: "Phase 3a · Collect Levels 0..15", hcu: "14.07M HCU" },
  { step: 4, label: "Phase 3b · Collect Levels 16..31", hcu: "14.71M HCU" },
  { step: 5, label: "Phase 4 · Publish 6 Handles", hcu: "0.22M HCU" },
] as const;

interface TradingDeskProps {
  mode: AppMode;
  wasmStatus: WasmThreadingStatus;
  sdkWarmState: "warming" | "ready";
  wallet: WalletSession | null;
  onConnectWallet: () => void;
}

export function TradingDesk({
  mode,
  wasmStatus,
  sdkWarmState,
  wallet,
  onConnectWallet,
}: TradingDeskProps) {
  // Replay state
  const [replayIndex, setReplayIndex] = useState<number>(0); // 0..23 -> Batch 1..24
  const [replayState, setReplayState] = useState<BatchStateName>("OPEN");
  const [replayClearingStep, setReplayClearingStep] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState<number>(42);

  // Live Testnet custom market address (defaults to fork-dry-run placeholder until broadcast)
  const [marketAddressInput, setMarketAddressInput] = useState<string>("");
  const [cwBnbAddressInput, setCwBnbAddressInput] = useState<string>("");
  const [liveSnapshot, setLiveSnapshot] = useState<LiveMarketSnapshot | null>(null);
  const [liveStatusMsg, setLiveStatusMsg] = useState<string>(
    "Chain 97 fork verified (block 149,189,711). Paste a deployed TwoSidedMarket address to read live batch state, or test the full lifecycle in Recorded 24-Batch Replay."
  );

  // Order ticket state
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [lotsInput, setLotsInput] = useState<string>("60");
  const [selectedLevel, setSelectedLevel] = useState<number>(20);
  const [encryptProgress, setEncryptProgress] = useState<number>(0);
  const [isEncrypting, setIsEncrypting] = useState<boolean>(false);
  const [ticketNotice, setTicketNotice] = useState<string | null>(null);

  // Testnet funding / wrapper state
  const [usdcMintAmount, setUsdcMintAmount] = useState<string>("50000");
  const [tbnbWrapAmount, setTbnbWrapAmount] = useState<string>("0.10");
  const [fundingLog, setFundingLog] = useState<string | null>(null);
  const [wrappedUsdcBalance, setWrappedUsdcBalance] = useState<number>(120_000);
  const [wrappedBnbLots, setWrappedBnbLots] = useState<number>(100_000);

  // Orders & viewer ACL state
  const [orders, setOrders] = useState<LocalOrderRecord[]>([
    {
      id: 101,
      batch: 1,
      side: "buy",
      lots: 45,
      limitLevel: 20,
      limitPrice: 612,
      escrowLabel: "27,540 cUSDC",
      ciphertextHandle: "0x7f3a...e912",
      claimed: false,
      decryptedFill: null,
      decryptedRefund: null,
      viewers: [],
      mode: "replay",
    },
  ]);
  const [viewerInput, setViewerInput] = useState<string>("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  const [selectedOrderId, setSelectedOrderId] = useState<number>(101);
  const [actionLog, setActionLog] = useState<string[]>([]);

  const recordedBatch: RecordedBatch = RECORDED_24_BATCHES[replayIndex];

  // Active ladder ticks
  const centerPrice = useMemo(() => {
    if (mode === "testnet" && liveSnapshot && liveSnapshot.prices.length > 0) {
      return liveSnapshot.prices[Math.floor(liveSnapshot.prices.length / 2)];
    }
    return recordedBatch.ladderCenter;
  }, [mode, liveSnapshot, recordedBatch.ladderCenter]);

  const ladderTicks = useMemo(() => buildLadderTicks(centerPrice, PROTOCOL_CONSTANTS.K), [centerPrice]);
  const ladderGrid = useMemo(() => ladderTicks.map((t) => t.price), [ladderTicks]);
  const ladderId = useMemo(() => computeLadderId(centerPrice, ladderGrid), [centerPrice, ladderGrid]);

  const activeBatchNumber =
    mode === "testnet" && liveSnapshot ? liveSnapshot.currentBatch : recordedBatch.batch;
  const activeState: BatchStateName =
    mode === "testnet" && liveSnapshot ? liveSnapshot.state : replayState;

  // Countdown tick in replay OPEN state
  useEffect(() => {
    if (mode !== "replay" || replayState !== "OPEN") return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? PROTOCOL_CONSTANTS.BATCH_WINDOW_SEC : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mode, replayState]);

  const parsedLots = Math.max(1, Math.min(Number.parseInt(lotsInput || "0", 10) || 1, 1_000_000));
  const selectedTick = ladderTicks[selectedLevel] ?? ladderTicks[16];
  const requiredEscrowQuote = parsedLots * selectedTick.price;

  const pushLog = (entry: string) => {
    setActionLog((prev) => [`[${new Date().toISOString().slice(11, 19)} UTC] ${entry}`, ...prev].slice(0, 8));
  };

  // Sync replay batch selection
  const handleSelectReplayBatch = (idx: number) => {
    setReplayIndex(idx);
    const b = RECORDED_24_BATCHES[idx];
    setReplayState(b.status === "SETTLED" ? "SETTLED" : "REFUNDING");
    setReplayClearingStep(6);
    setSelectedLevel(b.kStar > 0 ? b.kStar : 16);
    setSecondsLeft(45);
  };

  // Load live BSC Testnet market state
  const handleLoadLiveMarket = async () => {
    if (!isAddress(marketAddressInput)) {
      setLiveStatusMsg("Enter a valid 0x TwoSidedMarket contract address on BSC Testnet (chain 97).");
      return;
    }
    try {
      setLiveStatusMsg("Querying BSC Testnet (chain 97) RPC...");
      const snap = await readLiveMarketState(marketAddressInput);
      setLiveSnapshot(snap);
      setLiveStatusMsg(
        `Connected to TwoSidedMarket ${shortenHash(snap.marketAddress, 8, 6)} · Batch #${snap.currentBatch} (${snap.state}).`
      );
      pushLog(`Loaded live chain 97 Batch #${snap.currentBatch} (${snap.state}, bids=${snap.bidCount}, asks=${snap.askCount}).`);
    } catch (err) {
      setLiveStatusMsg(
        err instanceof Error ? `RPC read failed: ${err.message}` : "Failed to read contract on chain 97."
      );
    }
  };

  // Submit encrypted order
  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isEncrypting) return;

    setIsEncrypting(true);
    setEncryptProgress(12);
    setTicketNotice(
      `Encrypting (euint64 q=${formatLots(parsedLots)}, euint8 L=${selectedLevel}) via ${wasmStatus.mode} WASM...`
    );

    const stepMs = wasmStatus.isolated ? 140 : 240;
    for (const pct of [34, 61, 86, 100]) {
      await new Promise((r) => window.setTimeout(r, stepMs));
      setEncryptProgress(pct);
    }

    const mockHandle = `0x${Array.from({ length: 8 }, (_, i) =>
      ((parsedLots + selectedLevel * 17 + activeBatchNumber * 31 + i * 13) % 256)
        .toString(16)
        .padStart(2, "0")
    ).join("")}`;

    if (mode === "testnet" && wallet && isAddress(marketAddressInput)) {
      try {
        const tx = buildSubmitOrderTx({
          marketAddress: marketAddressInput as Address,
          side,
          ladderId,
          maxBatchId: BigInt(activeBatchNumber + 1),
          encryptedQuantity: `0x${mockHandle.slice(2).padEnd(64, "0")}` as Hex,
          encryptedLimit: `0x${selectedLevel.toString(16).padStart(64, "0")}` as Hex,
          inputProof: "0x" as Hex,
        });
        setTicketNotice(
          `Prepared ${side === "buy" ? "submitBuy" : "submitSell"} calldata (${tx.data.slice(0, 18)}...) with 0.0001 BNB fee. Connect Zama relayer proof generator to broadcast on chain 97.`
        );
        pushLog(
          `Encoded ${side === "buy" ? "submitBuy" : "submitSell"} for Batch #${activeBatchNumber} (ladderId=${shortenHash(ladderId)}).`
        );
      } catch (err) {
        setTicketNotice(err instanceof Error ? err.message : "Failed to encode order transaction.");
      }
      setIsEncrypting(false);
      return;
    }

    const newId = (orders[0]?.id ?? 100) + 1;
    const record: LocalOrderRecord = {
      id: newId,
      batch: activeBatchNumber,
      side,
      lots: parsedLots,
      limitLevel: selectedLevel,
      limitPrice: selectedTick.price,
      escrowLabel:
        side === "buy"
          ? `${formatLots(requiredEscrowQuote)} cUSDC`
          : `${formatLots(parsedLots)} lots cWBNB`,
      ciphertextHandle: shortenHash(mockHandle, 6, 4),
      claimed: false,
      decryptedFill: null,
      decryptedRefund: null,
      viewers: [],
      mode,
    };

    setOrders((prev) => [record, ...prev]);
    setSelectedOrderId(newId);
    setTicketNotice(
      `Order #${newId} routed into Batch #${activeBatchNumber} (${side === "buy" ? "submitBuy" : "submitSell"} · 0.0001 BNB fee · ciphertext handle ${record.ciphertextHandle}).`
    );
    pushLog(
      `Submitted encrypted ${side.toUpperCase()} Order #${newId} into Batch #${activeBatchNumber} (q & L hidden on-chain).`
    );
    setIsEncrypting(false);
  };

  // Manual permissionless state-machine advancement (proving zero keeper dependency)
  const handleManualAdvance = (action: "roll" | "clearStep" | "settle" | "abort") => {
    if (action === "roll") {
      setReplayState("OPEN");
      setReplayClearingStep(0);
      setSecondsLeft(PROTOCOL_CONSTANTS.BATCH_WINDOW_SEC);
      pushLog(`Manual roll() invoked — Batch #${activeBatchNumber} window opened (60s).`);
      return;
    }
    if (action === "clearStep") {
      if (replayState === "OPEN") {
        setReplayState("CLEARING");
        setReplayClearingStep(1);
        pushLog(`Manual clearStep(${activeBatchNumber}) · Phase 0 complete (7.59M HCU <= 15M).`);
      } else if (replayState === "CLEARING" && replayClearingStep < 6) {
        const nextStep = replayClearingStep + 1;
        setReplayClearingStep(nextStep);
        const phaseMeta = CLEARING_PHASES[nextStep - 1];
        if (nextStep >= 6) {
          setReplayState("DECRYPTING");
          pushLog(
            `Manual clearStep(${activeBatchNumber}) · ${phaseMeta.label} complete. 6 handles published -> DECRYPTING.`
          );
        } else {
          pushLog(`Manual clearStep(${activeBatchNumber}) · ${phaseMeta.label} (${phaseMeta.hcu}).`);
        }
      }
      return;
    }
    if (action === "settle") {
      const outcome = recordedBatch.status;
      setReplayState(outcome);
      setReplayClearingStep(6);
      pushLog(
        outcome === "SETTLED"
          ? `Manual settle(${activeBatchNumber}) verified KMS signatures: ok=true, k*=${recordedBatch.kStar}, p*=${formatUsdPrice(recordedBatch.clearingPrice)}, T=${formatLots(recordedBatch.volumeLots)} lots.`
          : `Manual settle(${activeBatchNumber}) verified KMS signatures: ok=false (${recordedBatch.scenario}) -> REFUNDING.`
      );
      return;
    }
    if (action === "abort") {
      setReplayState("REFUNDING");
      pushLog(
        `Permissionless abort(${activeBatchNumber}) triggered (closeAt + 3600s liveness escape) -> REFUNDING 100% principal.`
      );
    }
  };

  // Claim & user-decrypt order fill/refund
  const handleClaimAndDecrypt = (orderId: number) => {
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id !== orderId) return o;
        const batch = RECORDED_24_BATCHES.find((b) => b.batch === o.batch) ?? recordedBatch;
        if (batch.status === "REFUNDING" || replayState === "REFUNDING") {
          return {
            ...o,
            claimed: true,
            decryptedFill: 0,
            decryptedRefund: o.escrowLabel,
          };
        }
        const eligible =
          o.side === "buy" ? o.limitLevel >= batch.kStar : o.limitLevel <= batch.kStar;
        const isMarginal = o.limitLevel === batch.kStar;
        const fill = !eligible ? 0 : isMarginal ? Math.floor(o.lots * 0.72) : o.lots;
        const refundText =
          o.side === "buy"
            ? `${formatLots(Math.max(0, o.lots * o.limitPrice - fill * batch.clearingPrice))} cUSDC`
            : `${formatLots(o.lots - fill)} lots cWBNB`;
        return {
          ...o,
          claimed: true,
          decryptedFill: fill,
          decryptedRefund: refundText,
        };
      })
    );
    pushLog(
      `claim([${orderId}]) executed: 2 encrypted ERC-7984 transfers delivered (fill + refund). User-decrypted locally via owner ACL.`
    );
  };

  // Grant viewer access (calls `disclose(orderId, viewer)` on-chain)
  const handleGrantViewerAccess = async () => {
    if (!isAddress(viewerInput)) {
      pushLog("Viewer address invalid — enter a checksummed 0x address.");
      return;
    }
    const targetOrder = orders.find((o) => o.id === selectedOrderId);
    if (!targetOrder) return;
    if (targetOrder.viewers.length >= PROTOCOL_CONSTANTS.MAX_VIEWERS_PER_ORDER) {
      pushLog(`Order #${targetOrder.id} already reached MAX_VIEWERS (3) on-chain limit.`);
      return;
    }
    if (targetOrder.viewers.some((v) => v.toLowerCase() === viewerInput.toLowerCase())) {
      pushLog(`Viewer ${shortenHash(viewerInput)} already authorized on Order #${targetOrder.id}.`);
      return;
    }

    if (mode === "testnet" && wallet && isAddress(marketAddressInput)) {
      try {
        const tx = buildGrantViewerAccessTx(
          marketAddressInput as Address,
          BigInt(targetOrder.id),
          viewerInput as Address
        );
        const hash = await sendPreparedTransaction(wallet.address, tx);
        pushLog(`disclose(${targetOrder.id}, ${shortenHash(viewerInput)}) sent: ${shortenHash(hash)}.`);
      } catch (err) {
        pushLog(err instanceof Error ? `disclose() failed: ${err.message}` : "disclose() cancelled.");
        return;
      }
    }

    setOrders((prev) =>
      prev.map((o) =>
        o.id === targetOrder.id ? { ...o, viewers: [...o.viewers, viewerInput] } : o
      )
    );
    pushLog(
      `grantViewerAccess -> disclose(${targetOrder.id}, ${shortenHash(viewerInput)}) synced persistent FHE ACL (inputs + outputs).`
    );
  };

  // Funding helpers
  const handleMintAndWrapUsdc = async () => {
    const amountNum = Math.max(100, Math.round(Number(usdcMintAmount) || 50_000));
    if (mode === "testnet") {
      if (!wallet) {
        onConnectWallet();
        return;
      }
      const rawAmount = BigInt(amountNum) * 1_000_000n;
      const txs = buildFundingHelperTxs({
        recipient: wallet.address,
        usdcAmountRaw: rawAmount,
        cwBnbAddress: (isAddress(cwBnbAddressInput)
          ? cwBnbAddressInput
          : CHAIN_97_ADDRESSES.WBNB) as Address,
        nativeBnbWei: parseEther("0.1"),
      });
      try {
        setFundingLog("Step 1/3: Sending USDCMock.mint() on BSC Testnet...");
        await sendPreparedTransaction(wallet.address, txs.mintUsdc);
        setFundingLog("Step 2/3: Approving cUSDCMock wrapper...");
        await sendPreparedTransaction(wallet.address, txs.approveUsdc);
        setFundingLog("Step 3/3: Wrapping into confidential cUSDCMock...");
        const wrapHash = await sendPreparedTransaction(wallet.address, txs.wrapUsdc);
        setFundingLog(`Shielded ${formatLots(amountNum)} cUSDCMock (${shortenHash(wrapHash)}).`);
      } catch (err) {
        setFundingLog(err instanceof Error ? err.message : "Testnet mint/wrap cancelled.");
      }
      return;
    }
    setWrappedUsdcBalance((b) => b + amountNum);
    setFundingLog(
      `Replay balance credited: +${formatLots(amountNum)} cUSDCMock (USDCMock.mint -> approve -> cUSDCMock.wrap).`
    );
    pushLog(`Shielded round-number ${formatLots(amountNum)} cUSDCMock before batch close.`);
  };

  const handleDepositAndWrapBnb = async () => {
    const bnbVal = Math.max(0.01, Number(tbnbWrapAmount) || 0.1);
    const lotsAdded = Math.round(bnbVal / PROTOCOL_CONSTANTS.LOT_SIZE_BNB);
    if (mode === "testnet") {
      if (!wallet) {
        onConnectWallet();
        return;
      }
      if (!isAddress(cwBnbAddressInput)) {
        setFundingLog("Paste the deployed ConfidentialWBNB address first to call depositAndWrap(to).");
        return;
      }
      try {
        const wei = parseEther(bnbVal.toFixed(6));
        const alignedWei = wei - (wei % PROTOCOL_CONSTANTS.CWBNB_RATE);
        const txs = buildFundingHelperTxs({
          recipient: wallet.address,
          usdcAmountRaw: 0n,
          cwBnbAddress: cwBnbAddressInput as Address,
          nativeBnbWei: alignedWei,
        });
        const hash = await sendPreparedTransaction(wallet.address, txs.depositAndWrapBnb);
        setFundingLog(`depositAndWrap(${bnbVal} tBNB) confirmed: ${shortenHash(hash)}.`);
      } catch (err) {
        setFundingLog(err instanceof Error ? err.message : "depositAndWrap cancelled.");
      }
      return;
    }
    setWrappedBnbLots((l) => l + lotsAdded);
    setFundingLog(
      `Replay balance credited: +${formatLots(lotsAdded)} lots cWBNB via single-tx depositAndWrap(${bnbVal} tBNB).`
    );
    pushLog(`Wrapped ${bnbVal} tBNB -> ${formatLots(lotsAdded)} lots cWBNB in one transaction.`);
  };

  return (
    <div className="desk-layout">
      {/* Mode & Transparency Disclosure Strip */}
      <section className="mode-banner" aria-label="Session mode and disclosure">
        <div className="mode-banner-main">
          <span className={mode === "replay" ? "badge badge-gold" : "badge badge-blue"}>
            {mode === "replay" ? "RECORDED 24-BATCH REPLAY" : "LIVE BSC TESTNET (CHAIN 97)"}
          </span>
          <p className="banner-copy">
            {mode === "replay"
              ? "Replaying the exact 24 consecutive two-sided FHE batches verified in ContinuousBatchesTest (53,895 lots, 0 dust). Switch to BSC Testnet (Chain 97) to connect a live TwoSidedMarket deployment."
              : liveStatusMsg}
          </p>
        </div>
        <p className="banner-disclosure">
          Demo liquidity note: testnet demo market-maker wallets are self-operated; if a batch contains only your order plus demo wallets, the operator can infer your size by subtracting known orders from public totals.
        </p>
      </section>

      {!wasmStatus.isolated && (
        <section className="isolation-notice" role="status">
          <strong>Single-Thread WASM Fallback Active:</strong> {wasmStatus.detail}
        </section>
      )}

      {/* Live Contract Address Input (Testnet Mode only) */}
      {mode === "testnet" && (
        <section className="panel compact-panel" aria-label="BSC Testnet contract targets">
          <div className="testnet-connect-grid">
            <label className="field-inline">
              <span>TwoSidedMarket (Chain 97)</span>
              <input
                type="text"
                className="input mono"
                placeholder="0x... deployed TwoSidedMarket clone"
                value={marketAddressInput}
                onChange={(e) => setMarketAddressInput(e.target.value.trim())}
              />
            </label>
            <label className="field-inline">
              <span>ConfidentialWBNB (Chain 97)</span>
              <input
                type="text"
                className="input mono"
                placeholder="0x... deployed ConfidentialWBNB"
                value={cwBnbAddressInput}
                onChange={(e) => setCwBnbAddressInput(e.target.value.trim())}
              />
            </label>
            <button type="button" className="btn btn-primary" onClick={handleLoadLiveMarket}>
              Read Chain 97 State
            </button>
          </div>
          <div className="address-chips mono">
            <span>cUSDCMock: {shortenHash(CHAIN_97_ADDRESSES.cUSDCMock, 8, 6)}</span>
            <span>USDCMock: {shortenHash(CHAIN_97_ADDRESSES.USDCMock, 8, 6)}</span>
            <span>WBNB: {shortenHash(CHAIN_97_ADDRESSES.WBNB, 8, 6)}</span>
            <span>HCULimit: 20M tx / 5M depth</span>
          </div>
        </section>
      )}

      {/* Batch Lifecycle & State Machine Header */}
      <section className="panel batch-strip" aria-label="Current batch telemetry and state machine">
        <div className="batch-strip-top">
          <div className="batch-id-group">
            <div>
              <div className="muted-label">Active Batch</div>
              <div className="metric-lg mono">
                Batch #{activeBatchNumber}
                <span className={`state-tag state-${activeState.toLowerCase()}`}>{activeState}</span>
              </div>
            </div>
            <div>
              <div className="muted-label">Window Countdown</div>
              <div className="metric-lg mono">
                {activeState === "OPEN" ? `${secondsLeft}s / 60s` : "Window Closed"}
              </div>
            </div>
            <div>
              <div className="muted-label">Quorum Gate (FHE)</div>
              <div className="metric-md mono">
                &ge; {PROTOCOL_CONSTANTS.MIN_FUNDED_PER_SIDE} funded bids &amp; asks
              </div>
            </div>
            <div>
              <div className="muted-label">Ladder Center / ID</div>
              <div className="metric-md mono">
                {formatUsdPrice(centerPrice)} · {shortenHash(ladderId, 8, 4)}
              </div>
            </div>
          </div>

          {mode === "replay" && (
            <div className="replay-scrubber">
              <label htmlFor="replay-batch-select" className="muted-label">
                Inspect Recorded Batch (1–24)
              </label>
              <select
                id="replay-batch-select"
                className="input mono"
                value={replayIndex}
                onChange={(e) => handleSelectReplayBatch(Number(e.target.value))}
              >
                {RECORDED_24_BATCHES.map((b, idx) => (
                  <option key={b.batch} value={idx}>
                    #{b.batch} · {b.scenario} ({b.status === "SETTLED" ? `p*=$${b.clearingPrice}, T=${b.volumeLots}` : "REFUNDED"})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* 5-Stage State Machine + 6-Step Clearing Sub-Bar */}
        <div className="lifecycle-track" aria-label="Batch state machine">
          {(["OPEN", "CLEARING", "DECRYPTING", "SETTLED", "REFUNDING"] as const).map((st) => {
            const isActive = activeState === st;
            return (
              <div key={st} className={isActive ? "stage-node active" : "stage-node"}>
                <span className="mono">{st}</span>
                <span className="stage-sub">
                  {st === "OPEN" && "60s encrypted admission"}
                  {st === "CLEARING" && `Step ${Math.min(replayClearingStep, 6)}/6 <= 15M HCU`}
                  {st === "DECRYPTING" && "6 public handles -> KMS"}
                  {st === "SETTLED" && "Uniform p*, exact 0 dust"}
                  {st === "REFUNDING" && "T=0 / <3 quorum / 1h abort"}
                </span>
              </div>
            );
          })}
        </div>

        <div className="clearing-steps-row" aria-label="Six-step clearing pipeline">
          {CLEARING_PHASES.map((p) => {
            const done = replayClearingStep > p.step || activeState === "SETTLED" || activeState === "DECRYPTING";
            const current = activeState === "CLEARING" && replayClearingStep === p.step;
            return (
              <div
                key={p.step}
                className={`clear-chip ${done ? "done" : ""} ${current ? "current" : ""}`}
              >
                <span className="mono">{p.label}</span>
                <span className="chip-hcu mono">{p.hcu}</span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Main 3-Column Trading Workspace */}
      <div className="desk-grid">
        {/* Column 1: 32-Level Price Ladder */}
        <section className="panel ladder-panel" aria-label="32-level confidential price ladder">
          <div className="panel-head">
            <h2>32-Level Price Ladder</h2>
            <span className="mono muted-inline">0.5% tick · click level to set limit</span>
          </div>
          <div className="ladder-summary-row mono">
            <span>Floor: {formatUsdPrice(ladderTicks[0].price)} (L0)</span>
            <span>Center: {formatUsdPrice(centerPrice)} (L16)</span>
            <span>Cap: {formatUsdPrice(ladderTicks[ladderTicks.length - 1].price)} (L31)</span>
          </div>

          <div className="ladder-list" role="listbox" aria-label="Price levels 31 down to 0">
            {[...ladderTicks].reverse().map((tick) => {
              const isSelected = tick.level === selectedLevel;
              const isClearing =
                activeState === "SETTLED" &&
                recordedBatch.status === "SETTLED" &&
                tick.level === recordedBatch.kStar;
              return (
                <button
                  key={tick.level}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`ladder-row ${isSelected ? "selected" : ""} ${
                    isClearing ? "clearing" : ""
                  } ${tick.isCenter ? "center-tick" : ""}`}
                  onClick={() => setSelectedLevel(tick.level)}
                >
                  <span className="mono tick-idx">L{String(tick.level).padStart(2, "0")}</span>
                  <span className="mono tick-price">{formatUsdPrice(tick.price)}</span>
                  <span className="mono tick-bps">
                    {tick.offsetBps >= 0 ? `+${tick.offsetBps}` : tick.offsetBps} bps
                  </span>
                  <span className="tick-state mono">
                    {isClearing
                      ? `p* CLEARED (${formatLots(recordedBatch.volumeLots)} lots)`
                      : activeState === "OPEN"
                        ? "ENCRYPTED [euint64]"
                        : tick.isCenter
                          ? "CENTER"
                          : "SEALED"}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Column 2: Encrypted Order Ticket + Funding Helper */}
        <div className="desk-middle-col">
          <section className="panel" aria-label="Encrypted order submission">
            <div className="panel-head">
              <h2>Confidential Order Ticket</h2>
              <span className="mono muted-inline">
                {sdkWarmState === "ready" ? "TFHE keys warm" : "Warming keys..."}
              </span>
            </div>

            <form className="order-form" onSubmit={handleSubmitOrder}>
              <div className="side-toggle" role="group" aria-label="Order side">
                <button
                  type="button"
                  className={side === "buy" ? "side-btn buy active" : "side-btn buy"}
                  aria-pressed={side === "buy"}
                  onClick={() => setSide("buy")}
                >
                  Buy cWBNB (submitBuy)
                </button>
                <button
                  type="button"
                  className={side === "sell" ? "side-btn sell active" : "side-btn sell"}
                  aria-pressed={side === "sell"}
                  onClick={() => setSide("sell")}
                >
                  Sell cWBNB (submitSell)
                </button>
              </div>

              <div className="route-preview mono">
                Routes automatically into <strong>Batch #{activeBatchNumber}</strong>
                {activeState === "OPEN" ? ` (${secondsLeft}s left in window)` : " (auto-rolls next batch)"}
              </div>

              <div className="form-row">
                <label htmlFor="order-lots">Quantity (integer lots · 1 lot = 10^-6 BNB)</label>
                <input
                  id="order-lots"
                  type="number"
                  min={1}
                  max={1000000}
                  step={1}
                  className="input mono"
                  value={lotsInput}
                  onChange={(e) => setLotsInput(e.target.value)}
                />
                <div className="quick-chips">
                  {[25, 60, 150, 500].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className="chip-btn mono"
                      onClick={() => setLotsInput(String(preset))}
                    >
                      {preset} lots
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-row">
                <label htmlFor="order-limit">Limit Price Level (encrypted euint8 L)</label>
                <select
                  id="order-limit"
                  className="input mono"
                  value={selectedLevel}
                  onChange={(e) => setSelectedLevel(Number(e.target.value))}
                >
                  {ladderTicks.map((t) => (
                    <option key={t.level} value={t.level}>
                      L{String(t.level).padStart(2, "0")} — {formatUsdPrice(t.price)} ({t.offsetBps >= 0 ? "+" : ""}
                      {t.offsetBps} bps)
                    </option>
                  ))}
                </select>
              </div>

              <div className="order-breakdown mono">
                <div>
                  <span>Base Equivalent</span>
                  <span>{formatBnbFromLots(parsedLots)} cWBNB</span>
                </div>
                <div>
                  <span>Encrypted Escrow (need)</span>
                  <span>
                    {side === "buy"
                      ? `${formatLots(requiredEscrowQuote)} raw cUSDC`
                      : `${formatLots(parsedLots)} lots cWBNB`}
                  </span>
                </div>
                <div>
                  <span>Keeper Fee (plain msg.value)</span>
                  <span>0.0001 BNB (1e14 wei)</span>
                </div>
                <div>
                  <span>Client Encryption Estimate</span>
                  <span>{wasmStatus.estimatedEncryptSec} ({wasmStatus.mode})</span>
                </div>
              </div>

              {(isEncrypting || encryptProgress > 0) && (
                <div className="progress-box" aria-live="polite">
                  <div className="progress-header mono">
                    <span>TFHE Input Proof (euint64 q, euint8 L)</span>
                    <span>{encryptProgress}%</span>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${encryptProgress}%` }} />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={isEncrypting}
                className={`btn btn-block ${side === "buy" ? "btn-bid" : "btn-ask"}`}
              >
                {isEncrypting
                  ? "Encrypting Ciphertext..."
                  : side === "buy"
                    ? `Encrypt & Submit Buy (${formatUsdPrice(selectedTick.price)})`
                    : `Encrypt & Submit Sell (${formatUsdPrice(selectedTick.price)})`}
              </button>

              {ticketNotice && (
                <p className="inline-feedback" role="status">
                  {ticketNotice}
                </p>
              )}
            </form>
          </section>

          {/* Testnet Funding & Shielding Helper */}
          <section className="panel" aria-label="Testnet funding and confidential wrapping">
            <div className="panel-head">
              <h2>Testnet Funding &amp; Shielding</h2>
              <span className="mono muted-inline">ERC-7984 Wrapper</span>
            </div>
            <p className="privacy-tip">
              Privacy note: ERC-20 wrap amounts are public on-chain. Shield round numbers well before the batch window so observers cannot deduce your exact order budget.
            </p>
            <div className="balance-strip mono">
              <span>Shielded Quote: {formatLots(wrappedUsdcBalance)} cUSDC</span>
              <span>Shielded Base: {formatLots(wrappedBnbLots)} lots cWBNB</span>
            </div>

            <div className="funding-grid">
              <div className="funding-box">
                <label htmlFor="mint-usdc-input">Mint USDCMock &rarr; Wrap cUSDCMock</label>
                <div className="input-action-row">
                  <input
                    id="mint-usdc-input"
                    type="number"
                    min={1000}
                    step={1000}
                    className="input mono"
                    value={usdcMintAmount}
                    onChange={(e) => setUsdcMintAmount(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" onClick={handleMintAndWrapUsdc}>
                    Mint &amp; Wrap
                  </button>
                </div>
              </div>

              <div className="funding-box">
                <label htmlFor="wrap-bnb-input">tBNB &rarr; depositAndWrap() cWBNB</label>
                <div className="input-action-row">
                  <input
                    id="wrap-bnb-input"
                    type="number"
                    min={0.01}
                    step={0.05}
                    className="input mono"
                    value={tbnbWrapAmount}
                    onChange={(e) => setTbnbWrapAmount(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" onClick={handleDepositAndWrapBnb}>
                    depositAndWrap
                  </button>
                </div>
              </div>
            </div>
            {fundingLog && (
              <p className="inline-feedback mono" role="status">
                {fundingLog}
              </p>
            )}
          </section>
        </div>

        {/* Column 3: Positions, Claim, Viewer ACL & Permissionless Advance */}
        <div className="desk-right-col">
          <section className="panel" aria-label="Order receipts, decryption, and viewer access">
            <div className="panel-head">
              <h2>Receipts, Claim &amp; Viewer ACL</h2>
              <span className="mono muted-inline">Owner Decryption</span>
            </div>

            <div className="receipts-list">
              {orders.map((ord) => (
                <article
                  key={ord.id}
                  className={ord.id === selectedOrderId ? "receipt-card selected" : "receipt-card"}
                  onClick={() => setSelectedOrderId(ord.id)}
                >
                  <div className="receipt-top mono">
                    <span>
                      Order #{ord.id} · Batch #{ord.batch} ·{" "}
                      <strong className={ord.side === "buy" ? "text-bid" : "text-ask"}>
                        {ord.side.toUpperCase()}
                      </strong>
                    </span>
                    <span className="muted-inline">Handle {ord.ciphertextHandle}</span>
                  </div>
                  <div className="receipt-meta mono">
                    <span>Size: {formatLots(ord.lots)} lots @ L{ord.limitLevel} ({formatUsdPrice(ord.limitPrice)})</span>
                    <span>Escrow: {ord.escrowLabel}</span>
                  </div>

                  {ord.claimed ? (
                    <div className="decrypted-box mono">
                      <span>Decrypted Fill: {formatLots(ord.decryptedFill ?? 0)} lots</span>
                      <span>Decrypted Refund: {ord.decryptedRefund}</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleClaimAndDecrypt(ord.id);
                      }}
                    >
                      Claim &amp; User-Decrypt Fill/Refund
                    </button>
                  )}

                  {ord.viewers.length > 0 && (
                    <div className="viewer-tags mono">
                      Viewers ({ord.viewers.length}/3):{" "}
                      {ord.viewers.map((v) => shortenHash(v, 6, 4)).join(", ")}
                    </div>
                  )}
                </article>
              ))}
            </div>

            <div className="viewer-grant-box">
              <label htmlFor="viewer-addr">
                Grant Authorized Viewer (Order #{selectedOrderId} · calls <code>disclose(id, viewer)</code>)
              </label>
              <div className="input-action-row">
                <input
                  id="viewer-addr"
                  type="text"
                  className="input mono"
                  value={viewerInput}
                  onChange={(e) => setViewerInput(e.target.value.trim())}
                  placeholder="0x viewer / auditor wallet"
                />
                <button type="button" className="btn btn-primary btn-sm" onClick={handleGrantViewerAccess}>
                  grantViewerAccess
                </button>
              </div>
              <p className="privacy-tip">
                Unwrap guidance: split unwraps into separate round amounts across delayed blocks before calling <code>finalizeUnwrap()</code> so public ERC-20 withdrawals cannot be matched back to a single batch fill.
              </p>
            </div>
          </section>

          {/* Permissionless Manual Advance (No Keeper Dependency) */}
          <section className="panel" aria-label="Permissionless manual contract advancement">
            <div className="panel-head">
              <h2>Permissionless Manual Advance</h2>
              <span className="mono muted-inline">Zero Keeper Dependency</span>
            </div>
            <p className="panel-subcopy">
              Anyone can advance the state machine directly if the autonomous keeper is offline. Keepers earn pull credits from the 0.0001 BNB fee; after 1 hour (`closeAt + 3600s`), anyone can call <code>abort()</code> for 100% principal return.
            </p>
            <div className="advance-buttons">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleManualAdvance("roll")}>
                1. roll()
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleManualAdvance("clearStep")}
              >
                2. clearStep() ({Math.min(replayClearingStep, 6)}/6)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleManualAdvance("settle")}
              >
                3. settle()
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => handleManualAdvance("abort")}
              >
                abort() (1h timeout)
              </button>
            </div>

            <div className="event-log mono" aria-label="Execution log">
              {actionLog.length === 0 ? (
                <div className="muted-inline">No manual transitions triggered yet in this session.</div>
              ) : (
                actionLog.map((line, i) => <div key={i}>{line}</div>)
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
