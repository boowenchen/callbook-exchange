export interface IsolationEnvironment {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer: boolean;
  hardwareConcurrency?: number;
}

export interface WasmThreadingStatus {
  isolated: boolean;
  mode: "multi-thread" | "single-thread";
  threads: number;
  estimatedEncryptSec: string;
  label: string;
  detail: string;
}

/**
 * Evaluates COOP (`same-origin`) + COEP (`credentialless`) cross-origin isolation
 * for Zama browser WASM FHE proof generation, degrading gracefully to single-thread
 * when SharedArrayBuffer is unavailable.
 */
export function detectWasmIsolation(env?: IsolationEnvironment): WasmThreadingStatus {
  const resolved: IsolationEnvironment = env ?? {
    crossOriginIsolated: typeof globalThis !== "undefined" ? Boolean(globalThis.crossOriginIsolated) : false,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
    hardwareConcurrency: typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 1,
  };

  const isolated = Boolean(resolved.crossOriginIsolated && resolved.hasSharedArrayBuffer);
  if (isolated) {
    const cores = Math.max(2, Math.min(resolved.hardwareConcurrency ?? 4, 8));
    return {
      isolated: true,
      mode: "multi-thread",
      threads: cores,
      estimatedEncryptSec: "4–6s",
      label: `WASM Multi-Thread (${cores} workers)`,
      detail:
        "COOP same-origin + COEP credentialless active. SharedArrayBuffer enabled for parallel TFHE client proof generation.",
    };
  }

  return {
    isolated: false,
    mode: "single-thread",
    threads: 1,
    estimatedEncryptSec: "17–19s",
    label: "WASM Single-Thread Fallback",
    detail:
      "crossOriginIsolated is false (missing COOP same-origin + COEP credentialless or embedded context). Client encryption degrades cleanly to single-threaded WASM (~17–19s proof vs ~4–6s multi-thread); wallet popups and RPC remain functional.",
  };
}
