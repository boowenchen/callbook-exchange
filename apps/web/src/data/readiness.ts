export interface ReadinessRow {
  area: string;
  verified: string;
  mainnetPrerequisite: string;
}

export const MAINNET_READINESS_MATRIX: readonly ReadinessRow[] = [
  {
    area: "Governance & Immutability",
    verified:
      "Admin-free, non-upgradeable contracts: TwoSidedMarket (EIP-1167 clone), MarketFactory, Clearing, Orders, and ConfidentialWBNB have zero owner, zero pause switch, and zero upgrade path.",
    mainnetPrerequisite:
      "Zama FHEVM protocol live on BSC Mainnet (chain 56): ZamaConfig already embeds chain 56 addresses, but live BSC Mainnet coprocessor, KMS, and relayer activation is scheduled externally by Zama (target 2027 Q1).",
  },
  {
    area: "Multi-Chain & HCU Envelope",
    verified:
      "ZamaMultiChainConfig verified (protocolId 10001 on chain 97, 1 on chain 56). All production calls verified <= 14.71M HCU and <= 3.68M depth vs chain 97 caps (20M HCU / 5M depth).",
    mainnetPrerequisite:
      "Mainnet HCULimit parameters: Chain 97 currently enforces no per-block HCU cap. Mainnet may introduce per-block ceilings or tighter per-tx limits that must be re-verified on chain 56.",
  },
  {
    area: "Confidential Token Wrappers",
    verified:
      "Unmodified OpenZeppelin ERC7984ERC20Wrapper v0.5.3 compiles under @fhevm/solidity 0.14.9, wraps 18-decimal WBNB (rate 10^12, decimals 6), and integrates with live chain 97 WBNB and cUSDCMock.",
    mainnetPrerequisite:
      "Official mainnet confidential quote token: Testnet uses Zama cUSDCMock (0xbD87...9e78). Mainnet requires official Zama/issuer-backed cUSDT or cUSDC wrappers with verified maxTotalSupply() and non-rebasing exact transfers.",
  },
  {
    area: "Correctness & Security",
    verified:
      "24 consecutive FHE batches (0 dust), 64 fuzz runs + 112 brute-force differential seeds, stateful invariants I1–I13 (336 calls), 5/5 substantive mutants killed, Slither 0.11.6 triaged (0 Critical / 0 High).",
    mainnetPrerequisite:
      "Independent third-party security audit: Internal testing, differential fuzzing, mutation tests, and Slither do not replace an external FHE + smart-contract audit prior to mainnet funds.",
  },
  {
    area: "Keeper & Fee Economics",
    verified:
      "Autonomous TypeScript keeper verified in simulation (6-step clear, settle, <=6 full / <=2 rationed claims, 1h abort recovery, HCUBlockLimitExceeded deferral) under 128 MB Docker memory cap (99.9 MB RSS).",
    mainnetPrerequisite:
      "Mainnet gas economics & fee calibration: Current 0.0001 BNB per-order fee (60% clearing / 30% claiming / 10% completion) is sized for testnet and must be calibrated against live BSC gas and Zama protocol fees.",
  },
  {
    area: "Timeout & Liveness",
    verified:
      "Permissionless abort() after closeAt + 3600s verified from OPEN, CLEARING, and DECRYPTING states, returning 100% of escrowed confidential principal with zero admin or KMS dependency.",
    mainnetPrerequisite:
      "Relayer & KMS unwrap SLA: Market refunds require zero decryption once aborted, but unwrapping ERC-7984 back to plain ERC-20 via finalizeUnwrap() still depends on Zama public decryption availability.",
  },
] as const;

export interface NetworkAddressRow {
  network: string;
  asset: string;
  address: string;
  status: string;
}

