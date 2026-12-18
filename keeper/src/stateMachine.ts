import { toFunctionSelector } from "viem";

export enum BatchState {
  NONE = 0,
  OPEN = 1,
  CLEARING = 2,
  DECRYPTING = 3,
  REFUNDING = 4,
  SETTLED = 5,
}

export const MAX_FULL_CLAIM_BATCH = 6;
export const MAX_RATIONED_CLAIM_BATCH = 2;
export const DEFAULT_MAX_SCAN_BACK_BATCHES = 96n; // > 60-min (60 batches) abort deadline + 36-batch safety margin (RT-01)
export const MAX_ACTIVE_TRACKED_BATCHES = 512; // Hard bound on active tracking set (RT-01 / RT-06)

/** Computed from canonical signature so selector cannot drift (RT-02): 0xad251174 */
export const HCU_BLOCK_LIMIT_SELECTOR = toFunctionSelector("HCUBlockLimitExceeded()");
export const WRONG_STATE_SELECTOR = toFunctionSelector("WrongState()");
export const INVALID_ORDER_SELECTOR = toFunctionSelector("InvalidOrder()");

export interface BatchInfo {
  state: BatchState;
  closeAt: bigint;
  source: bigint;
  ladderId: `0x${string}`;
  phase: number;
  cursor: number;
}

export interface BatchCounts {
  bids: number;
  asks: number;
}

export interface BatchResult {
  ok: boolean;
  k: number;
  volume: bigint;
  buyersRationed: boolean;
  priority: bigint;
  level: bigint;
}

export interface OrderSummary {
  id: bigint;
  batch: bigint;
  buy: boolean;
  claimed: boolean;
}

export interface DecryptionBundle {
  cleartexts: `0x${string}`;
  proof: `0x${string}`;
}

export interface MarketAdapter {
  getNow(): Promise<bigint>;
  getCurrentBatch(): Promise<bigint>;
  getDeadline(): Promise<bigint>;
  getBatchInfo(batchId: bigint): Promise<BatchInfo>;
  getBatchCounts(batchId: bigint): Promise<BatchCounts>;
  getBatchResult(batchId: bigint): Promise<BatchResult>;
  getBatchHandles(batchId: bigint): Promise<`0x${string}`[]>;
  getUnclaimedOrders(batchId: bigint): Promise<OrderSummary[]>;
  getKeeperCredits(): Promise<bigint>;
  publicDecrypt(handles: `0x${string}`[]): Promise<DecryptionBundle>;
  roll(): Promise<string>;
  clearStep(batchId: bigint): Promise<string>;
  settle(batchId: bigint, cleartexts: `0x${string}`, proof: `0x${string}`): Promise<string>;
  abort(batchId: bigint): Promise<string>;
  claim(orderIds: bigint[]): Promise<string>;
  claimRefund(orderId: bigint): Promise<string>;
  withdraw(): Promise<string>;
  evictBatchCache?(batchId: bigint): void;
}

export interface KeeperAction {
  kind:
    | "roll"
    | "clearStep"
    | "settle"
    | "abort"
    | "claim"
    | "claimRefund"
    | "withdraw"
    | "retry_deferred"
    | "race_skipped"
    | "skip_empty";
  batchId?: bigint;
  orderIds?: bigint[];
  txHash?: string;
  reason?: string;
}

export interface KeeperOptions {
  withdrawThresholdWei: bigint;
  maxScanBackBatches: bigint;
}

export function isOrderRationed(res: BatchResult, buy: boolean): boolean {
  return res.buyersRationed === buy && res.volume < res.level;
}

export function chunkIds(ids: bigint[], maxChunk: number): bigint[][] {
  const chunks: bigint[][] = [];
  for (let i = 0; i < ids.length; i += maxChunk) {
    chunks.push(ids.slice(i, i + maxChunk));
  }
  return chunks;
}

export function isRetryableHcuBlockError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("hcublocklimitexceeded") ||
    msg.includes(HCU_BLOCK_LIMIT_SELECTOR.toLowerCase()) ||
    msg.includes("rate limit") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("timeout") ||
    msg.includes("aborted")
  );
}

export function isRaceStateRevert(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("wrongstate") ||
    msg.includes("invalidorder") ||
    msg.includes(WRONG_STATE_SELECTOR.toLowerCase()) ||
    msg.includes(INVALID_ORDER_SELECTOR.toLowerCase()) ||
    msg.includes("reverted on-chain")
  );
}

/**
 * Bounded-memory, deadlock-free progression driver.
 * - Tracks all unfinished batches in a bounded active set (RT-01) so stuck batches never drop out before 1h abort().
 * - Skips 0-order empty batches to prevent idle-market gas burn (RT-05).
 * - Evicts finished batches from cache and prunes doneBatches to obey 128 MB RAM cap (RT-06).
 * - Isolates per-batch/per-chunk race reverts and falls back to per-order claims on InvalidOrder (RT-07).
 */
