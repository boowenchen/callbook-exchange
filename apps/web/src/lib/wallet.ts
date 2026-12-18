import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeFunctionData,
  http,
  isAddress,
  type Address,
  type Hex,
} from "viem";
import { bscTestnet } from "viem/chains";
import {
  BATCH_STATES,
  CHAIN_97_ADDRESSES,
  CONFIDENTIAL_WBNB_ABI,
  PROTOCOL_CONSTANTS,
  TWO_SIDED_MARKET_ABI,
  USDC_MOCK_ABI,
  type BatchStateName,
} from "../contracts/abi";

interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export interface WalletSession {
  address: Address;
  chainId: number;
  isTestnet97: boolean;
}

export interface LiveMarketSnapshot {
  marketAddress: Address;
  currentBatch: number;
  latestSettled: number;
  nOrders: number;
  state: BatchStateName;
  closeAt: number;
  source: number;
  ladderId: Hex;
  phase: number;
  cursor: number;
  prices: number[];
  bidCount: number;
  askCount: number;
}

export function getPublicTestnetClient(rpcUrl: string = CHAIN_97_ADDRESSES.RPC_URL) {
  return createPublicClient({
    chain: bscTestnet,
    transport: http(rpcUrl),
  });
}

export async function connectInjectedWallet(): Promise<WalletSession> {
  if (typeof window === "undefined" || !window.ethereum) {
    throw new Error("No EIP-1193 browser wallet detected. Install MetaMask or Rabby, or use Recorded 24-Batch Replay.");
  }
  const accounts = (await window.ethereum.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts || accounts.length === 0 || !isAddress(accounts[0])) {
    throw new Error("Wallet returned no account.");
  }
  const chainHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
  const chainId = Number.parseInt(chainHex, 16);
  return {
    address: accounts[0],
    chainId,
    isTestnet97: chainId === PROTOCOL_CONSTANTS.CHAIN_ID_TESTNET,
  };
}

export async function switchToBscTestnet(): Promise<void> {
  if (typeof window === "undefined" || !window.ethereum) {
    throw new Error("No browser wallet detected.");
  }
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0x61" }],
    });
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: "0x61",
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: [CHAIN_97_ADDRESSES.RPC_URL],
            blockExplorerUrls: [CHAIN_97_ADDRESSES.EXPLORER_URL],
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

export async function readLiveMarketState(
  marketAddress: Address,
  rpcUrl: string = CHAIN_97_ADDRESSES.RPC_URL
): Promise<LiveMarketSnapshot> {
  const client = getPublicTestnetClient(rpcUrl);
  const [currentBatch, latestSettled, nOrders] = await Promise.all([
    client.readContract({ address: marketAddress, abi: TWO_SIDED_MARKET_ABI, functionName: "current" }),
    client.readContract({ address: marketAddress, abi: TWO_SIDED_MARKET_ABI, functionName: "latestSettled" }),
    client.readContract({ address: marketAddress, abi: TWO_SIDED_MARKET_ABI, functionName: "nOrders" }),
  ]);

  const [infoTuple, priceGrid, countsTuple] = await Promise.all([
    client.readContract({
      address: marketAddress,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "info",
      args: [currentBatch],
    }),
    client.readContract({
      address: marketAddress,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "prices",
      args: [currentBatch],
    }),
    client.readContract({
      address: marketAddress,
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "counts",
      args: [currentBatch],
    }),
  ]);

  return {
    marketAddress,
    currentBatch: Number(currentBatch),
    latestSettled: Number(latestSettled),
    nOrders: Number(nOrders),
    state: BATCH_STATES[infoTuple[0]] ?? "NONE",
    closeAt: Number(infoTuple[1]),
    source: Number(infoTuple[2]),
    ladderId: infoTuple[3],
    phase: Number(infoTuple[4]),
    cursor: Number(infoTuple[5]),
    prices: priceGrid.map((p) => Number(p)),
    bidCount: Number(countsTuple[0]),
    askCount: Number(countsTuple[1]),
  };
}

/**
 * Encodes `disclose(orderId, viewer)` (spec shorthand: grantViewerAccess) against TwoSidedMarket.
 */
export function buildGrantViewerAccessTx(marketAddress: Address, orderId: bigint, viewer: Address) {
  return {
    to: marketAddress,
    data: encodeFunctionData({
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "disclose",
      args: [orderId, viewer],
    }),
  };
}

/**
 * Encodes `submitBuy` / `submitSell` with exact 0.0001 BNB fee (1e14 wei).
 */
export function buildSubmitOrderTx(params: {
  marketAddress: Address;
  side: "buy" | "sell";
  ladderId: Hex;
  maxBatchId: bigint;
  encryptedQuantity: Hex;
  encryptedLimit: Hex;
  inputProof: Hex;
}) {
  return {
    to: params.marketAddress,
    value: PROTOCOL_CONSTANTS.ORDER_FEE_WEI,
    data: encodeFunctionData({
      abi: TWO_SIDED_MARKET_ABI,
      functionName: params.side === "buy" ? "submitBuy" : "submitSell",
      args: [
        params.ladderId,
        params.maxBatchId,
        params.encryptedQuantity,
        params.encryptedLimit,
        params.inputProof,
      ],
    }),
  };
}

