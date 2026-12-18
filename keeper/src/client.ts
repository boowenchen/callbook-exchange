import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc, bscTestnet } from "viem/chains";
import { TWO_SIDED_MARKET_ABI } from "./abi.js";
import {
  BatchState,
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
}

export class ViemMarketAdapter implements MarketAdapter {
  private readonly publicClient;
  private readonly walletClient;
  private readonly account;
  private readonly market: Address;
  private readonly payout: Address;
  private readonly relayerUrl: string;
  private readonly chain: Chain;
  private lastScannedOrderId = 0n;
  private readonly ordersByBatch = new Map<bigint, OrderSummary[]>();

  constructor(cfg: LiveClientConfig) {
    this.chain = cfg.chainId === 56 ? bsc : bscTestnet;
    this.account = privateKeyToAccount(cfg.privateKey);
    this.market = cfg.marketAddress;
    this.payout = cfg.payoutAddress ?? this.account.address;
    this.relayerUrl = cfg.relayerUrl.replace(/\/$/, "");
    this.publicClient = createPublicClient({
      chain: this.chain,
      transport: http(cfg.rpcUrl),
    });
    this.walletClient = createWalletClient({
      account: this.account,
      chain: this.chain,
      transport: http(cfg.rpcUrl),
    });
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

  async getUnclaimedOrders(batchId: bigint): Promise<OrderSummary[]> {
    const total = await this.publicClient.readContract({
      address: this.market,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "nOrders",
    });
    for (let id = this.lastScannedOrderId; id < total; id++) {
      const r = await this.publicClient.readContract({
        address: this.market,
        abi: TWO_SIDED_MARKET_ABI,
        functionName: "receipt",
        args: [id],
      });
      const list = this.ordersByBatch.get(r.batch) ?? [];
      list.push({ id, batch: r.batch, buy: r.buy, claimed: r.claimed });
      this.ordersByBatch.set(r.batch, list);
      this.lastScannedOrderId = id + 1n;
    }

    const candidates = this.ordersByBatch.get(batchId) ?? [];
    const unclaimed: OrderSummary[] = [];
    for (const o of candidates) {
      if (o.claimed) continue;
      const latest = await this.publicClient.readContract({
        address: this.market,
        abi: TWO_SIDED_MARKET_ABI,
        functionName: "receipt",
        args: [o.id],
      });
      o.claimed = latest.claimed;
      if (!o.claimed) unclaimed.push(o);
    }
    return unclaimed;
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
      body: JSON.stringify({
        ciphertextHandles: handles,
        chainId: this.chain.id,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Relayer public-decrypt HTTP ${resp.status}: temporarily unavailable`);
    }
    const data = (await resp.json()) as {
      abiEncodedClearValues?: `0x${string}`;
      decryptionProof?: `0x${string}`;
    };
    if (!data.abiEncodedClearValues || !data.decryptionProof) {
      throw new Error("Relayer public-decrypt response missing proof fields");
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
    await this.publicClient.waitForTransactionReceipt({ hash });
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