export class CallbookKeeper {
  private readonly doneBatches = new Set<bigint>();
  private readonly activeBatches = new Set<bigint>();

  constructor(
    private readonly adapter: MarketAdapter,
    private readonly opts: KeeperOptions = {
      withdrawThresholdWei: 1_000_000_000_000_000n, // 0.001 BNB
      maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
    },
  ) {}

  get trackedActiveCount(): number {
    return this.activeBatches.size;
  }

  get trackedDoneCount(): number {
    return this.doneBatches.size;
  }

  private markDone(batchId: bigint): void {
    this.activeBatches.delete(batchId);
    this.doneBatches.add(batchId);
    this.adapter.evictBatchCache?.(batchId);
  }

  private pruneDone(minRetainedBatch: bigint): void {
    for (const id of this.doneBatches) {
      if (id < minRetainedBatch && !this.activeBatches.has(id)) {
        this.doneBatches.delete(id);
      }
    }
  }

  private trackActive(batchId: bigint): void {
    if (this.activeBatches.has(batchId)) return;
    if (this.activeBatches.size >= MAX_ACTIVE_TRACKED_BATCHES) {
      // Keep the oldest unfinished batches (closest to abort deadline); do not drop oldest
      return;
    }
    this.activeBatches.add(batchId);
  }

