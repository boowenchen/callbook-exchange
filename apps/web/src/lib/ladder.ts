import { encodeAbiParameters, keccak256 } from "viem";
import { PROTOCOL_CONSTANTS } from "../contracts/abi";

export interface LadderTick {
  level: number; // 0..K-1
  price: number; // integer quote units per lot (USD/BNB)
  offsetBps: number; // relative to center
  isCenter: boolean;
}

/**
 * Exact TypeScript mirror of TwoSidedMarket._next() in contracts/src/TwoSidedMarket.sol.
 */
export function buildLadder(center: number, K: number = PROTOCOL_CONSTANTS.K): number[] {
  const maxPrice = Number(PROTOCOL_CONSTANTS.MAX_PRICE);
  const safeCenter = Math.max(1, Math.min(Math.floor(center), maxPrice));
  const safeK = Math.max(1, Math.min(Math.floor(K), 32));

  let step = Math.floor(safeCenter / 200);
  if (step === 0) step = 1;

  let below = Math.floor(safeK / 2);
  if (below * step >= safeCenter) {
    below = Math.floor((safeCenter - 1) / step);
  }

  let first = safeCenter - below * step;
  const span = (safeK - 1) * step;
  if (first + span > maxPrice) {
    const excess = span - (maxPrice - safeCenter);
    first = safeCenter - Math.floor((excess + step - 1) / step) * step;
  }

  const grid: number[] = [];
  for (let i = 0; i < safeK; i++) {
    grid.push(first + i * step);
  }
  return grid;
}

export function buildLadderTicks(center: number, K: number = PROTOCOL_CONSTANTS.K): LadderTick[] {
  const grid = buildLadder(center, K);
  return grid.map((price, level) => ({
    level,
    price,
    offsetBps: Math.round(((price - center) / center) * 10_000),
    isCenter: price === center,
  }));
}

/**
 * Builds ladder ticks directly from on-chain `prices(batchId)` without recomputing or forcing K=32 (RT-08).
 */
export function buildTicksFromOnChainPrices(prices: readonly number[]): LadderTick[] {
  if (prices.length === 0) return [];
  const midIdx = Math.floor(prices.length / 2);
  const refCenter = Math.max(1, prices[midIdx]);
  return prices.map((price, level) => ({
    level,
    price,
    offsetBps: Math.round(((price - refCenter) / refCenter) * 10_000),
    isCenter: level === midIdx,
  }));
}

/**
 * Exact keccak256(abi.encode(center, grid)) matching CallbookBook._open().
 */
export function computeLadderId(center: number, grid: readonly number[]): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      [
        { name: "center", type: "uint64" },
        { name: "grid", type: "uint64[]" },
      ],
      [BigInt(center), grid.map((p) => BigInt(p))]
    )
  );
}

export function formatLots(lots: number): string {
  return lots.toLocaleString("en-US");
}

/**
 * Formats 6-decimal raw cUSDC units (1 raw = 10^-6 USDC) with explicit unit & USD equivalent (RT-09).
 */
export function formatRawUsdc(rawUnits: number): string {
  const usd = rawUnits / 1_000_000;
  const usdStr =
    usd >= 0.01 || usd === 0
      ? `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : `$${usd.toFixed(6)}`;
  return `${Math.round(rawUnits).toLocaleString("en-US")} raw cUSDC (${usdStr})`;
}

export function formatBnbFromLots(lots: number): string {
  return (lots * PROTOCOL_CONSTANTS.LOT_SIZE_BNB).toFixed(4);
}

export function formatUsdPrice(price: number): string {
  return `$${price.toLocaleString("en-US")}`;
}

export function shortenHash(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}
