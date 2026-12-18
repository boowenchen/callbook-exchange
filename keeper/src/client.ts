import {
  createPublicClient,
  createWalletClient,
  http,
  isHex,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc, bscTestnet } from "viem/chains";
import { TWO_SIDED_MARKET_ABI } from "./abi.js";
import {
  BatchState,
  type BatchCounts,
  type BatchInfo,
  type BatchResult,
  type DecryptionBundle,
  type MarketAdapter,
  type OrderSummary,
} from "./stateMachine.js";

export interface LiveClientConfig {
  rpcUrl: string;
  chainId: number;
  marketAddress: Address;
  privateKey: Hex;
  payoutAddress?: Address;
  relayerUrl: string;
  rpcTimeoutMs?: number;
  relayerTimeoutMs?: number;
  receiptTimeoutMs?: number;
  maxCachedBatches?: number;
}

const MULTICALL_CHUNK_SIZE = 100;

export class ViemMarketAdapter implements MarketAdapter {
  private readonly publicClient;
  private readonly walletClient;
  private readonly account;
  private readonly market: Address;
  private readonly payout: Address;
  private readonly relayerUrl: string;
  private readonly chain: Chain;
  private readonly relayerTimeoutMs: number;
  private readonly receiptTimeoutMs: number;
  private readonly maxCachedBatches: number;
  private lastScannedOrderId = 0n;
  private readonly ordersByBatch = new Map<bigint, OrderSummary[]>();

  constructor(cfg: LiveClientConfig) {
    const rpcTimeoutMs = cfg.rpcTimeoutMs ?? 15_000;
    this.relayerTimeoutMs = cfg.relayerTimeoutMs ?? 15_000;
    this.receiptTimeoutMs = cfg.receiptTimeoutMs ?? 60_000;
    this.maxCachedBatches = cfg.maxCachedBatches ?? 128;
    this.chain = cfg.chainId === 56 ? bsc : bscTestnet;
    this.account = privateKeyToAccount(cfg.privateKey);
    this.market = cfg.marketAddress;
    this.payout = cfg.payoutAddress ?? this.account.address;
    this.relayerUrl = cfg.relayerUrl.replace(/\/$/, "");
    this.publicClient = createPublicClient({
      chain: this.chain,
      transport: http(cfg.rpcUrl, { timeout: rpcTimeoutMs, retryCount: 2 }),
    });
    this.walletClient = createWalletClient({
      account: this.account,
      chain: this.chain,
      transport: http(cfg.rpcUrl, { timeout: rpcTimeoutMs, retryCount: 1 }),
    });
  }

  evictBatchCache(batchId: bigint): void {
    this.ordersByBatch.delete(batchId);
  }

  private enforceCacheBound(): void {
    while (this.ordersByBatch.size > this.maxCachedBatches) {
      const oldestKey = this.ordersByBatch.keys().next().value;
      if (oldestKey === undefined) break;
      this.ordersByBatch.delete(oldestKey);
    }
  }

  async getNow(): Promise<bigint> {
    const block = await this.publicClient.getBlock();
    return block.timestamp;
  }