  async tick(): Promise<KeeperAction[]> {
    const actions: KeeperAction[] = [];
    const now = await this.adapter.getNow();
    const current = await this.adapter.getCurrentBatch();
    if (current === 0n) return actions;

    const deadline = await this.adapter.getDeadline();
    // Ensure scan window always covers at least deadline / 60 + 36 batches (>= 96 for 3600s deadline)
    const minWindowForDeadline = deadline / 60n + 36n;
    const effectiveWindow =
      this.opts.maxScanBackBatches > minWindowForDeadline
        ? this.opts.maxScanBackBatches
        : minWindowForDeadline;
    const startBatch = current > effectiveWindow ? current - effectiveWindow + 1n : 1n;

    // Combine bounded active set (survives past window!) + recent window [startBatch..current]
    const candidates = new Set<bigint>(this.activeBatches);
    for (let id = startBatch; id <= current; id++) {
      if (!this.doneBatches.has(id)) candidates.add(id);
    }
    const orderedBatchIds = [...candidates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    for (const batchId of orderedBatchIds) {
      if (this.doneBatches.has(batchId)) continue;
      try {
        await this.processBatch(batchId, now, deadline, actions);
      } catch (err) {
        // RT-07: Isolate per-batch errors so one race/RPC hiccup never starves newer batches or withdraw()
        const reason = err instanceof Error ? err.message : String(err);
        if (isRetryableHcuBlockError(err)) {
          actions.push({ kind: "retry_deferred", batchId, reason });
        } else if (isRaceStateRevert(err)) {
          actions.push({ kind: "race_skipped", batchId, reason });
        } else {
          actions.push({ kind: "retry_deferred", batchId, reason });
        }
      }
    }

    this.pruneDone(startBatch);

    try {
      const credits = await this.adapter.getKeeperCredits();
      if (credits >= this.opts.withdrawThresholdWei) {
        const txHash = await this.adapter.withdraw();
        actions.push({ kind: "withdraw", txHash });
      }
    } catch (err) {
      actions.push({
        kind: "retry_deferred",
        reason: `withdraw deferred: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    return actions;
  }

  private async processBatch(
    batchId: bigint,
    now: bigint,
    deadline: bigint,
    actions: KeeperAction[],
  ): Promise<void> {
    const info = await this.adapter.getBatchInfo(batchId);
    if (info.state === BatchState.NONE) {
      this.markDone(batchId);
      return;
    }

    const expired = now > info.closeAt + deadline;

    // 1. Timeout safety: any non-terminal batch past closeAt + deadline -> abort immediately
    if (
      expired &&
      (info.state === BatchState.OPEN ||
        info.state === BatchState.CLEARING ||
        info.state === BatchState.DECRYPTING)
    ) {
      // Skip 0-order expired OPEN batches (no user funds at stake)
      if (info.state === BatchState.OPEN) {
        const counts = await this.adapter.getBatchCounts(batchId);
        if (counts.bids === 0 && counts.asks === 0) {
          this.markDone(batchId);
          actions.push({ kind: "skip_empty", batchId, reason: "0 orders in expired OPEN batch" });
          return;
        }
      }
      this.trackActive(batchId);
      const txHash = await this.adapter.abort(batchId);
      actions.push({ kind: "abort", batchId, txHash });
      return;
    }

    // 2. OPEN -> closed -> skip empty batches (RT-05) or invoke clearStep (fast-cancels if sub-quorum)
    if (info.state === BatchState.OPEN) {
      if (now > info.closeAt) {
        const counts = await this.adapter.getBatchCounts(batchId);
        if (counts.bids === 0 && counts.asks === 0) {
          this.markDone(batchId);
          actions.push({ kind: "skip_empty", batchId, reason: "0 orders in closed batch; skipped to save gas" });
          return;
        }
        this.trackActive(batchId);
        const txHash = await this.adapter.clearStep(batchId);
        actions.push({ kind: "clearStep", batchId, txHash });
      }
      return;
    }

    // 3. CLEARING -> advance bounded FHE clearing chunks
    if (info.state === BatchState.CLEARING) {
      this.trackActive(batchId);
      const txHash = await this.adapter.clearStep(batchId);
      actions.push({ kind: "clearStep", batchId, txHash });
      return;
    }

    // 4. DECRYPTING -> request KMS public decryption proof & settle
    if (info.state === BatchState.DECRYPTING) {
      this.trackActive(batchId);
      const handles = await this.adapter.getBatchHandles(batchId);
      const bundle = await this.adapter.publicDecrypt(handles);
      const txHash = await this.adapter.settle(batchId, bundle.cleartexts, bundle.proof);
      actions.push({ kind: "settle", batchId, txHash });
      return;
    }

    // 5. SETTLED -> claim unclaimed orders in HCU-safe chunks (<=6 full, <=2 rationed)
    if (info.state === BatchState.SETTLED) {
      const unclaimed = await this.adapter.getUnclaimedOrders(batchId);
      if (unclaimed.length === 0) {
        this.markDone(batchId);
        return;
      }
      this.trackActive(batchId);
      const res = await this.adapter.getBatchResult(batchId);
      const rationedIds = unclaimed.filter((o) => isOrderRationed(res, o.buy)).map((o) => o.id);
      const fullIds = unclaimed.filter((o) => !isOrderRationed(res, o.buy)).map((o) => o.id);

      await this.claimChunksWithFallback(batchId, chunkIds(fullIds, MAX_FULL_CLAIM_BATCH), actions);
      await this.claimChunksWithFallback(batchId, chunkIds(rationedIds, MAX_RATIONED_CLAIM_BATCH), actions);
      return;
    }

    // 6. REFUNDING -> deliver principal refunds for all unclaimed orders
    if (info.state === BatchState.REFUNDING) {
      const unclaimed = await this.adapter.getUnclaimedOrders(batchId);
      if (unclaimed.length === 0) {
        this.markDone(batchId);
        return;
      }
      this.trackActive(batchId);
      for (const order of unclaimed) {
        try {
          const txHash = await this.adapter.claimRefund(order.id);
          actions.push({ kind: "claimRefund", batchId, orderIds: [order.id], txHash });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          if (isRetryableHcuBlockError(err)) {
            actions.push({ kind: "retry_deferred", batchId, orderIds: [order.id], reason });
            break;
          }
          if (isRaceStateRevert(err)) {
            actions.push({ kind: "race_skipped", batchId, orderIds: [order.id], reason });
            continue;
          }
          actions.push({ kind: "retry_deferred", batchId, orderIds: [order.id], reason });
          break;
        }
      }
    }
  }

  private async claimChunksWithFallback(
    batchId: bigint,
    chunks: bigint[][],
    actions: KeeperAction[],
  ): Promise<void> {
    for (const chunk of chunks) {
      try {
        const txHash = await this.adapter.claim(chunk);
        actions.push({ kind: "claim", batchId, orderIds: chunk, txHash });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (isRetryableHcuBlockError(err)) {
          actions.push({ kind: "retry_deferred", batchId, orderIds: chunk, reason });
          break;
        }
        // RT-07: If a user/competing keeper already claimed 1 order in a multi-order chunk,
        // fall back to claiming remaining orders individually instead of aborting the tick.
        if (isRaceStateRevert(err) && chunk.length > 1) {
          for (const id of chunk) {
            try {
              const singleHash = await this.adapter.claim([id]);
              actions.push({ kind: "claim", batchId, orderIds: [id], txHash: singleHash });
            } catch (singleErr) {
              const singleReason = singleErr instanceof Error ? singleErr.message : String(singleErr);
              if (isRetryableHcuBlockError(singleErr)) {
                actions.push({ kind: "retry_deferred", batchId, orderIds: [id], reason: singleReason });
                return;
              }
              actions.push({ kind: "race_skipped", batchId, orderIds: [id], reason: singleReason });
            }
          }
          continue;
        }
        actions.push({
          kind: isRaceStateRevert(err) ? "race_skipped" : "retry_deferred",
          batchId,
          orderIds: chunk,
          reason,
        });
      }
    }
  }
}
