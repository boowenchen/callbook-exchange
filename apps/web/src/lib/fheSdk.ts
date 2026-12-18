import type { Address, Hex } from "viem";
import { CHAIN_97_ADDRESSES, PROTOCOL_CONSTANTS } from "../contracts/abi";
import { getPublicTestnetClient } from "./wallet";

export type LiveFheSdkStatus = "unloaded" | "loading" | "ready" | "error";

export interface BrowserFheSession {
  sdkVersion: string;
  chainId: number;
  relayerUrl: string;
  initMs: number;
  encryptOrder(params: {
    marketAddress: Address;
    traderAddress: Address;
    lots: number;
    limitLevel: number;
  }): Promise<{
    encryptedQuantity: Hex;
    encryptedLimit: Hex;
    inputProof: Hex;
    encryptMs: number;
  }>;
  publicDecrypt(handles: readonly Hex[]): Promise<{
    cleartexts: Hex;
    proof: Hex;
    decryptMs: number;
  }>;
  dispose(): void;
}

const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const NON_EMPTY_HEX_RE = /^0x[0-9a-fA-F]{2,}$/;

/**
 * Lazily initializes the official `@zama-fhe/sdk` v3.9+ browser transport on BSC Testnet (chain 97).
 * Never runs on mount, never fakes readiness, and never produces mock handles or empty `0x` proofs.
 */
export async function initializeBrowserZamaSdk(options?: {
  rpcUrl?: string;
  relayerUrl?: string;
  offloadWorkerUrl?: string;
}): Promise<BrowserFheSession> {
  const startedAt = performance.now();
  const rpcUrl = options?.rpcUrl ?? CHAIN_97_ADDRESSES.RPC_URL;

  const [{ createConfig, ZamaSDK }, { bscTestnet: bscTestnetFhe }, { ViemProvider }, { web }] =
    await Promise.all([
      import("@zama-fhe/sdk"),
      import("@zama-fhe/sdk/chains"),
      import("@zama-fhe/sdk/viem"),
      import("@zama-fhe/sdk/web"),
    ]);

  const relayerUrl = options?.relayerUrl?.trim() || bscTestnetFhe.relayerUrl;
  const fheChain = {
    ...bscTestnetFhe,
    network: rpcUrl,
    relayerUrl,
  };

  const publicClient = getPublicTestnetClient(rpcUrl);
  const config = createConfig({
    chains: [fheChain],
    provider: new ViemProvider({ publicClient }),
    relayers: {
      [fheChain.id]: web({
        offloadEncrypt: "auto",
        offloadWorker: options?.offloadWorkerUrl ?? "/encrypt.worker.js",
        timeout: 120_000,
      }),
    },
  });

  const sdk = new ZamaSDK(config);

  // Verify the FHE encryption key / relayer runtime is genuinely reachable before reporting Ready.
  await Promise.race([
    sdk.relayer.fetchFheEncryptionKeyBytes(),
    new Promise<never>((_, reject) =>
      window.setTimeout(
        () => reject(new Error("Timed out after 60s fetching Zama FHE encryption key for chain 97.")),
        60_000
      )
    ),
  ]);
  const initMs = Math.round(performance.now() - startedAt);

  return {
    sdkVersion: "@zama-fhe/sdk@3.9.2",
    chainId: PROTOCOL_CONSTANTS.CHAIN_ID_TESTNET,
    relayerUrl,
    initMs,
    async encryptOrder({ marketAddress, traderAddress, lots, limitLevel }) {
      if (!Number.isInteger(lots) || lots < 1 || BigInt(lots) > PROTOCOL_CONSTANTS.MAX_Q) {
        throw new Error(`Invalid order quantity (${lots}): expected integer in [1, ${PROTOCOL_CONSTANTS.MAX_Q}].`);
      }
      if (!Number.isInteger(limitLevel) || limitLevel < 0 || limitLevel > 255) {
        throw new Error(`Invalid limit price level (${limitLevel}): expected integer in [0, 255].`);
      }
      const t0 = performance.now();
      const result = await sdk.encrypt(
        {
          values: [
            { type: "euint64", value: BigInt(lots) },
            { type: "euint8", value: BigInt(limitLevel) },
          ],
          contractAddress: marketAddress,
          userAddress: traderAddress,
        },
        { timeout: 120_000 }
      );
      const encryptMs = Math.round(performance.now() - t0);

      if (result.encryptedValues.length !== 2) {
        throw new Error(`Expected 2 encrypted handles (q, L), received ${result.encryptedValues.length}.`);
      }
      const [encryptedQuantity, encryptedLimit] = result.encryptedValues;
      if (!BYTES32_HEX_RE.test(encryptedQuantity) || !BYTES32_HEX_RE.test(encryptedLimit)) {
        throw new Error("Zama SDK returned malformed bytes32 ciphertext handles.");
      }
      if (!NON_EMPTY_HEX_RE.test(result.inputProof)) {
        throw new Error("Zama SDK returned an empty or malformed inputProof.");
      }
      return {
        encryptedQuantity,
        encryptedLimit,
        inputProof: result.inputProof,
        encryptMs,
      };
    },
    async publicDecrypt(handles) {
      if (handles.length === 0) {
        throw new Error("No public decryption handles found for this batch.");
      }
      const t0 = performance.now();
      const res = await sdk.decryption.decryptPublicValues([...handles], { timeout: 60_000 });
      const decryptMs = Math.round(performance.now() - t0);
      if (!NON_EMPTY_HEX_RE.test(res.abiEncodedClearValues) || !NON_EMPTY_HEX_RE.test(res.decryptionProof)) {
        throw new Error("Zama relayer returned incomplete public decryption proof.");
      }
      return {
        cleartexts: res.abiEncodedClearValues,
        proof: res.decryptionProof,
        decryptMs,
      };
    },
    dispose() {
      sdk.dispose();
    },
  };
}
