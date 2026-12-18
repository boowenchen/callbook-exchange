import { useEffect, useMemo, useState } from "react";
import { isAddress, parseEther, type Address } from "viem";
import {
  CHAIN_97_ADDRESSES,
  PROTOCOL_CONSTANTS,
  type BatchStateName,
} from "../contracts/abi";
import { RECORDED_24_BATCHES, type RecordedBatch } from "../data/batches24";
import type { BrowserFheSession, LiveFheSdkStatus } from "../lib/fheSdk";
import type { WasmThreadingStatus } from "../lib/isolation";
import {
  buildLadderTicks,
  buildTicksFromOnChainPrices,
  computeLadderId,
  formatBnbFromLots,
  formatLots,
  formatRawUsdc,
  formatUsdPrice,
  shortenHash,
} from "../lib/ladder";
import {
  buildAbortTx,
  buildClaimRefundTx,
  buildClaimTx,
  buildClearStepTx,
  buildFundingHelperTxs,
  buildGrantViewerAccessTx,
  buildRollTx,
  buildSettleTx,
  buildSubmitOrderTx,
  readLiveBatchHandles,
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
  fheSession: BrowserFheSession | null;
  liveFheSdkStatus: LiveFheSdkStatus;
  liveFheSdkError: string | null;
  onInitFheSdk: (relayerUrl?: string) => Promise<void>;
  wallet: WalletSession | null;
  onConnectWallet: () => void;
  onSwitchTestnet: () => void;
}

