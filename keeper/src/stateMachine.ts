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

export interface BatchInfo {
  state: BatchState;
  closeAt: bigint;
  source: bigint;
  ladderId: `0x${string}`;
  phase: number;
  cursor: number;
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
}

export interface KeeperAction {
  kind: "roll" | "clearStep" | "settle" | "abort" | "claim" | "claimRefund" | "withdraw" | "retry_deferred";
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
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("HCUBlockLimitExceeded") ||
    msg.includes("0x9d3c") ||
    msg.includes("rate limit") ||
    msg.includes("temporarily unavailable")
  );
}

/**
 * Stateless single-tick progression driver.
 * Never deadlocks: expired batches in OPEN/CLEARING/DECRYPTING are immediately aborted to REFUNDING,
 * full/rationed claims respect the 6 / 2 HCU-safe batch caps, and HCUBlockLimitExceeded defers cleanly.
 */
export class CallbookKeeper {
  private readonly doneBatches = new Set<string>();

  constructor(
    private readonly adapter: MarketAdapter,
    private readonly opts: KeeperOptions = {
      withdrawThresholdWei: 1_000_000_000_000_000n, // 0.001 BNB
      maxScanBackBatches: 32n,
    },
  ) {}

  async tick(): Promise<KeeperAction[]> {
    const actions: KeeperAction[] = [];
    const now = await this.adapter.getNow();
    const current = await this.adapter.getCurrentBatch();
    if (current === 0n) return actions;

    const deadline = await this.adapter.getDeadline();
    const startBatch =
      current > this.opts.maxScanBackBatches ? current - this.opts.maxScanBackBatches + 1n : 1n;

    for (let batchId = startBatch; batchId <= current; batchId++) {
      const key = batchId.toString();
      if (this.doneBatches.has(key)) continue;

      const info = await this.adapter.getBatchInfo(batchId);
      const expired = now > info.closeAt + deadline;

      // 1. Timeout safety: any non-terminal batch past closeAt + deadline -> abort immediately
      if (
        expired &&
        (info.state === BatchState.OPEN ||
          info.state === BatchState.CLEARING ||
          info.state === BatchState.DECRYPTING)
      ) {
        const txHash = await this.adapter.abort(batchId);
        actions.push({ kind: "abort", batchId, txHash });
        continue;
      }

      // 2. OPEN -> closed -> start clearing (clearStep rolls current automatically)
      if (info.state === BatchState.OPEN) {
        if (now > info.closeAt) {
          try {
            const txHash = await this.adapter.clearStep(batchId);
            actions.push({ kind: "clearStep", batchId, txHash });
          } catch (err) {
            if (isRetryableHcuBlockError(err)) {
              actions.push({ kind: "retry_deferred", batchId, reason: String(err) });
            } else {
              throw err;
            }
          }
        }
        continue;
      }

      // 3. CLEARING -> advance bounded FHE clearing chunks
      if (info.state === BatchState.CLEARING) {
        try {
          const txHash = await this.adapter.clearStep(batchId);
          actions.push({ kind: "clearStep", batchId, txHash });
        } catch (err) {
          if (isRetryableHcuBlockError(err)) {
            actions.push({ kind: "retry_deferred", batchId, reason: String(err) });
          } else {
            throw err;
          }
        }
        continue;
      }

      // 4. DECRYPTING -> request KMS public decryption proof & settle
      if (info.state === BatchState.DECRYPTING) {
        try {
          const handles = await this.adapter.getBatchHandles(batchId);
          const bundle = await this.adapter.publicDecrypt(handles);
          const txHash = await this.adapter.settle(batchId, bundle.cleartexts, bundle.proof);
          actions.push({ kind: "settle", batchId, txHash });
        } catch (err) {
          if (isRetryableHcuBlockError(err)) {
            actions.push({ kind: "retry_deferred", batchId, reason: String(err) });
          } else {
            // Relayer outage is non-fatal: retry next tick until timeout triggers abort
            actions.push({ kind: "retry_deferred", batchId, reason: String(err) });
          }
        }
        continue;
      }

      // 5. SETTLED -> claim unclaimed orders in HCU-safe chunks (<=6 full, <=2 rationed)
      if (info.state === BatchState.SETTLED) {
        const unclaimed = await this.adapter.getUnclaimedOrders(batchId);
        if (unclaimed.length === 0) {
          this.doneBatches.add(key);
          continue;
        }
        const res = await this.adapter.getBatchResult(batchId);
        const rationedIds = unclaimed.filter((o) => isOrderRationed(res, o.buy)).map((o) => o.id);
        const fullIds = unclaimed.filter((o) => !isOrderRationed(res, o.buy)).map((o) => o.id);

        for (const chunk of chunkIds(fullIds, MAX_FULL_CLAIM_BATCH)) {
          try {
            const txHash = await this.adapter.claim(chunk);
            actions.push({ kind: "claim", batchId, orderIds: chunk, txHash });
          } catch (err) {
            if (isRetryableHcuBlockError(err)) {
              actions.push({ kind: "retry_deferred", batchId, orderIds: chunk, reason: String(err) });
              break;
            }
            throw err;
          }
        }
        for (const chunk of chunkIds(rationedIds, MAX_RATIONED_CLAIM_BATCH)) {
          try {
            const txHash = await this.adapter.claim(chunk);
            actions.push({ kind: "claim", batchId, orderIds: chunk, txHash });
          } catch (err) {
            if (isRetryableHcuBlockError(err)) {
              actions.push({ kind: "retry_deferred", batchId, orderIds: chunk, reason: String(err) });
              break;
            }
            throw err;
          }
        }
        continue;
      }

      // 6. REFUNDING -> deliver principal refunds for all unclaimed orders
      if (info.state === BatchState.REFUNDING) {
        const unclaimed = await this.adapter.getUnclaimedOrders(batchId);
        if (unclaimed.length === 0) {
          this.doneBatches.add(key);
          continue;
        }
        for (const order of unclaimed) {
          try {
            const txHash = await this.adapter.claimRefund(order.id);
            actions.push({ kind: "claimRefund", batchId, orderIds: [order.id], txHash });
          } catch (err) {
            if (isRetryableHcuBlockError(err)) {
              actions.push({ kind: "retry_deferred", batchId, orderIds: [order.id], reason: String(err) });
              break;
            }
            throw err;
          }
        }
      }
    }

    const credits = await this.adapter.getKeeperCredits();
    if (credits >= this.opts.withdrawThresholdWei) {
      const txHash = await this.adapter.withdraw();
      actions.push({ kind: "withdraw", txHash });
    }

    return actions;
  }
}