export const NETWORK_ADDRESSES: readonly NetworkAddressRow[] = [
  { network: "BSC Testnet (97)", asset: "Callbook TwoSidedMarket (cWBNB/cUSDCMock)", address: "0xD0D4DEa970Ff4a908A964d094aCf84D79840301E", status: "Live on Chain 97 (EIP-1167 clone · block 149,224,316)" },
  { network: "BSC Testnet (97)", asset: "Callbook ConfidentialWBNB (cWBNB)", address: "0xA4F5dD56813f1AC0d1382cFBB8f298714e2031D4", status: "Live on Chain 97 (Sourcify exact_match)" },
  { network: "BSC Testnet (97)", asset: "Callbook MarketFactory", address: "0x5F10600E297839cC0BeCDF0e7730ec65aC602c2c", status: "Live on Chain 97 (Sourcify match)" },
  { network: "BSC Testnet (97)", asset: "Callbook TwoSidedMarket (Impl)", address: "0x220384A170F31625e7f71b04F8514F1bE5386164", status: "Live on Chain 97 (Sourcify match)" },
  { network: "BSC Testnet (97)", asset: "Callbook Clearing (Library)", address: "0x4A8535B6B889F232a15049FE550B79c085032494", status: "Live on Chain 97 (Sourcify exact_match)" },
  { network: "BSC Testnet (97)", asset: "Callbook Orders (Library)", address: "0x2F5E5eC0241a5269a1DAA32423005858BE58d912", status: "Live on Chain 97 (Sourcify exact_match)" },
  { network: "BSC Testnet (97)", asset: "Official WBNB", address: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd", status: "Live (cWBNB.underlying())" },
  { network: "BSC Testnet (97)", asset: "Zama Official cUSDCMock", address: "0xbD875FBC6048461f703691793049Da082CeF9e78", status: "Live (market.quote())" },
  { network: "BSC Testnet (97)", asset: "Zama Official USDCMock", address: "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC", status: "Live" },
  { network: "BSC Testnet (97)", asset: "Zama BNB_ACL_HOST", address: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36", status: "Live" },
  { network: "BSC Testnet (97)", asset: "Zama BNB_FHEVM_EXECUTOR", address: "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08", status: "Live" },
  { network: "BSC Testnet (97)", asset: "Zama BNB_KMS_VERIFIER", address: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB", status: "Live" },
  { network: "BSC Testnet (97)", asset: "Zama BNB_HCU_LIMIT", address: "0x7bDfa66E82659de3e47C6bc69E97B82f7142441E", status: "Live (20M HCU / 5M depth verified)" },
  { network: "BSC Mainnet (56)", asset: "Official WBNB", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", status: "Live on BSC Mainnet" },
  { network: "BSC Mainnet (56)", asset: "Official cUSDT / cUSDC", address: "Pending Zama BSC Mainnet launch", status: "Mainnet prerequisite" },
] as const;

/**
 * BSC Mainnet empirical dataset (72h sniping + 24h sandwich measurement).
 * Blocks 139,445,529 -> 140,021,132 (2026-12-15 to 2026-12-18 UTC+8).
 */
export const BSC_EMPIRICAL_DATA = {
  blockRange: "139,445,529 -> 140,021,132",
  windowHours: 72,
  bnbPriceUsd: 432.5,
  flapTotalTokens: 27_622,
  flapBlock0SnipePct: 9.3,
  flapBlock3SnipePct: 19.7,
  flapBlock0RealizedBnb: 60.1,
  flapBlock3RealizedBnb: 102.3,
  flapSharedFunderPct: 10.9,
  flapSharedFunderClusters: 234,
  flapCreatorFundedPct: 8.3,
  fourMemeTotalTokens: 9_367,
  fourMemeBlock0SnipePct: 2.4,
  fourMemeBlock3SnipePct: 3.6,
  sandwichWindowHours: 24,
  sandwichSwapsAnalyzed: 989_942, // 364,191 Flap + 35,948 four.meme + 589,803 Pancake V2
  strictValidSandwiches: 8,
  strictVictimLossUsd: 394,
  weakHeuristicMatches: 20,
  largestStrictSandwich: {
    venue: "Flap bonding curve (strict adjacent)",
    block: 139_901_177,
    victimLossUsd: 342.2,
    attackerGrossUsd: 284.6,
    frontrunTx: "0xf44843261fc32de418376102cfc862477052eeb6021bd1a83c487efec76fd88c",
    victimTx: "0x1157382ac4d8589597f048bd94def3273af240ffa0bc65f90385f7e6a0c8ed14",
    backrunTx: "0x47723cd526274dcfac316e1b726387a546da9d68ac56db8be680897719020e9b",
  },
} as const;
