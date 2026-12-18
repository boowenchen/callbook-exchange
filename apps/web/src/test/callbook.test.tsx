import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import {
  CONFIDENTIAL_WBNB_ABI,
  PROTOCOL_CONSTANTS,
  TWO_SIDED_MARKET_ABI,
} from "../contracts/abi";
import { RECORDED_24_BATCHES, verifyConservation } from "../data/batches24";
import { getPeakHcuMetrics, HCU_LIMITS, PRODUCTION_HCU_MEASUREMENTS } from "../data/hcu";
import { classifyFactForActor, REPO_EVIDENCE, REPO_VISIBILITY } from "../data/repoArtifacts";
import { detectWasmIsolation } from "../lib/isolation";
import { buildLadder, computeLadderId } from "../lib/ladder";
import { LAB_PRESETS, runCallbookClearing, simulateThreeVenues, type LabOrder } from "../lib/orderWatchingLab";
import { buildGrantViewerAccessTx, buildSubmitOrderTx } from "../lib/wallet";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(THIS_DIR, "../..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");

describe("24-Batch Exact Conservation & HCU Envelope", () => {
  it("verifies 53,895 lots and 35,830,347 cUSDC conserved with 0 dust and 0 residue across 24 batches", () => {
    const summary = verifyConservation(RECORDED_24_BATCHES);
    expect(summary.totalBatches).toBe(24);
    expect(summary.settledCount).toBe(19);
    expect(summary.cancelledCount).toBe(5);
    expect(summary.totalBuyLots).toBe(53_895);
    expect(summary.totalSellLots).toBe(53_895);
    expect(summary.totalVolumeLots).toBe(53_895);
    expect(summary.totalQuotePaid).toBe(35_830_347);
    expect(summary.totalQuoteReceived).toBe(35_830_347);
    expect(summary.lotDiscrepancy).toBe(0);
    expect(summary.quoteDiscrepancy).toBe(0);
    expect(summary.totalBaseResidue).toBe(0);
    expect(summary.totalQuoteResidue).toBe(0);
    expect(summary.allExact).toBe(true);
  });

  it("detects conservation tampering when a single lot or quote unit is altered", () => {
    const tampered = RECORDED_24_BATCHES.map((b, i) =>
      i === 0 ? { ...b, sellLots: b.sellLots - 1 } : b
    );
    const summary = verifyConservation(tampered);
    expect(summary.allExact).toBe(false);
    expect(summary.lotDiscrepancy).toBe(1);
  });

  it("keeps every K=32 production operation strictly within <= 15M HCU and <= 4M depth", () => {
    const peak = getPeakHcuMetrics(PRODUCTION_HCU_MEASUREMENTS);
    expect(peak.allWithinSafetyEnvelope).toBe(true);
    expect(peak.maxHcu.hcu).toBe(14_713_032);
    expect(peak.maxHcu.hcu).toBeLessThanOrEqual(HCU_LIMITS.SAFETY_HCU_LINE);
    expect(peak.maxDepth.depth).toBe(3_682_064);
    expect(peak.maxDepth.depth).toBeLessThanOrEqual(HCU_LIMITS.SAFETY_DEPTH_LINE);
  });
});

