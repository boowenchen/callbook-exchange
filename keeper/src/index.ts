import { ViemMarketAdapter } from "./client.js";
import {
  BatchState,
  CallbookKeeper,
  DEFAULT_MAX_SCAN_BACK_BATCHES,
  MAX_FULL_CLAIM_BATCH,
  MAX_RATIONED_CLAIM_BATCH,
  type BatchCounts,
  type BatchInfo,
  type BatchResult,
  type DecryptionBundle,
  type MarketAdapter,
  type OrderSummary,
} from "./stateMachine.js";

/**
 * In-memory deterministic market simulator for dry-run verification (--sim) and unit tests.
 * Mirrors TwoSidedMarket's 6-step clearing, sub-quorum fast-cancel (RT-05), 1-hour timeout abort,
 * and claim batch limits.
 */
export class SimulatedMarketAdapter implements MarketAdapter {
  public now = 1_700_000_000n;
  public deadline = 3600n;
  public current = 1n;
  public credits = 0n;
  public withdrawnTotal = 0n;
  public failClearStepCount = 0;
  public failClearStepError = "HCUBlockLimitExceeded: 0xad251174";
  public relayerDownBatches = new Set<bigint>();
  public evictedBatches = new Set<bigint>();
  public readonly batches = new Map<bigint, BatchInfo>();
  public readonly results = new Map<bigint, BatchResult>();
  public readonly orders = new Map<bigint, OrderSummary[]>();
  private txCounter = 0;

  constructor() {
    this.openBatch(1n, 0n);
  }

  openBatch(id: bigint, source: bigint): void {
    this.batches.set(id, {
      state: BatchState.OPEN,
      closeAt: this.now + 60n,
      source,
      ladderId: `0x${id.toString(16).padStart(64, "0")}`,
      phase: 0,
      cursor: 0,
    });
    if (!this.orders.has(id)) this.orders.set(id, []);
    if (!this.results.has(id)) {
      this.results.set(id, {
        ok: true,
        k: 16,
        volume: 60n,
        buyersRationed: true,
        priority: 10n,
        level: 90n,
      });
    }
  }

  addOrders(batchId: bigint, buyCount: number, sellCount: number): void {
    const list = this.orders.get(batchId) ?? [];
    const baseId = batchId * 1000n + BigInt(list.length);
    for (let i = 0; i < buyCount; i++) {
      list.push({ id: baseId + BigInt(i), batch: batchId, buy: true, claimed: false });
    }
    for (let i = 0; i < sellCount; i++) {
      list.push({ id: baseId + BigInt(buyCount + i), batch: batchId, buy: false, claimed: false });
    }
    this.orders.set(batchId, list);
  }

  private nextHash(): string {
    this.txCounter += 1;
    return `0x${this.txCounter.toString(16).padStart(64, "0")}`;
  }

  evictBatchCache(batchId: bigint): void {
    this.evictedBatches.add(batchId);
  }

  async getNow(): Promise<bigint> {
    return this.now;
  }

  async getCurrentBatch(): Promise<bigint> {
    return this.current;
  }

  async getDeadline(): Promise<bigint> {
    return this.deadline;
  }

  async getBatchCounts(batchId: bigint): Promise<BatchCounts> {
    const list = this.orders.get(batchId) ?? [];
    let bids = 0;
    let asks = 0;
    for (const o of list) {
      if (o.buy) bids++;
      else asks++;
    }
    return { bids, asks };
  }

  async getBatchInfo(batchId: bigint): Promise<BatchInfo> {
    const b = this.batches.get(batchId);
    if (!b) throw new Error(`Unknown batch ${batchId}`);
    return { ...b };
  }

  async getBatchResult(batchId: bigint): Promise<BatchResult> {
    const r = this.results.get(batchId);
    if (!r) throw new Error(`Unknown result ${batchId}`);
    return { ...r };
  }

  async getBatchHandles(batchId: bigint): Promise<`0x${string}`[]> {
    return Array.from(
      { length: 6 },
      (_, i) => `0x${(batchId * 10n + BigInt(i)).toString(16).padStart(64, "0")}` as `0x${string}`,
    );
  }

