import test from "node:test";
import assert from "node:assert/strict";
import {
  BatchState,
  CallbookKeeper,
  DEFAULT_MAX_SCAN_BACK_BATCHES,
  HCU_BLOCK_LIMIT_SELECTOR,
  isRetryableHcuBlockError,
  MAX_FULL_CLAIM_BATCH,
  MAX_RATIONED_CLAIM_BATCH,
} from "../src/stateMachine.js";
import { SimulatedMarketAdapter } from "../src/index.js";

test("full lifecycle: close -> 6 clearSteps -> settle -> chunked claims (<=6 full, <=2 rationed) -> withdraw", async () => {
  const sim = new SimulatedMarketAdapter();
  sim.addOrders(1n, 5, 9);
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 100_000_000_000_000n,
    maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
  });

  assert.equal((await keeper.tick()).length, 0);
  sim.now += 61n;

  for (let step = 0; step < 6; step++) {
    const acts = await keeper.tick();
    assert.equal(acts.some((a) => a.kind === "clearStep" && a.batchId === 1n), true);
  }
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.DECRYPTING);
  assert.equal(sim.current, 2n);

  const settleActs = await keeper.tick();
  assert.equal(settleActs.some((a) => a.kind === "settle" && a.batchId === 1n), true);
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.SETTLED);

  const claimActs = await keeper.tick();
  const claims = claimActs.filter((a) => a.kind === "claim" && a.batchId === 1n);
  const fullChunks = claims.slice(0, 2).map((c) => c.orderIds!.length);
  const ratChunks = claims.slice(2).map((c) => c.orderIds!.length);
  assert.deepEqual(fullChunks, [6, 3]);
  assert.deepEqual(ratChunks, [2, 2, 1]);
  for (const c of claims) {
    assert.ok(c.orderIds!.length <= MAX_FULL_CLAIM_BATCH);
  }
  for (const n of ratChunks) {
    assert.ok(n <= MAX_RATIONED_CLAIM_BATCH);
  }
  assert.equal((await sim.getUnclaimedOrders(1n)).length, 0);
  assert.ok(sim.withdrawnTotal > 0n);

  // Next tick marks batch 1 done & evicts cache (RT-06)
  await keeper.tick();
  assert.equal(sim.evictedBatches.has(1n), true);
});

test("RT-01 regression: batch stuck in DECRYPTING survives 65 rolling batches (>1h) and still triggers abort() + refunds", async () => {
  const sim = new SimulatedMarketAdapter();
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 10n ** 18n,
    maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
  });

  // Batch 1 enters DECRYPTING while relayer is down for > 1 hour
  sim.addOrders(1n, 3, 3);
  sim.relayerDownBatches.add(1n);
  const b1CloseAt = (await sim.getBatchInfo(1n)).closeAt;
  sim.now = b1CloseAt + 1n;
  for (let i = 0; i < 6; i++) await keeper.tick();
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.DECRYPTING);

  // Continuously roll 64 more batches (1 per minute -> 65 total batches, exceeding the old 32-batch window!)
  for (let b = 2n; b <= 65n; b++) {
    sim.now += 61n;
    await sim.roll();
    const acts = await keeper.tick();
    // Before closeAt + 3600, batch 1 stays tracked in DECRYPTING (deferred)
    if (sim.now <= b1CloseAt + 3600n) {
      assert.equal(acts.some((a) => a.kind === "retry_deferred" && a.batchId === 1n), true);
    }
  }

  // Now sim.now > b1CloseAt + 3600 and sim.current >= 65 (> 32!)
  assert.ok(sim.current >= 65n);
  assert.ok(sim.now > b1CloseAt + 3600n);

  // Run one more tick to finish refunds if abort happened on batch 61..65
  await keeper.tick();
  await keeper.tick();

  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.REFUNDING, "batch 1 aborted after >60 rolling batches");
  assert.equal((await sim.getUnclaimedOrders(1n)).length, 0, "all 6 orders in batch 1 refunded automatically");
});

test("RT-02 regression: canonical HCUBlockLimitExceeded() selector 0xad251174 is recognized and deferred cleanly", async () => {
  assert.equal(HCU_BLOCK_LIMIT_SELECTOR, "0xad251174");
  assert.equal(isRetryableHcuBlockError(new Error("Execution reverted with custom error 0xad251174")), true);
  assert.equal(isRetryableHcuBlockError(new Error("0x9d3c0000")), false);

  const sim = new SimulatedMarketAdapter();
  sim.addOrders(1n, 3, 3);
  sim.failClearStepCount = 2;
  sim.failClearStepError = "ContractFunctionExecutionError: revert data 0xad251174";
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 10n ** 18n,
    maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
  });

  sim.now += 61n;
  const a1 = await keeper.tick();
  assert.equal(a1[0]?.kind, "retry_deferred");
  const a2 = await keeper.tick();
  assert.equal(a2[0]?.kind, "retry_deferred");

  for (let i = 0; i < 10; i++) await keeper.tick();
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.SETTLED);
  assert.equal((await sim.getUnclaimedOrders(1n)).length, 0);
});