describe("Ladder Generation Parity with TwoSidedMarket._next()", () => {
  it("matches ContinuousBatchesTest K=32 tick prices for center=600 and center=612", () => {
    const grid600 = buildLadder(600, 32);
    expect(grid600).toHaveLength(32);
    expect(grid600[16]).toBe(600);
    expect(grid600[20]).toBe(612); // Batch 1 k*=20 -> p*=612
    expect(grid600[12]).toBe(588); // Batch 2 k*=12 -> p*=588
    for (let i = 1; i < grid600.length; i++) {
      expect(grid600[i]).toBeGreaterThan(grid600[i - 1]);
    }

    const grid612 = buildLadder(612, 32);
    expect(grid612[16]).toBe(612); // Batch 3 k*=16 -> p*=612
    expect(grid612[25]).toBe(639); // Batch 6 k*=25 -> p*=639
    expect(grid612[27]).toBe(645); // Batch 7 k*=27 -> p*=645

    const id = computeLadderId(600, grid600);
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("Order-Watching Lab Simulator", () => {
  it("enforces exact 0-dust conservation on prime rationing ratios and >=3 quorum", () => {
    const grid = buildLadder(600, 32);
    const primeOrders: LabOrder[] = [
      { id: "b1", trader: "B1", side: "buy", lots: 4, limitLevel: 16 },
      { id: "b2", trader: "B2", side: "buy", lots: 3, limitLevel: 16 },
      { id: "b3", trader: "B3", side: "buy", lots: 4, limitLevel: 16 },
      { id: "s1", trader: "S1", side: "sell", lots: 2, limitLevel: 16 },
      { id: "s2", trader: "S2", side: "sell", lots: 2, limitLevel: 16 },
      { id: "s3", trader: "S3", side: "sell", lots: 3, limitLevel: 16 },
    ];
    const res = runCallbookClearing(primeOrders, grid);
    expect(res.ok).toBe(true);
    expect(res.volume).toBe(7); // 7 / 11 prime ratio
    expect(res.dust).toBe(0);

    // Order permutation invariance on clearing price & volume
    const reversed = [...primeOrders].reverse();
    const resRev = runCallbookClearing(reversed, grid);
    expect(resRev.clearingPrice).toBe(res.clearingPrice);
    expect(resRev.volume).toBe(res.volume);
    expect(resRev.dust).toBe(0);

    // Quorum failure (< 3 bids) masks volume to 0
    const lowQuorum = runCallbookClearing(primeOrders.slice(1), grid);
    expect(lowQuorum.ok).toBe(false);
    expect(lowQuorum.volume).toBe(0);
  });

  it("demonstrates 0 leakage in Callbook FHE vs Public AMM and Public Call Auction across all presets", () => {
    for (const preset of LAB_PRESETS) {
      const result = simulateThreeVenues(preset);
      expect(result.callbookFhe.leakageBps).toBe(0);
      expect(result.callbookFhe.conservationDust).toBe(0);
      expect(result.publicCall.conservationDust).toBe(0);
      expect(result.publicAmm.leakageQuoteUnits).toBeGreaterThan(0);
      expect(result.publicCall.leakageQuoteUnits).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("COOP / COEP Cross-Origin Isolation & Static Headers", () => {
  it("detects multi-thread WASM when crossOriginIsolated and SharedArrayBuffer are available", () => {
    const status = detectWasmIsolation({
      crossOriginIsolated: true,
      hasSharedArrayBuffer: true,
      hardwareConcurrency: 8,
    });
    expect(status.isolated).toBe(true);
    expect(status.mode).toBe("multi-thread");
    expect(status.threads).toBe(8);
  });

  it("gracefully degrades to single-thread WASM when crossOriginIsolated is false", () => {
    const status = detectWasmIsolation({
      crossOriginIsolated: false,
      hasSharedArrayBuffer: false,
      hardwareConcurrency: 4,
    });
    expect(status.isolated).toBe(false);
    expect(status.mode).toBe("single-thread");
    expect(status.threads).toBe(1);
    expect(status.detail).toContain("single-threaded WASM");
  });

  it("ships Cloudflare Pages public/_headers with COOP same-origin + COEP credentialless", () => {
    const headersFile = fs.readFileSync(path.join(WEB_ROOT, "public/_headers"), "utf8");
    expect(headersFile).toContain("Cross-Origin-Opener-Policy: same-origin");
    expect(headersFile).toContain("Cross-Origin-Embedder-Policy: credentialless");
    expect(headersFile).toContain("X-Content-Type-Options: nosniff");
    expect(headersFile).toContain("X-Frame-Options: DENY");
  });
});

describe("ABI Parity Against Deployed Solidity Contracts", () => {
  it("matches every function name and constant in TwoSidedMarket.sol, CallbookBook.sol, and ConfidentialWBNB.sol", () => {
    const twoSidedSrc = fs.readFileSync(path.join(REPO_ROOT, "contracts/src/TwoSidedMarket.sol"), "utf8");
    const callbookSrc = fs.readFileSync(path.join(REPO_ROOT, "contracts/src/CallbookBook.sol"), "utf8");
    const cwBnbSrc = fs.readFileSync(path.join(REPO_ROOT, "contracts/src/ConfidentialWBNB.sol"), "utf8");
    const combinedMarketSrc = `${twoSidedSrc}\n${callbookSrc}`;

    const marketFnNames = TWO_SIDED_MARKET_ABI.map((item) => item.name);
    for (const fn of [
      "submitBuy",
      "submitSell",
      "disclose",
      "roll",
      "clearStep",
      "settle",
      "abort",
      "claim",
      "claimRefund",
      "claimShortfall",
      "withdraw",
      "info",
      "prices",
      "counts",
      "result",
      "handles",
      "receipt",
      "viewers",
    ]) {
      expect(marketFnNames).toContain(fn);
      expect(combinedMarketSrc).toContain(`function ${fn}(`);
    }

    // Verify critical protocol constants against Solidity source
    expect(combinedMarketSrc).toContain(`BATCH_WINDOW = ${PROTOCOL_CONSTANTS.BATCH_WINDOW_SEC}`);
    expect(combinedMarketSrc).toContain(`MAX_FULL_CLAIM_BATCH = ${PROTOCOL_CONSTANTS.MAX_FULL_CLAIM_BATCH}`);
    expect(combinedMarketSrc).toContain(`MAX_RATIONED_CLAIM_BATCH = ${PROTOCOL_CONSTANTS.MAX_RATIONED_CLAIM_BATCH}`);
    expect(combinedMarketSrc).toContain(`DEFAULT_DEADLINE = ${PROTOCOL_CONSTANTS.DEFAULT_DEADLINE_SEC}`);
    expect(combinedMarketSrc).toContain("FEE = 1e14");

    // Verify ConfidentialWBNB depositAndWrap
    const cwFnNames = CONFIDENTIAL_WBNB_ABI.map((item) => item.name);
    expect(cwFnNames).toContain("depositAndWrap");
    expect(cwBnbSrc).toContain("function depositAndWrap(address to)");

    // Verify calldata encoding helpers
    const discloseTx = buildGrantViewerAccessTx(
      "0x0000000000000000000000000000000000000001",
      101n,
      "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
    );
    expect(discloseTx.data.startsWith("0x")).toBe(true);

    const buyTx = buildSubmitOrderTx({
      marketAddress: "0x0000000000000000000000000000000000000001",
      side: "buy",
      ladderId: `0x${"11".repeat(32)}`,
      maxBatchId: 2n,
      encryptedQuantity: `0x${"22".repeat(32)}`,
      encryptedLimit: `0x${"33".repeat(32)}`,
      inputProof: "0x1234",
    });
    expect(buyTx.value).toBe(PROTOCOL_CONSTANTS.ORDER_FEE_WEI);
    expect(buyTx.data.startsWith("0x")).toBe(true);
  });
});

describe("Repo Artifacts, Copy Hygiene & End-to-End UI Rendering", () => {
  it("loads visibility.json and evidence.json directly from repo root and classifies perspectives accurately", () => {
    expect(REPO_VISIBILITY.facts.length).toBeGreaterThanOrEqual(8);
    expect(REPO_EVIDENCE.length).toBeGreaterThanOrEqual(10);

    const orderSizeFact = REPO_VISIBILITY.facts.find((f) => f.fact.includes("Individual order size"));
    expect(orderSizeFact).toBeDefined();
    expect(classifyFactForActor(orderSizeFact!, "trader")).toBe("VISIBLE");
    expect(classifyFactForActor(orderSizeFact!, "trader_viewer")).toBe("GRANTED");
    expect(classifyFactForActor(orderSizeFact!, "public")).toBe("HIDDEN");
  });

  it("contains zero AI-slop clichés, zero Co-Authored-By tags, and zero third-party trackers in web source", () => {
    const srcDir = path.join(WEB_ROOT, "src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "test") walk(full);
        } else if (/\.(ts|tsx|css|html)$/.test(entry.name)) {
          files.push(full);
        }
      }
    };
    walk(srcDir);
    files.push(path.join(WEB_ROOT, "index.html"));

    const forbidden = [
      /co-authored-by/i,
      /revolutioniz/i,
      /game-chang/i,
      /delve into/i,
      /google-analytics|googletagmanager|mixpanel|segment\.com|fonts\.googleapis/i,
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const rx of forbidden) {
        expect(content, `Forbidden pattern ${rx} found in ${file}`).not.toMatch(rx);
      }
    }
  });

  it("renders all four terminal tabs and interactive flows cleanly", () => {
    render(<App />);

    // Default Trading Desk + manual advance interaction
    expect(screen.getByText("Callbook Exchange")).toBeInTheDocument();
    expect(screen.getByText("RECORDED 24-BATCH REPLAY")).toBeInTheDocument();
    expect(screen.getByText("32-Level Price Ladder")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /2\. clearStep\(\)/i }));
    expect(screen.getByText(/Manual clearStep\(1\)/i)).toBeInTheDocument();

    // Switch to 24-Batch & HCU Proof
    fireEvent.click(screen.getByRole("tab", { name: /24-Batch & HCU Proof/i }));
    expect(screen.getByText("53,895 lots")).toBeInTheDocument();
    expect(screen.getByText("35,830,347 cUSDC")).toBeInTheDocument();

    // Switch to Order-Watching Lab
    fireEvent.click(screen.getByRole("tab", { name: /Order-Watching Lab/i }));
    expect(
      screen.getByRole("heading", { name: /Order-Watching Lab — Why Batching Needs FHE/i })
    ).toBeInTheDocument();
    expect(screen.getByText("9.3%")).toBeInTheDocument();
    expect(screen.getByText("+60.1 BNB")).toBeInTheDocument();
    expect(screen.getByText("8 txs")).toBeInTheDocument();
    expect(screen.getByText("$394")).toBeInTheDocument();

    // Switch to Visibility & Readiness + 3-perspective switching
    fireEvent.click(screen.getByRole("tab", { name: /Visibility & Readiness/i }));
    expect(screen.getByRole("heading", { name: /Selective Visibility — Who Sees What/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Mainnet Readiness Matrix/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Authorized Viewer \(disclose\)/i }));
    expect(screen.getAllByText("GRANTED (ACL)").length).toBeGreaterThanOrEqual(2);
  });
});