export function TradingDesk({
  mode,
  wasmStatus,
  fheSession,
  liveFheSdkStatus,
  liveFheSdkError,
  onInitFheSdk,
  wallet,
  onConnectWallet,
  onSwitchTestnet,
}: TradingDeskProps) {
  // Replay state
  const [replayIndex, setReplayIndex] = useState<number>(0); // 0..23 -> Batch 1..24
  const [replayState, setReplayState] = useState<BatchStateName>("OPEN");
  const [replayClearingStep, setReplayClearingStep] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState<number>(42);

  // Live Testnet market addresses (pre-populated with live Chain 97 deployment, block 149,224,316)
  const [marketAddressInput, setMarketAddressInput] = useState<string>(CHAIN_97_ADDRESSES.TwoSidedMarket);
  const [cwBnbAddressInput, setCwBnbAddressInput] = useState<string>(CHAIN_97_ADDRESSES.ConfidentialWBNB);
  const [relayerUrlInput, setRelayerUrlInput] = useState<string>("https://relayer.testnet.zama.org");
  const [isEncryptingOrder, setIsEncryptingOrder] = useState<boolean>(false);
  const [liveSnapshot, setLiveSnapshot] = useState<LiveMarketSnapshot | null>(null);
  const [liveStatusMsg, setLiveStatusMsg] = useState<string>(
    `Live on BSC Testnet (Chain 97, block 149,224,316): TwoSidedMarket ${CHAIN_97_ADDRESSES.TwoSidedMarket}, ConfidentialWBNB ${CHAIN_97_ADDRESSES.ConfidentialWBNB}, MarketFactory ${CHAIN_97_ADDRESSES.MarketFactory}. Click "Read Chain 97 State" to query the live book.`
  );

  // Order ticket state
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [lotsInput, setLotsInput] = useState<string>("60");
  const [selectedLevel, setSelectedLevel] = useState<number>(20);
  const [ticketNotice, setTicketNotice] = useState<string | null>(null);

  // Funding / wrapper state (unified whole USDC -> raw micro-USDC 10^6 scaling across both modes, RT-09)
  const [usdcWholeAmount, setUsdcWholeAmount] = useState<string>("50");
  const [tbnbWrapAmount, setTbnbWrapAmount] = useState<string>("0.10");
  const [fundingLog, setFundingLog] = useState<string | null>(null);
  const [wrappedUsdcRawBalance, setWrappedUsdcRawBalance] = useState<number>(120_000_000); // $120.00 = 120,000,000 raw cUSDC
  const [wrappedBnbLots, setWrappedBnbLots] = useState<number>(100_000); // 0.10 BNB = 100,000 lots

  // Replay order records & viewer ACL state
  const [orders, setOrders] = useState<LocalOrderRecord[]>([
    {
      id: 101,
      batch: 1,
      side: "buy",
      lots: 45,
      limitLevel: 20,
      limitPrice: 612,
      escrowLabel: formatRawUsdc(45 * 612),
      ciphertextHandle: "replay-sample-0x7f3a",
      claimed: false,
      decryptedFill: null,
      decryptedRefund: null,
      viewers: [],
      mode: "replay",
    },
  ]);
  const [viewerInput, setViewerInput] = useState<string>("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  const [selectedOrderId, setSelectedOrderId] = useState<number>(101);
  const [liveClaimOrderIdInput, setLiveClaimOrderIdInput] = useState<string>("0");
  const [actionLog, setActionLog] = useState<string[]>([]);

  const recordedBatch: RecordedBatch = RECORDED_24_BATCHES[replayIndex];

  // RT-08: Use on-chain liveSnapshot.prices & liveSnapshot.ladderId directly in Testnet mode; never recompute!
  const isLiveSnapshotActive = mode === "testnet" && liveSnapshot !== null && liveSnapshot.prices.length > 0;

  const ladderTicks = useMemo(() => {
    if (isLiveSnapshotActive && liveSnapshot) {
      return buildTicksFromOnChainPrices(liveSnapshot.prices);
    }
    return buildLadderTicks(recordedBatch.ladderCenter, PROTOCOL_CONSTANTS.K);
  }, [isLiveSnapshotActive, liveSnapshot, recordedBatch.ladderCenter]);

  const centerPrice = useMemo(() => {
    if (isLiveSnapshotActive && liveSnapshot) {
      return liveSnapshot.prices[Math.floor(liveSnapshot.prices.length / 2)];
    }
    return recordedBatch.ladderCenter;
  }, [isLiveSnapshotActive, liveSnapshot, recordedBatch.ladderCenter]);

  const ladderId = useMemo(() => {
    if (isLiveSnapshotActive && liveSnapshot) {
      return liveSnapshot.ladderId;
    }
    return computeLadderId(
      recordedBatch.ladderCenter,
      ladderTicks.map((t) => t.price)
    );
  }, [isLiveSnapshotActive, liveSnapshot, recordedBatch.ladderCenter, ladderTicks]);

  const activeBatchNumber =
    mode === "testnet" && liveSnapshot ? liveSnapshot.currentBatch : recordedBatch.batch;
  const activeState: BatchStateName =
    mode === "testnet" && liveSnapshot ? liveSnapshot.state : replayState;

  // Keep selectedLevel within live ladder length (handles non-32 ladders cleanly, RT-08)
  useEffect(() => {
    if (selectedLevel >= ladderTicks.length) {
      setSelectedLevel(Math.max(0, Math.floor(ladderTicks.length / 2)));
    }
  }, [ladderTicks.length, selectedLevel]);

  // Countdown tick in replay OPEN state
  useEffect(() => {
    if (mode !== "replay" || replayState !== "OPEN") return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? PROTOCOL_CONSTANTS.BATCH_WINDOW_SEC : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [mode, replayState]);

  const parsedLots = Math.max(1, Math.min(Number.parseInt(lotsInput || "0", 10) || 1, 1_000_000));
  const selectedTick = ladderTicks[selectedLevel] ?? ladderTicks[Math.floor(ladderTicks.length / 2)] ?? {
    level: 0,
    price: centerPrice,
    offsetBps: 0,
    isCenter: true,
  };
  const requiredEscrowQuoteRaw = parsedLots * selectedTick.price;

  // RT-04 fail-closed gate for Live Testnet encrypted order submission
  const liveSubmitBlockReason = useMemo(() => {
    if (mode !== "testnet") return null;
    if (liveFheSdkStatus !== "ready" || !fheSession) {
      return "Live encrypted order submission is fail-closed until @zama-fhe/sdk (chain 97) is initialized above (zero mock handles or empty 0x proofs are ever broadcast).";
    }
    if (!wallet) return "Connect an EIP-1193 wallet on BSC Testnet (chain 97).";
    if (!wallet.isTestnet97) return `Switch wallet from chain ${wallet.chainId} to BSC Testnet (chain 97).`;
    if (!isAddress(marketAddressInput) || !liveSnapshot) {
      return "Load a deployed TwoSidedMarket address on chain 97 first.";
    }
    if (isEncryptingOrder) {
      return "Encrypting (euint64 q, euint8 L) and requesting Zama relayer input proof...";
    }
    return null;
  }, [mode, liveFheSdkStatus, fheSession, wallet, marketAddressInput, liveSnapshot, isEncryptingOrder]);

  const pushLog = (entry: string) => {
    setActionLog((prev) => [`[${new Date().toISOString().slice(11, 19)} UTC] ${entry}`, ...prev].slice(0, 8));
  };

  const requireChain97Wallet = (): WalletSession | null => {
    if (!wallet) {
      onConnectWallet();
      pushLog("Wallet not connected — prompted EIP-1193 connection.");
      return null;
    }
    if (!wallet.isTestnet97) {
      onSwitchTestnet();
      pushLog(`Blocked tx on chain ${wallet.chainId} — switch to BSC Testnet (chain 97) required.`);
      return null;
    }
    return wallet;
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
        `Connected to TwoSidedMarket ${shortenHash(snap.marketAddress, 8, 6)} · Batch #${snap.currentBatch} (${snap.state}, K=${snap.prices.length}, ladderId=${shortenHash(snap.ladderId)}).`
      );
      pushLog(
        `Loaded live chain 97 Batch #${snap.currentBatch} (${snap.state}, K=${snap.prices.length}, bids=${snap.bidCount}, asks=${snap.askCount}).`
      );
    } catch (err) {
      setLiveStatusMsg(
        err instanceof Error ? `RPC read failed: ${err.message}` : "Failed to read contract on chain 97."
      );
    }
  };

  // Submit order: Replay mode simulates deterministically; Testnet mode uses real @zama-fhe/sdk encryption (RT-04)
  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();

    if (mode === "testnet") {
      if (liveSubmitBlockReason || !fheSession || !wallet || !liveSnapshot || !isAddress(marketAddressInput)) {
        setTicketNotice(
          liveSubmitBlockReason ??
            "Live FHE order submission requires an initialized @zama-fhe/sdk session on chain 97."
        );
        return;
      }
      const marketAddr = marketAddressInput as Address;
      setIsEncryptingOrder(true);
      setTicketNotice("Encrypting (euint64 q, euint8 L) via @zama-fhe/sdk Web Worker and requesting Zama relayer inputProof...");
      try {
        const encrypted = await fheSession.encryptOrder({
          marketAddress: marketAddr,
          traderAddress: wallet.address,
          lots: parsedLots,
          limitLevel: selectedLevel,
        });
        const tx = buildSubmitOrderTx({
          marketAddress: marketAddr,
          side,
          ladderId: liveSnapshot.ladderId,
          maxBatchId: BigInt(liveSnapshot.currentBatch + 1),
          encryptedQuantity: encrypted.encryptedQuantity,
          encryptedLimit: encrypted.encryptedLimit,
          inputProof: encrypted.inputProof,
        });
        setTicketNotice(
          `Encrypted in ${encrypted.encryptMs} ms. Confirm ${side === "buy" ? "submitBuy" : "submitSell"} (+0.0001 BNB fee) in wallet...`
        );
        const hash = await sendPreparedTransaction(wallet.address, tx);
        setTicketNotice(
          `[Chain 97] ${side === "buy" ? "submitBuy" : "submitSell"} broadcast: ${shortenHash(hash)} (encrypted in ${encrypted.encryptMs} ms).`
        );
        pushLog(
          `[Chain 97] Encrypted ${side.toUpperCase()} submitted (${formatLots(parsedLots)} lots @ L${selectedLevel}, tx ${shortenHash(hash)}).`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Encrypted order submission failed.";
        setTicketNotice(`[Chain 97] ${msg}`);
        pushLog(`[Chain 97] Encrypted submit failed: ${msg}`);
      } finally {
        setIsEncryptingOrder(false);
      }
      return;
    }

    // Deterministic Offline Replay Mode only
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
          ? formatRawUsdc(requiredEscrowQuoteRaw)
          : `${formatLots(parsedLots)} lots cWBNB`,
      ciphertextHandle: `replay-order-${newId}`,
      claimed: false,
      decryptedFill: null,
      decryptedRefund: null,
      viewers: [],
      mode: "replay",
    };

    setOrders((prev) => [record, ...prev]);
    setSelectedOrderId(newId);
    setTicketNotice(
      `[Replay] Recorded local order #${newId} into Batch #${activeBatchNumber} (${side === "buy" ? "submitBuy" : "submitSell"} · 0.0001 BNB fee · no chain tx sent).`
    );
    pushLog(
      `[Replay] Added simulated ${side.toUpperCase()} Order #${newId} (${formatLots(parsedLots)} lots @ L${selectedLevel}) in Batch #${activeBatchNumber}.`
    );
  };

  // Manual permissionless state-machine advancement
  const handleManualAdvance = async (action: "roll" | "clearStep" | "settle" | "abort") => {
    if (mode === "testnet") {
      const session = requireChain97Wallet();
      if (!session) return;
      if (!isAddress(marketAddressInput) || !liveSnapshot) {
        pushLog("Load a deployed TwoSidedMarket on chain 97 before sending live transactions.");
        return;
      }
      if (action === "settle") {
        if (!fheSession || liveFheSdkStatus !== "ready") {
          pushLog(
            "Initialize @zama-fhe/sdk (chain 97) first to fetch signed Zama KMS public-decryption proof for settle(), or run the autonomous keeper."
          );
          return;
        }
        const marketAddr = marketAddressInput as Address;
        const batchId = BigInt(liveSnapshot.currentBatch);
        try {
          pushLog(`[Chain 97] Reading 6 public handles for Batch #${batchId} and requesting KMS proof...`);
          const batchHandles = await readLiveBatchHandles(marketAddr, batchId);
          const decrypted = await fheSession.publicDecrypt(batchHandles);
          const tx = buildSettleTx(marketAddr, batchId, decrypted.cleartexts, decrypted.proof);
          const hash = await sendPreparedTransaction(session.address, tx);
          pushLog(
            `[Chain 97] settle(${batchId}) sent (${decrypted.decryptMs} ms publicDecrypt): ${shortenHash(hash)}.`
          );
        } catch (err) {
          pushLog(
            err instanceof Error ? `[Chain 97] settle() failed: ${err.message}` : "settle() cancelled."
          );
        }
        return;
      }
      const marketAddr = marketAddressInput as Address;
      const batchId = BigInt(liveSnapshot.currentBatch);
      try {
        const tx =
          action === "roll"
            ? buildRollTx(marketAddr)
            : action === "clearStep"
              ? buildClearStepTx(marketAddr, batchId)
              : buildAbortTx(marketAddr, batchId);
        const hash = await sendPreparedTransaction(session.address, tx);
        pushLog(`[Chain 97] ${action}(${action === "roll" ? "" : batchId.toString()}) sent: ${shortenHash(hash)}.`);
      } catch (err) {
        pushLog(err instanceof Error ? `[Chain 97] ${action}() failed: ${err.message}` : `${action}() cancelled.`);
      }
      return;
    }

    // Deterministic Offline Replay Mode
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

  // Claim & decrypt in Replay mode, or send real claim()/claimRefund() in Testnet mode (RT-04)
  const handleClaimAndDecrypt = async (orderId: number, refundOnly = false) => {
    if (mode === "testnet") {
      const session = requireChain97Wallet();
      if (!session) return;
      if (!isAddress(marketAddressInput)) {
        pushLog("Enter a deployed TwoSidedMarket address on chain 97 to call claim() / claimRefund().");
        return;
      }
      try {
        const marketAddr = marketAddressInput as Address;
        const tx = refundOnly
          ? buildClaimRefundTx(marketAddr, BigInt(orderId))
          : buildClaimTx(marketAddr, [BigInt(orderId)]);
        const hash = await sendPreparedTransaction(session.address, tx);
        pushLog(
          `[Chain 97] ${refundOnly ? `claimRefund(${orderId})` : `claim([${orderId}])`} sent: ${shortenHash(hash)}.`
        );
      } catch (err) {
        pushLog(err instanceof Error ? `[Chain 97] claim failed: ${err.message}` : "Claim cancelled.");
      }
      return;
    }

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
            ? formatRawUsdc(Math.max(0, o.lots * o.limitPrice - fill * batch.clearingPrice))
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
      `[Replay] claim([${orderId}]) simulated: 2 encrypted ERC-7984 transfers delivered (fill + refund).`
    );
  };

  // Grant viewer access (calls `disclose(orderId, viewer)` on-chain in Testnet mode with chainId=97 guard)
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

    if (mode === "testnet") {
      const session = requireChain97Wallet();
      if (!session) return;
      if (!isAddress(marketAddressInput)) {
        pushLog("Enter a deployed TwoSidedMarket address on chain 97 first.");
        return;
      }
      try {
        const tx = buildGrantViewerAccessTx(
          marketAddressInput as Address,
          BigInt(liveClaimOrderIdInput || "0"),
          viewerInput as Address
        );
        const hash = await sendPreparedTransaction(session.address, tx);
        pushLog(`[Chain 97] disclose(${liveClaimOrderIdInput || "0"}, ${shortenHash(viewerInput)}) sent: ${shortenHash(hash)}.`);
      } catch (err) {
        pushLog(err instanceof Error ? `[Chain 97] disclose() failed: ${err.message}` : "disclose() cancelled.");
      }
      return;
    }

    setOrders((prev) =>
      prev.map((o) =>
        o.id === targetOrder.id ? { ...o, viewers: [...o.viewers, viewerInput] } : o
      )
    );
    pushLog(
      `[Replay] grantViewerAccess -> disclose(${targetOrder.id}, ${shortenHash(viewerInput)}) synced owner/viewer ACL.`
    );
  };

  // Funding helpers — unified Whole USDC -> 10^6 raw cUSDC conversion in BOTH modes (RT-09)
  const handleMintAndWrapUsdc = async () => {
    const wholeUsdc = Math.max(1, Math.round(Number(usdcWholeAmount) || 50));
    const rawMicroUsdc = wholeUsdc * 1_000_000;
    if (mode === "testnet") {
      const session = requireChain97Wallet();
      if (!session) return;
      const txs = buildFundingHelperTxs({
        recipient: session.address,
        usdcAmountRaw: BigInt(rawMicroUsdc),
        cwBnbAddress: (isAddress(cwBnbAddressInput)
          ? cwBnbAddressInput
          : CHAIN_97_ADDRESSES.WBNB) as Address,
        nativeBnbWei: parseEther("0.1"),
      });
      try {
        setFundingLog(`Step 1/3: Sending USDCMock.mint(${wholeUsdc} USDC = ${formatLots(rawMicroUsdc)} raw)...`);
        await sendPreparedTransaction(session.address, txs.mintUsdc);
        setFundingLog("Step 2/3: Approving cUSDCMock wrapper...");
        await sendPreparedTransaction(session.address, txs.approveUsdc);
        setFundingLog("Step 3/3: Wrapping into confidential cUSDCMock...");
        const wrapHash = await sendPreparedTransaction(session.address, txs.wrapUsdc);
        setFundingLog(`Shielded ${formatRawUsdc(rawMicroUsdc)} (${shortenHash(wrapHash)}).`);
      } catch (err) {
        setFundingLog(err instanceof Error ? err.message : "Testnet mint/wrap cancelled.");
      }
      return;
    }
    setWrappedUsdcRawBalance((b) => b + rawMicroUsdc);
    setFundingLog(
      `[Replay] Shielded +${formatRawUsdc(rawMicroUsdc)} (USDCMock.mint -> approve -> cUSDCMock.wrap).`
    );
    pushLog(`[Replay] Shielded round-number ${formatRawUsdc(rawMicroUsdc)} before batch close.`);
  };

  const handleDepositAndWrapBnb = async () => {
    const bnbVal = Math.max(0.01, Number(tbnbWrapAmount) || 0.1);
    const lotsAdded = Math.round(bnbVal / PROTOCOL_CONSTANTS.LOT_SIZE_BNB);
    if (mode === "testnet") {
      const session = requireChain97Wallet();
      if (!session) return;
      if (!isAddress(cwBnbAddressInput)) {
        setFundingLog("Paste the deployed ConfidentialWBNB address first to call depositAndWrap(to).");
        return;
      }
      try {
        const wei = parseEther(bnbVal.toFixed(6));
        const alignedWei = wei - (wei % PROTOCOL_CONSTANTS.CWBNB_RATE);
        const txs = buildFundingHelperTxs({
          recipient: session.address,
          usdcAmountRaw: 0n,
          cwBnbAddress: cwBnbAddressInput as Address,
          nativeBnbWei: alignedWei,
        });
        const hash = await sendPreparedTransaction(session.address, txs.depositAndWrapBnb);
        setFundingLog(`depositAndWrap(${bnbVal} tBNB = ${formatLots(lotsAdded)} lots) confirmed: ${shortenHash(hash)}.`);
      } catch (err) {
        setFundingLog(err instanceof Error ? err.message : "depositAndWrap cancelled.");
      }
      return;
    }
    setWrappedBnbLots((l) => l + lotsAdded);
    setFundingLog(
      `[Replay] Credited +${formatLots(lotsAdded)} lots cWBNB via single-tx depositAndWrap(${bnbVal} tBNB).`
    );
    pushLog(`[Replay] Wrapped ${bnbVal} tBNB -> ${formatLots(lotsAdded)} lots cWBNB in one transaction.`);
  };

  // RT-04: Explicit setOperator() approval step for cUSDCMock and cWBNB
  const handleApproveOperators = async () => {
    if (mode === "replay") {
      setFundingLog("[Replay] Simulated setOperator(market, now + 30d) for both cUSDCMock and cWBNB.");
      pushLog("[Replay] ERC-7984 operator allowance granted for cUSDCMock and cWBNB.");
      return;
    }
    const session = requireChain97Wallet();
    if (!session) return;
    if (!isAddress(marketAddressInput) || !isAddress(cwBnbAddressInput)) {
      setFundingLog("Enter both TwoSidedMarket and ConfidentialWBNB addresses on chain 97 to call setOperator().");
      return;
    }
    const txs = buildFundingHelperTxs({
      recipient: session.address,
      usdcAmountRaw: 0n,
      cwBnbAddress: cwBnbAddressInput as Address,
      nativeBnbWei: 0n,
      marketAddress: marketAddressInput as Address,
    });
    try {
      setFundingLog("Step 1/2: Authorizing TwoSidedMarket as operator on cUSDCMock...");
      if (txs.approveOperatorQuote) {
        await sendPreparedTransaction(session.address, txs.approveOperatorQuote);
      }
      setFundingLog("Step 2/2: Authorizing TwoSidedMarket as operator on cWBNB...");
      if (txs.approveOperatorBase) {
        const h2 = await sendPreparedTransaction(session.address, txs.approveOperatorBase);
        setFundingLog(`Operator approvals confirmed on cUSDCMock & cWBNB (${shortenHash(h2)}).`);
      }
    } catch (err) {
      setFundingLog(err instanceof Error ? err.message : "setOperator() cancelled.");
    }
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
              ? `Offline deterministic replay of the 24 consecutive two-sided FHE batches verified in ContinuousBatchesTest (53,895 lots, 35,830,347 raw cUSDC = $35.83, 0 dust). Live BSC Testnet (Chain 97) deployment: TwoSidedMarket ${shortenHash(CHAIN_97_ADDRESSES.TwoSidedMarket, 8, 6)}, cWBNB ${shortenHash(CHAIN_97_ADDRESSES.ConfidentialWBNB, 8, 6)}, MarketFactory ${shortenHash(CHAIN_97_ADDRESSES.MarketFactory, 8, 6)} — switch to BSC Testnet (Chain 97) to query or trade live.`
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

      {/* Live Contract Address Input, Browser Zama SDK Init & E2E Flow Guide (Testnet Mode only) */}
      {mode === "testnet" && (
        <section className="panel compact-panel" aria-label="BSC Testnet contract targets and Zama SDK">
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

          <div className="testnet-connect-grid" style={{ marginTop: "0.75rem" }}>
            <label className="field-inline">
              <span>Zama Relayer Endpoint (Chain 97)</span>
              <input
                type="text"
                className="input mono"
                value={relayerUrlInput}
                onChange={(e) => setRelayerUrlInput(e.target.value.trim())}
                placeholder="https://relayer.testnet.zama.org"
              />
            </label>
            <div className="field-inline">
              <span>Browser FHE Runtime (@zama-fhe/sdk 3.9.2)</span>
              <div className="mono muted-inline">
                {liveFheSdkStatus === "ready" && fheSession
                  ? `Ready on Chain 97 (${fheSession.initMs} ms init · Web Worker offload)`
                  : liveFheSdkStatus === "loading"
                    ? "Downloading Zama FHE key & initializing Web Worker..."
                    : liveFheSdkStatus === "error"
                      ? `Init failed: ${liveFheSdkError ?? "relayer unreachable"}`
                      : "Not initialized (fail-closed until explicitly initialized)"}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={liveFheSdkStatus === "loading"}
              onClick={() => void onInitFheSdk(relayerUrlInput)}
            >
              {liveFheSdkStatus === "loading"
                ? "Initializing SDK..."
                : liveFheSdkStatus === "ready"
                  ? "Re-Initialize Zama SDK"
                  : "Initialize @zama-fhe/sdk (Chain 97)"}
            </button>
          </div>

          <div className="e2e-flow-guide">
            <div className="muted-label">End-to-End BSC Testnet (Chain 97) Flow</div>
            <ol className="e2e-steps mono">
              <li>Connect MetaMask/Rabby on BSC Testnet (Chain 97) and load deployed <code>TwoSidedMarket</code> + <code>ConfidentialWBNB</code> addresses.</li>
              <li>Mint/wrap <code>cUSDCMock</code> or <code>depositAndWrap()</code> tBNB, then click <code>Approve Market Operator</code> (<code>setOperator()</code>).</li>
              <li>Click <strong>Initialize @zama-fhe/sdk (Chain 97)</strong> to fetch live Zama FHE keys into the browser Web Worker (<code>/encrypt.worker.js</code>).</li>
              <li>Submit encrypted <code>(euint64 q, euint8 L)</code> orders via <code>submitBuy</code> / <code>submitSell</code> (+0.0001 BNB keeper fee).</li>
              <li>Advance via <code>clearStep()</code> &rarr; <code>settle()</code> (KMS public decryption) &rarr; <code>claim([id])</code> &rarr; optional <code>disclose(id, viewer)</code>.</li>
            </ol>
            <p className="privacy-tip mono" style={{ marginTop: "0.4rem" }}>
              CLI / headless alternative (if browser relayer CORS or wallet is unavailable): run{" "}
              <code>cd contracts &amp;&amp; forge script script/DeployExchange.s.sol:DeployExchange --rpc-url https://bsc-testnet-rpc.publicnode.com</code>{" "}
              and advance batches autonomously with <code>cd keeper &amp;&amp; npm start</code> (see README §Live Testnet Workflow).
            </p>
          </div>

          <div className="address-chips mono">
            <a
              href={`${CHAIN_97_ADDRESSES.EXPLORER_URL}/address/${CHAIN_97_ADDRESSES.TwoSidedMarket}`}
              target="_blank"
              rel="noopener noreferrer"
              className="footer-link"
              title={CHAIN_97_ADDRESSES.TwoSidedMarket}
            >
              TwoSidedMarket: {shortenHash(CHAIN_97_ADDRESSES.TwoSidedMarket, 8, 6)}
            </a>
            <a
              href={`${CHAIN_97_ADDRESSES.EXPLORER_URL}/address/${CHAIN_97_ADDRESSES.ConfidentialWBNB}`}
              target="_blank"
              rel="noopener noreferrer"
              className="footer-link"
              title={CHAIN_97_ADDRESSES.ConfidentialWBNB}
            >
              cWBNB: {shortenHash(CHAIN_97_ADDRESSES.ConfidentialWBNB, 8, 6)}
            </a>
            <a
              href={`${CHAIN_97_ADDRESSES.EXPLORER_URL}/address/${CHAIN_97_ADDRESSES.MarketFactory}`}
              target="_blank"
              rel="noopener noreferrer"
              className="footer-link"
              title={CHAIN_97_ADDRESSES.MarketFactory}
            >
              MarketFactory: {shortenHash(CHAIN_97_ADDRESSES.MarketFactory, 8, 6)}
            </a>
            <span>cUSDCMock: {shortenHash(CHAIN_97_ADDRESSES.cUSDCMock, 8, 6)}</span>
            <span>WBNB: {shortenHash(CHAIN_97_ADDRESSES.WBNB, 8, 6)}</span>
            <span>HCULimit: 20M tx / 5M depth</span>
            <span>Chain Guard: Chain 97 Only</span>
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
                {mode === "testnet" && liveSnapshot
                  ? `closeAt ${liveSnapshot.closeAt}`
                  : activeState === "OPEN"
                    ? `${secondsLeft}s / 60s`
                    : "Window Closed"}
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
                    #{b.batch} · {b.scenario} (
                    {b.status === "SETTLED" ? `p*=$${b.clearingPrice}, T=${b.volumeLots}` : "REFUNDED"})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="lifecycle-track" aria-label="Batch state machine">
          {(["OPEN", "CLEARING", "DECRYPTING", "SETTLED", "REFUNDING"] as const).map((st) => {
            const isActive = activeState === st;
            return (
              <div key={st} className={isActive ? "stage-node active" : "stage-node"}>
                <span className="mono">{st}</span>
                <span className="stage-sub">
                  {st === "OPEN" && "60s encrypted admission"}
                  {st === "CLEARING" &&
                    `Step ${mode === "testnet" && liveSnapshot ? liveSnapshot.phase : Math.min(replayClearingStep, 6)}/6 <= 15M HCU`}
                  {st === "DECRYPTING" && "6 public handles -> KMS"}
                  {st === "SETTLED" && "Uniform p*, exact 0 dust"}
                  {st === "REFUNDING" && "T=0 / <3 fast-cancel / 1h abort"}
                </span>
              </div>
            );
          })}
        </div>

        <div className="clearing-steps-row" aria-label="Six-step clearing pipeline">
          {CLEARING_PHASES.map((p) => {
            const curPhase = mode === "testnet" && liveSnapshot ? liveSnapshot.phase : replayClearingStep;
            const done = curPhase > p.step || activeState === "SETTLED" || activeState === "DECRYPTING";
            const current = activeState === "CLEARING" && curPhase === p.step;
            return (
              <div key={p.step} className={`clear-chip ${done ? "done" : ""} ${current ? "current" : ""}`}>
                <span className="mono">{p.label}</span>
                <span className="chip-hcu mono">{p.hcu}</span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Main 3-Column Trading Workspace */}
      <div className="desk-grid">
        {/* Column 1: Price Ladder */}
        <section className="panel ladder-panel" aria-label="32-level confidential price ladder">
          <div className="panel-head">
            <h2>{ladderTicks.length}-Level Price Ladder</h2>
            <span className="mono muted-inline">
              {isLiveSnapshotActive ? "On-chain prices(batch)" : "0.5% tick · click level to set limit"}
            </span>
          </div>
          <div className="ladder-summary-row mono">
            <span>Floor: {formatUsdPrice(ladderTicks[0]?.price ?? centerPrice)} (L0)</span>
            <span>Center: {formatUsdPrice(centerPrice)}</span>
            <span>
              Cap: {formatUsdPrice(ladderTicks[ladderTicks.length - 1]?.price ?? centerPrice)} (L
              {Math.max(0, ladderTicks.length - 1)})
            </span>
          </div>

          <div className="ladder-list" role="listbox" aria-label="Price levels descending">
            {[...ladderTicks].reverse().map((tick) => {
              const isSelected = tick.level === selectedLevel;
              // RT-04: Never overlay recorded replay kStar onto a live Testnet ladder
              const isClearing =
                mode === "replay" &&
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

        {/* Column 2: Confidential Order Ticket + Funding & Operator Approvals */}
        <div className="desk-middle-col">
          <section className="panel" aria-label="Encrypted order submission">
            <div className="panel-head">
              <h2>Confidential Order Ticket</h2>
              <span className="mono muted-inline">
                {mode === "replay"
                  ? "Offline Replay Mode"
                  : liveFheSdkStatus === "ready"
                    ? "@zama-fhe/sdk Active (Chain 97)"
                    : "Fail-Closed · Initialize Zama SDK"}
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
                {mode === "replay" ? "[Replay] " : "[Chain 97] "}Routes into{" "}
                <strong>Batch #{activeBatchNumber}</strong> · ladderId {shortenHash(ladderId, 8, 4)}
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
                      L{String(t.level).padStart(2, "0")} — {formatUsdPrice(t.price)} (
                      {t.offsetBps >= 0 ? "+" : ""}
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
                      ? formatRawUsdc(requiredEscrowQuoteRaw)
                      : `${formatLots(parsedLots)} lots cWBNB`}
                  </span>
                </div>
                <div>
                  <span>Keeper Fee (plain msg.value)</span>
                  <span>0.0001 BNB (1e14 wei)</span>
                </div>
                <div>
                  <span>WASM Threading Environment</span>
                  <span>
                    {wasmStatus.estimatedEncryptSec} ({wasmStatus.mode})
                  </span>
                </div>
              </div>

              {liveSubmitBlockReason && (
                <p className="inline-feedback" role="status">
                  {liveSubmitBlockReason}
                </p>
              )}

              <button
                type="submit"
                disabled={Boolean(liveSubmitBlockReason)}
                className={`btn btn-block ${side === "buy" ? "btn-bid" : "btn-ask"}`}
              >
                {mode === "testnet"
                  ? liveFheSdkStatus !== "ready"
                    ? "Live Submit Disabled (Initialize @zama-fhe/sdk First)"
                    : isEncryptingOrder
                      ? "Encrypting Order via @zama-fhe/sdk..."
                      : side === "buy"
                        ? `Encrypt & Submit Live Buy (${formatUsdPrice(selectedTick.price)})`
                        : `Encrypt & Submit Live Sell (${formatUsdPrice(selectedTick.price)})`
                  : side === "buy"
                    ? `Simulate Replay Buy (${formatUsdPrice(selectedTick.price)})`
                    : `Simulate Replay Sell (${formatUsdPrice(selectedTick.price)})`}
              </button>

              {ticketNotice && (
                <p className="inline-feedback" role="status">
                  {ticketNotice}
                </p>
              )}
            </form>
          </section>

          {/* Testnet Funding, Wrapping & Operator Approvals */}
          <section className="panel" aria-label="Testnet funding and confidential wrapping">
            <div className="panel-head">
              <h2>Testnet Funding, Shielding &amp; Operator</h2>
              <span className="mono muted-inline">ERC-7984 Wrapper</span>
            </div>
            <p className="privacy-tip">
              Privacy note: ERC-20 wrap amounts are public on-chain. Shield round numbers well before the batch window, then call <code>setOperator()</code> on both wrappers so <code>TwoSidedMarket</code> can escrow orders.
            </p>
            <div className="balance-strip mono">
              <span>Shielded Quote: {formatRawUsdc(wrappedUsdcRawBalance)}</span>
              <span>Shielded Base: {formatLots(wrappedBnbLots)} lots cWBNB</span>
            </div>

            <div className="funding-grid">
              <div className="funding-box">
                <label htmlFor="mint-usdc-input">Mint Whole USDC &rarr; Wrap cUSDCMock (1 USDC = 1,000,000 raw)</label>
                <div className="input-action-row">
                  <input
                    id="mint-usdc-input"
                    type="number"
                    min={1}
                    step={10}
                    className="input mono"
                    value={usdcWholeAmount}
                    onChange={(e) => setUsdcWholeAmount(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" onClick={handleMintAndWrapUsdc}>
                    Mint &amp; Wrap
                  </button>
                </div>
              </div>

              <div className="funding-box">
                <label htmlFor="wrap-bnb-input">tBNB &rarr; depositAndWrap() cWBNB (10^12 wei = 1 lot)</label>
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

            <div style={{ marginTop: "0.75rem" }}>
              <button type="button" className="btn btn-secondary btn-block" onClick={handleApproveOperators}>
                Approve Market Operator (setOperator on cUSDCMock + cWBNB)
              </button>
            </div>

            {fundingLog && (
              <p className="inline-feedback mono" role="status">
                {fundingLog}
              </p>
            )}
          </section>
        </div>

        {/* Column 3: Receipts, Claim, Viewer ACL & Permissionless Advance */}
        <div className="desk-right-col">
          <section className="panel" aria-label="Order receipts, decryption, and viewer access">
            <div className="panel-head">
              <h2>Receipts, Claim &amp; Viewer ACL</h2>
              <span className="mono muted-inline">
                {mode === "replay" ? "Replay Simulation" : "Chain 97 Calls"}
              </span>
            </div>

            {mode === "testnet" ? (
              <div className="viewer-grant-box" style={{ marginTop: 0 }}>
                <label htmlFor="live-order-id">On-Chain Order ID (Chain 97)</label>
                <div className="input-action-row">
                  <input
                    id="live-order-id"
                    type="number"
                    min={0}
                    className="input mono"
                    value={liveClaimOrderIdInput}
                    onChange={(e) => setLiveClaimOrderIdInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleClaimAndDecrypt(Number(liveClaimOrderIdInput || "0"), false)}
                  >
                    claim([id])
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleClaimAndDecrypt(Number(liveClaimOrderIdInput || "0"), true)}
                  >
                    claimRefund(id)
                  </button>
                </div>
              </div>
            ) : (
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
                      <span className="muted-inline">{ord.ciphertextHandle}</span>
                    </div>
                    <div className="receipt-meta mono">
                      <span>
                        Size: {formatLots(ord.lots)} lots @ L{ord.limitLevel} ({formatUsdPrice(ord.limitPrice)})
                      </span>
                      <span>Escrow: {ord.escrowLabel}</span>
                    </div>

                    {ord.claimed ? (
                      <div className="decrypted-box mono">
                        <span>Replay Fill: {formatLots(ord.decryptedFill ?? 0)} lots</span>
                        <span>Replay Refund: {ord.decryptedRefund}</span>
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
                        Simulate Replay Claim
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
            )}

            <div className="viewer-grant-box">
              <label htmlFor="viewer-addr">
                Grant Authorized Viewer (Order #{mode === "testnet" ? liveClaimOrderIdInput || "0" : selectedOrderId} · calls{" "}
                <code>disclose(id, viewer)</code>)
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
                Unwrap guidance: split unwraps into separate round amounts across delayed blocks before calling{" "}
                <code>finalizeUnwrap()</code> so public ERC-20 withdrawals cannot be matched back to a single batch fill.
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
              Anyone can advance the state machine directly if the autonomous keeper is offline. Sub-quorum batches fast-cancel in 1 call (0 HCU); after 1 hour (<code>closeAt + 3600s</code>), anyone can call <code>abort()</code> for 100% principal return.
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
                disabled={mode === "testnet" && liveFheSdkStatus !== "ready"}
                title={
                  mode === "testnet" && liveFheSdkStatus !== "ready"
                    ? "Initialize @zama-fhe/sdk (chain 97) to fetch signed Zama KMS public-decryption proof"
                    : undefined
                }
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