test("RT-05 regression: 0-order empty batches are skipped (0 gas) and sub-quorum batches fast-cancel in 1 clearStep", async () => {
  const sim = new SimulatedMarketAdapter();
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 10n ** 18n,
    maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
  });

  // Batch 1 is empty (0 bids, 0 asks) -> closed -> keeper must skip without sending clearStep
  sim.now += 61n;
  const emptyActs = await keeper.tick();
  assert.equal(emptyActs.some((a) => a.kind === "skip_empty" && a.batchId === 1n), true);
  assert.equal(emptyActs.some((a) => a.kind === "clearStep"), false);
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.OPEN);

  // Batch 2 has 2 bids and 1 ask (<3 quorum) -> 1 clearStep fast-cancels directly to REFUNDING
  await sim.roll();
  sim.addOrders(2n, 2, 1);
  sim.now = (await sim.getBatchInfo(2n)).closeAt + 1n;
  const fastCancelActs = await keeper.tick();
  assert.equal(fastCancelActs.some((a) => a.kind === "clearStep" && a.batchId === 2n), true);
  assert.equal((await sim.getBatchInfo(2n)).state, BatchState.REFUNDING);

  // Next tick refunds all 3 orders
  const refActs = await keeper.tick();
  assert.equal(refActs.filter((a) => a.kind === "claimRefund" && a.batchId === 2n).length, 3);
  assert.equal((await sim.getUnclaimedOrders(2n)).length, 0);
});

test("RT-07 regression: race revert on 1 order inside a 6-order claim chunk falls back per-order without starving later batches", async () => {
  const sim = new SimulatedMarketAdapter();
  // Batch 1: 3 rationed buyers + 6 full sellers
  sim.addOrders(1n, 3, 6);
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 100_000_000_000_000n,
    maxScanBackBatches: DEFAULT_MAX_SCAN_BACK_BATCHES,
  });

  sim.now += 61n;
  for (let i = 0; i < 7; i++) await keeper.tick();
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.SETTLED);

  // Also close Batch 2 (3 buys, 3 sells) so it needs clearing in the SAME tick
  sim.addOrders(2n, 3, 3);
  sim.now = (await sim.getBatchInfo(2n)).closeAt + 1n;

  // Simulate a trader front-running 1 of the 6 seller claims right after getUnclaimedOrders() returns
  const origGetUnclaimed = sim.getUnclaimedOrders.bind(sim);
  let injectedRace = false;
  sim.getUnclaimedOrders = async (batchId: bigint) => {
    const list = await origGetUnclaimed(batchId);
    if (batchId === 1n && !injectedRace) {
      injectedRace = true;
      // Mark one seller order claimed underneath the keeper (race condition!)
      const batchOrders = sim.orders.get(1n)!;
      const victim = batchOrders.find((o) => !o.buy)!;
      victim.claimed = true;
    }
    return list;
  };

  const acts = await keeper.tick();
  // The 6-order chunk hit InvalidOrder, fell back to 5 successful individual claims + 1 race_skipped
  const b1Claims = acts.filter((a) => a.kind === "claim" && a.batchId === 1n);
  const b1Race = acts.filter((a) => a.kind === "race_skipped" && a.batchId === 1n);
  assert.ok(b1Claims.length >= 5, "remaining unclaimed orders rescued via per-order fallback");
  assert.equal(b1Race.length, 1, "already-claimed order recorded as race_skipped");
  // Batch 2 was NOT starved and advanced in the exact same tick!
  assert.equal(acts.some((a) => a.kind === "clearStep" && a.batchId === 2n), true, "batch 2 not starved");
  // Keeper withdraw was NOT starved!
  assert.equal(acts.some((a) => a.kind === "withdraw"), true, "withdraw not starved");
});

test("RT-06 regression: doneBatches prunes old entries and memory stays strictly below 128MB cap", async () => {
  const sim = new SimulatedMarketAdapter();
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 10n ** 18n,
    maxScanBackBatches: 96n,
  });

  // Roll 130 empty batches and tick; verify doneBatches stays bounded (~96, not growing to 130)
  for (let b = 1n; b <= 130n; b++) {
    sim.now = (await sim.getBatchInfo(b)).closeAt + 1n;
    await keeper.tick();
    if (b < 130n) await sim.roll();
  }
  assert.ok(keeper.trackedDoneCount <= 97, `expected pruned doneBatches <= 97, got ${keeper.trackedDoneCount}`);
  assert.equal(keeper.trackedActiveCount, 0);

  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  assert.ok(rssMb < 128, `expected RSS < 128MB, got ${rssMb.toFixed(1)}MB`);
});