  async getCurrentBatch(): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "current",
    });
  }

  async getDeadline(): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "deadline",
    });
  }

  async getBatchCounts(batchId: bigint): Promise<BatchCounts> {
    const [bids, asks] = await this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "counts",
      args: [batchId],
    });
    return { bids: Number(bids), asks: Number(asks) };
  }

  async getBatchInfo(batchId: bigint): Promise<BatchInfo> {
    const [state, closeAt, source, ladderId, phase, cursor] = await this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "info",
      args: [batchId],
    });
    return {
      state: state as BatchState,
      closeAt,
      source,
      ladderId,
      phase,
      cursor,
    };
  }

  async getBatchResult(batchId: bigint): Promise<BatchResult> {
    const r = await this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "result",
      args: [batchId],
    });
    return {
      ok: r.ok,
      k: r.k,
      volume: r.volume,
      buyersRationed: r.buyersRationed,
      priority: r.priority,
      level: r.level,
    };
  }

  async getBatchHandles(batchId: bigint): Promise<`0x${string}`[]> {
    const hs = await this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "handles",
      args: [batchId],
    });
    return [...hs];
  }

  /**
   * Batched multicall order indexer with bounded LRU cache (RT-06).
   */
  async getUnclaimedOrders(batchId: bigint): Promise<OrderSummary[]> {
    const total = await this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "nOrders",
    });

    while (this.lastScannedOrderId < total) {
      const end =
        total - this.lastScannedOrderId > BigInt(MULTICALL_CHUNK_SIZE)
          ? this.lastScannedOrderId + BigInt(MULTICALL_CHUNK_SIZE)
          : total;
      const ids: bigint[] = [];
      for (let id = this.lastScannedOrderId; id < end; id++) ids.push(id);

      const results = await this.publicClient.multicall({
        allowFailure: false,
        contracts: ids.map((id) => ({
          address: this.market,
          abi: TWO_SIDED_MARKET_ABI,
          functionName: "receipt" as const,
          args: [id] as const,
        })),
      });

      for (let i = 0; i < ids.length; i++) {
        const r = results[i];
        if (!r.claimed) {
          const list = this.ordersByBatch.get(r.batch) ?? [];
          list.push({ id: ids[i], batch: r.batch, buy: r.buy, claimed: false });
          this.ordersByBatch.set(r.batch, list);
        }
      }
      this.lastScannedOrderId = end;
      this.enforceCacheBound();
    }

    const candidates = this.ordersByBatch.get(batchId) ?? [];
    if (candidates.length === 0) return [];

    // Refresh claimed status in batched multicall chunks instead of sequential RPC loops
    const stillUnclaimed: OrderSummary[] = [];
    for (let offset = 0; offset < candidates.length; offset += MULTICALL_CHUNK_SIZE) {
      const slice = candidates.slice(offset, offset + MULTICALL_CHUNK_SIZE);
      const latest = await this.publicClient.multicall({
        allowFailure: false,
        contracts: slice.map((o) => ({
          address: this.market,
          abi: TWO_SIDED_MARKET_ABI,
          functionName: "receipt" as const,
          args: [o.id] as const,
        })),
      });
      for (let i = 0; i < slice.length; i++) {
        slice[i].claimed = latest[i].claimed;
        if (!slice[i].claimed) stillUnclaimed.push(slice[i]);
      }
    }

    if (stillUnclaimed.length === 0) {
      this.ordersByBatch.delete(batchId);
    } else {
      this.ordersByBatch.set(batchId, stillUnclaimed);
    }
    return stillUnclaimed;
  }

  async getKeeperCredits(): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "credits",
      args: [this.account.address],
    });
  }

  async publicDecrypt(handles: `0x${string}`[]): Promise<DecryptionBundle> {
    const resp = await fetch(`${this.relayerUrl}/v1/public-decrypt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.relayerTimeoutMs),
      body: JSON.stringify({
        ciphertextHandles: handles,
        chainId: this.chain.id,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Relayer public-decrypt HTTP ${resp.status}: temporarily unavailable`);
    }
    const data = (await resp.json()) as {
      abiEncodedClearValues?: unknown;
      decryptionProof?: unknown;
    };
    if (
      typeof data.abiEncodedClearValues !== "string" ||
      typeof data.decryptionProof !== "string" ||
      !isHex(data.abiEncodedClearValues) ||
      !isHex(data.decryptionProof) ||
      data.abiEncodedClearValues.length < 4 ||
      data.decryptionProof.length < 4
    ) {
      throw new Error("Relayer public-decrypt response missing valid hex proof fields");
    }
    return {
      cleartexts: data.abiEncodedClearValues,
      proof: data.decryptionProof,
    };
  }

  private async sendTx(
    functionName: "roll" | "clearStep" | "settle" | "abort" | "claim" | "claimRefund" | "withdraw",
    args: readonly unknown[],
  ): Promise<string> {
    const hash = await this.walletClient.writeContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName,
      args: args as never,
      chain: this.chain,
      account: this.account,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash,
      timeout: this.receiptTimeoutMs,
    });
    if (receipt.status !== "success") {
      throw new Error(`Transaction ${functionName} reverted on-chain (tx=${hash})`);
    }
    return hash;
  }

  roll(): Promise<string> {
    return this.sendTx("roll", []);
  }

  clearStep(batchId: bigint): Promise<string> {
    return this.sendTx("clearStep", [batchId]);
  }

  settle(batchId: bigint, cleartexts: `0x${string}`, proof: `0x${string}`): Promise<string> {
    return this.sendTx("settle", [batchId, cleartexts, proof]);
  }

  abort(batchId: bigint): Promise<string> {
    return this.sendTx("abort", [batchId]);
  }

  claim(orderIds: bigint[]): Promise<string> {
    return this.sendTx("claim", [orderIds]);
  }

  claimRefund(orderId: bigint): Promise<string> {
    return this.sendTx("claimRefund", [orderId]);
  }

  withdraw(): Promise<string> {
    return this.sendTx("withdraw", [this.payout]);
  }
}