  async getUnclaimedOrders(batchId: bigint): Promise<OrderSummary[]> {
    return (this.orders.get(batchId) ?? []).filter((o) => !o.claimed).map((o) => ({ ...o }));
  }

  async getKeeperCredits(): Promise<bigint> {
    return this.credits;
  }

  async publicDecrypt(handles: `0x${string}`[]): Promise<DecryptionBundle> {
    const first = handles[0];
    if (first) {
      const batchId = BigInt(first) / 10n;
      if (this.relayerDownBatches.has(batchId)) {
        throw new Error("Relayer public-decrypt HTTP 503: temporarily unavailable");
      }
    }
    return { cleartexts: "0x01", proof: "0x02" };
  }

  async roll(): Promise<string> {
    const cur = this.batches.get(this.current)!;
    if (this.now <= cur.closeAt) throw new Error("WrongState");
    this.current += 1n;
    this.openBatch(this.current, this.current - 1n);
    return this.nextHash();
  }

  async clearStep(batchId: bigint): Promise<string> {
    if (this.failClearStepCount > 0) {
      this.failClearStepCount -= 1;
      throw new Error(this.failClearStepError);
    }
    const b = this.batches.get(batchId)!;
    if (b.state === BatchState.OPEN) {
      if (this.now <= b.closeAt) throw new Error("WrongState");
      if (batchId === this.current) {
        this.current += 1n;
        this.openBatch(this.current, batchId);
      }
      // Mirror RT-05 zero-FHE sub-quorum fast-cancel
      const counts = await this.getBatchCounts(batchId);
      if (counts.bids < 3 || counts.asks < 3) {
        b.state = BatchState.REFUNDING;
        this.credits += 70_000_000_000_000n * BigInt(counts.bids + counts.asks);
        return this.nextHash();
      }
      b.state = BatchState.CLEARING;
    }
    if (b.state !== BatchState.CLEARING || this.now > b.closeAt + this.deadline) {
      throw new Error("WrongState");
    }
    if (b.phase === 3 && b.cursor === 0) {
      b.cursor = 16;
    } else if (b.phase === 3 && b.cursor === 16) {
      b.cursor = 0;
      b.phase = 4;
    } else if (b.phase === 4) {
      b.phase = 5;
      b.state = BatchState.DECRYPTING;
    } else {
      b.phase += 1;
    }
    this.credits += 10_000_000_000_000n;
    return this.nextHash();
  }

  async settle(batchId: bigint, _cleartexts: `0x${string}`, _proof: `0x${string}`): Promise<string> {
    const b = this.batches.get(batchId)!;
    if (b.state !== BatchState.DECRYPTING || this.now > b.closeAt + this.deadline) {
      throw new Error("WrongState");
    }
    const r = this.results.get(batchId)!;
    b.state = r.ok ? BatchState.SETTLED : BatchState.REFUNDING;
    this.credits += 10_000_000_000_000n;
    return this.nextHash();
  }

  async abort(batchId: bigint): Promise<string> {
    const b = this.batches.get(batchId)!;
    if (
      b.state === BatchState.NONE ||
      b.state === BatchState.SETTLED ||
      b.state === BatchState.REFUNDING ||
      this.now <= b.closeAt + this.deadline
    ) {
      throw new Error("WrongState");
    }
    if (batchId === this.current) {
      this.current += 1n;
      this.openBatch(this.current, batchId);
    }
    b.state = BatchState.REFUNDING;
    this.credits += 10_000_000_000_000n;
    return this.nextHash();
  }

  async claim(orderIds: bigint[]): Promise<string> {
    if (orderIds.length === 0 || orderIds.length > MAX_FULL_CLAIM_BATCH) {
      throw new Error("InvalidOrder: exceeds MAX_FULL_CLAIM_BATCH (6)");
    }
    // Validate atomically before mutating, mirroring EVM revert semantics
    const foundList: OrderSummary[] = [];
    for (const id of orderIds) {
      let found: OrderSummary | undefined;
      for (const list of this.orders.values()) {
        found = list.find((o) => o.id === id);
        if (found) break;
      }
      if (!found || found.claimed) throw new Error("InvalidOrder");
      const b = this.batches.get(found.batch)!;
      if (b.state !== BatchState.SETTLED) throw new Error("InvalidOrder");
      const res = this.results.get(found.batch)!;
      const rationed = res.buyersRationed === found.buy && res.volume < res.level;
      if (orderIds.length > MAX_RATIONED_CLAIM_BATCH && rationed) {
        throw new Error("InvalidOrder: exceeds MAX_RATIONED_CLAIM_BATCH (2)");
      }
      foundList.push(found);
    }
    for (const found of foundList) {
      found.claimed = true;
    }
    this.credits += 30_000_000_000_000n * BigInt(orderIds.length);
    return this.nextHash();
  }