export function buildSetOperatorTx(tokenAddress: Address, marketAddress: Address, untilSec: number) {
  return {
    to: tokenAddress,
    data: encodeFunctionData({
      abi: CONFIDENTIAL_WBNB_ABI,
      functionName: "setOperator",
      args: [marketAddress, untilSec],
    }),
  };
}

export function buildRollTx(marketAddress: Address) {
  return {
    to: marketAddress,
    data: encodeFunctionData({ abi: TWO_SIDED_MARKET_ABI, functionName: "roll" }),
  };
}

export function buildClearStepTx(marketAddress: Address, batchId: bigint) {
  return {
    to: marketAddress,
    data: encodeFunctionData({ abi: TWO_SIDED_MARKET_ABI, functionName: "clearStep", args: [batchId] }),
  };
}

export function buildSettleTx(marketAddress: Address, batchId: bigint, cleartexts: Hex, proof: Hex) {
  return {
    to: marketAddress,
    data: encodeFunctionData({
      abi: TWO_SIDED_MARKET_ABI,
      functionName: "settle",
      args: [batchId, cleartexts, proof],
    }),
  };
}

export async function readLiveBatchHandles(
  marketAddress: Address,
  batchId: bigint,
  rpcUrl: string = CHAIN_97_ADDRESSES.RPC_URL
): Promise<Hex[]> {
  const client = getPublicTestnetClient(rpcUrl);
  const raw = await client.readContract({
    address: marketAddress,
    abi: TWO_SIDED_MARKET_ABI,
    functionName: "handles",
    args: [batchId],
  });
  return [...raw];
}

export function buildAbortTx(marketAddress: Address, batchId: bigint) {
  return {
    to: marketAddress,
    data: encodeFunctionData({ abi: TWO_SIDED_MARKET_ABI, functionName: "abort", args: [batchId] }),
  };
}

export function buildClaimTx(marketAddress: Address, orderIds: bigint[]) {
  return {
    to: marketAddress,
    data: encodeFunctionData({ abi: TWO_SIDED_MARKET_ABI, functionName: "claim", args: [orderIds] }),
  };
}

export function buildClaimRefundTx(marketAddress: Address, orderId: bigint) {
  return {
    to: marketAddress,
    data: encodeFunctionData({ abi: TWO_SIDED_MARKET_ABI, functionName: "claimRefund", args: [orderId] }),
  };
}

export function buildFundingHelperTxs(params: {
  recipient: Address;
  usdcAmountRaw: bigint;
  cwBnbAddress: Address;
  nativeBnbWei: bigint;
  marketAddress?: Address;
  operatorUntilSec?: number;
}) {
  const until = params.operatorUntilSec ?? Math.floor(Date.now() / 1000) + 30 * 86_400;
  return {
    mintUsdc: {
      to: CHAIN_97_ADDRESSES.USDCMock as Address,
      data: encodeFunctionData({
        abi: USDC_MOCK_ABI,
        functionName: "mint",
        args: [params.recipient, params.usdcAmountRaw],
      }),
    },
    approveUsdc: {
      to: CHAIN_97_ADDRESSES.USDCMock as Address,
      data: encodeFunctionData({
        abi: USDC_MOCK_ABI,
        functionName: "approve",
        args: [CHAIN_97_ADDRESSES.cUSDCMock as Address, params.usdcAmountRaw],
      }),
    },
    wrapUsdc: {
      to: CHAIN_97_ADDRESSES.cUSDCMock as Address,
      data: encodeFunctionData({
        abi: CONFIDENTIAL_WBNB_ABI,
        functionName: "wrap",
        args: [params.recipient, params.usdcAmountRaw],
      }),
    },
    depositAndWrapBnb: {
      to: params.cwBnbAddress,
      value: params.nativeBnbWei,
      data: encodeFunctionData({
        abi: CONFIDENTIAL_WBNB_ABI,
        functionName: "depositAndWrap",
        args: [params.recipient],
      }),
    },
    approveOperatorQuote: params.marketAddress
      ? buildSetOperatorTx(CHAIN_97_ADDRESSES.cUSDCMock as Address, params.marketAddress, until)
      : null,
    approveOperatorBase: params.marketAddress
      ? buildSetOperatorTx(params.cwBnbAddress, params.marketAddress, until)
      : null,
  };
}

/**
 * Enforces chainId === 97 (BSC Testnet) immediately before every eth_sendTransaction (RT-04).
 */
export async function sendPreparedTransaction(
  account: Address,
  tx: { to: Address; data: Hex; value?: bigint }
): Promise<Hex> {
  if (typeof window === "undefined" || !window.ethereum) {
    throw new Error("No EIP-1193 wallet available.");
  }
  const chainHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
  const activeChainId = Number.parseInt(chainHex, 16);
  if (activeChainId !== PROTOCOL_CONSTANTS.CHAIN_ID_TESTNET) {
    throw new Error(
      `Refused to send transaction on chain ${activeChainId}. Switch wallet to BSC Testnet (chain 97) first.`
    );
  }
  const walletClient = createWalletClient({
    account,
    chain: bscTestnet,
    transport: custom(window.ethereum),
  });
  return walletClient.sendTransaction({
    account,
    to: tx.to,
    data: tx.data,
    value: tx.value ?? 0n,
  });
}
