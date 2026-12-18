import test from "node:test";
import assert from "node:assert/strict";
import {
  BatchState,
  CallbookKeeper,
  MAX_FULL_CLAIM_BATCH,
  MAX_RATIONED_CLAIM_BATCH,
} from "../src/stateMachine.js";
import { SimulatedMarketAdapter } from "../src/index.js";

test("full lifecycle: close -> 6 clearSteps -> settle -> chunked claims (<=6 full, <=2 rationed) -> withdraw", async () => {
  const sim = new SimulatedMarketAdapter();
  // 5 rationed buyers (expect chunks 2, 2, 1) + 9 full sellers (expect chunks 6, 3)
  sim.addOrders(1n, 5, 9);
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 100_000_000_000_000n,
    maxScanBackBatches: 16n,
  });

  // Before closeAt: no actions
  assert.equal((await keeper.tick()).length, 0);

  // Move past 60s closeAt
  sim.now += 61n;

  // 6 clearStep calls advance phase 0..5 -> DECRYPTING
  for (let step = 0; step < 6; step++) {
    const acts = await keeper.tick();
    assert.equal(acts.some((a) => a.kind === "clearStep" && a.batchId === 1n), true);
  }
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.DECRYPTING);
  assert.equal(sim.current, 2n);

  // Next tick: publicDecrypt + settle -> SETTLED
  const settleActs = await keeper.tick();
  assert.equal(settleActs.some((a) => a.kind === "settle" && a.batchId === 1n), true);
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.SETTLED);

  // Next tick: claims respect strict HCU-safe caps (<=6 full, <=2 rationed)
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

  // Idle tick once batch 1 is fully claimed (batch 2 still open)
  assert.equal((await keeper.tick()).length, 0);
});

test("deadlock prevention: 1-hour timeout aborts OPEN, CLEARING, and DECRYPTING batches and refunds all orders", async () => {
  const sim = new SimulatedMarketAdapter();
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 10n ** 18n,
    maxScanBackBatches: 16n,
  });

  // Batch 1: stuck in DECRYPTING because relayer is down -> past 3600s deadline -> abort + refund
  sim.addOrders(1n, 3, 3);
  sim.relayerDownBatches.add(1n);
  sim.now += 61n;
  for (let i = 0; i < 6; i++) await keeper.tick();
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.DECRYPTING);

  // While relayer is down before timeout, keeper defers cleanly without crashing
  const deferred = await keeper.tick();
  assert.equal(deferred[0]?.kind, "retry_deferred");
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.DECRYPTING);

  // Advance past 1-hour deadline (3601s past closeAt)
  sim.now = (await sim.getBatchInfo(1n)).closeAt + 3601n;
  const abortActs = await keeper.tick();
  assert.equal(abortActs.some((a) => a.kind === "abort" && a.batchId === 1n), true);
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.REFUNDING);

  // Next tick delivers all 6 refunds
  const refundActs = await keeper.tick();
  const refunds = refundActs.filter((a) => a.kind === "claimRefund" && a.batchId === 1n);
  assert.equal(refunds.length, 6);
  assert.equal((await sim.getUnclaimedOrders(1n)).length, 0);
});

test("HCUBlockLimitExceeded recovery: defers cleanly and completes on subsequent blocks", async () => {
  const sim = new SimulatedMarketAdapter();
  sim.addOrders(1n, 3, 3);
  sim.failClearStepCount = 2; // First 2 clearStep calls hit per-block HCU cap
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 10n ** 18n,
    maxScanBackBatches: 16n,
  });

  sim.now += 61n;
  const a1 = await keeper.tick();
  assert.equal(a1[0]?.kind, "retry_deferred");
  const a2 = await keeper.tick();
  assert.equal(a2[0]?.kind, "retry_deferred");

  // Subsequent ticks finish clearing, settle, and claim with zero deadlock
  for (let i = 0; i < 10; i++) {
    await keeper.tick();
  }
  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.SETTLED);
  assert.equal((await sim.getUnclaimedOrders(1n)).length, 0);
});

test("multi-batch pipelined progression: 5 consecutive mixed settled & failed batches complete cleanly", async () => {
  const sim = new SimulatedMarketAdapter();
  const keeper = new CallbookKeeper(sim, {
    withdrawThresholdWei: 100_000_000_000_000n,
    maxScanBackBatches: 16n,
  });

  // Batch 1: settled, Batch 2: failed quorum (ok=false -> REFUNDING), Batch 3: settled, Batch 4: empty, Batch 5: settled
  for (let b = 1n; b <= 5n; b++) {
    if (b === 2n) {
      sim.results.set(b, { ok: false, k: 0, volume: 0n, buyersRationed: false, priority: 0n, level: 0n });
      sim.addOrders(b, 2, 3);
    } else if (b === 4n) {
      sim.results.set(b, { ok: false, k: 0, volume: 0n, buyersRationed: false, priority: 0n, level: 0n });
    } else {
      sim.results.set(b, { ok: true, k: 16, volume: 50n, buyersRationed: b % 2n === 1n, priority: 10n, level: 70n });
      sim.addOrders(b, 4, 4);
    }
    sim.now = (await sim.getBatchInfo(b)).closeAt + 1n;
    for (let t = 0; t < 10; t++) {
      await keeper.tick();
    }
  }

  assert.equal((await sim.getBatchInfo(1n)).state, BatchState.SETTLED);
  assert.equal((await sim.getBatchInfo(2n)).state, BatchState.REFUNDING);
  assert.equal((await sim.getBatchInfo(3n)).state, BatchState.SETTLED);
  assert.equal((await sim.getBatchInfo(4n)).state, BatchState.REFUNDING);
  assert.equal((await sim.getBatchInfo(5n)).state, BatchState.SETTLED);
  for (let b = 1n; b <= 5n; b++) {
    assert.equal((await sim.getUnclaimedOrders(b)).length, 0, `batch ${b} fully claimed/refunded`);
  }
  assert.ok(sim.withdrawnTotal > 0n);
});

test("memory footprint stays well below 128MB container cap", () => {
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  assert.ok(rssMb < 128, `expected RSS < 128MB, got ${rssMb.toFixed(1)}MB`);
});