  async claimRefund(orderId: bigint): Promise<string> {
    for (const list of this.orders.values()) {
      const found = list.find((o) => o.id === orderId);
      if (found) {
        const b = this.batches.get(found.batch)!;
        if (found.claimed || b.state !== BatchState.REFUNDING) throw new Error("InvalidOrder");
        found.claimed = true;
        this.credits += 30_000_000_000_000n;
        return this.nextHash();
      }
    }
    throw new Error("InvalidOrder");
  }

  async withdraw(): Promise<string> {
    if (this.credits === 0n) throw new Error("ZeroCredits");
    this.withdrawnTotal += this.credits;
    this.credits = 0n;
    return this.nextHash();
  }
}

async function runSimulation(): Promise<void> {
  const sim = new SimulatedMarketAdapter();
  sim.addOrders(1n, 4, 8);
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 100_000_000_000_000n,
    maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
  });

  sim.now += 61n;
  let totalActions = 0;
  for (let i = 0; i < 10; i++) {
    const acts = await keeper.tick();
    totalActions += acts.length;
    for (const a of acts) {
      console.log(`[sim] tick=${i} action=${a.kind} batch=${a.batchId ?? "-"} count=${a.orderIds?.length ?? 0}`);
    }
  }
  const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
  console.log(`[sim] completed actions=${totalActions} withdrawnWei=${sim.withdrawnTotal} rssMB=${rssMb}`);
}

async function runLive(): Promise<void> {
  const rpcUrl = process.env.RPC_URL;
  const marketAddress = process.env.MARKET_ADDRESS as `0x${string}` | undefined;
  const privateKey = process.env.PRIVATE_KEY as `0x${string}` | undefined;
  const relayerUrl = process.env.RELAYER_URL ?? "https://relayer.testnet.zama.org";
  const chainId = Number(process.env.CHAIN_ID ?? "97");
  const pollMs = Number(process.env.POLL_INTERVAL_MS ?? "3000");
  const withdrawThresholdWei = BigInt(process.env.WITHDRAW_THRESHOLD_WEI ?? "1000000000000000");
  const maxScanBackBatches = BigInt(
    process.env.MAX_SCAN_BACK_BATCHES ?? DEFAULT_MAX_SCAN_BACK_BATCHES.toString(),
  );

  if (!rpcUrl || !marketAddress || !privateKey) {
    throw new Error("Missing required env vars: RPC_URL, MARKET_ADDRESS, PRIVATE_KEY (or pass --sim)");
  }

  const adapter = new ViemMarketAdapter({
    rpcUrl,
    chainId,
    marketAddress,
    privateKey,
    payoutAddress: process.env.PAYOUT_ADDRESS as `0x${string}` | undefined,
    relayerUrl,
  });
  const keeper = new CallbookKeeper(adapter, {
    withdrawThresholdWei,
    maxScanBackBatches,
  });

  let stopping = false;
  process.on("SIGINT", () => {
    stopping = true;
  });
  process.on("SIGTERM", () => {
    stopping = true;
  });

  console.log(`[keeper] starting on chain ${chainId}, market ${marketAddress}, poll ${pollMs}ms`);
  while (!stopping) {
    try {
      const actions = await keeper.tick();
      for (const a of actions) {
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            ...a,
            batchId: a.batchId?.toString(),
            orderIds: a.orderIds?.map(String),
          }),
        );
      }
    } catch (err) {
      console.error("[keeper] tick error:", err instanceof Error ? err.message : String(err));
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  console.log("[keeper] stopped cleanly");
}

const isMain = process.argv[1]?.endsWith("index.js") || process.argv[1]?.endsWith("index.ts");
if (isMain) {
  const fn = process.argv.includes("--sim") ? runSimulation : runLive;
  fn().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
