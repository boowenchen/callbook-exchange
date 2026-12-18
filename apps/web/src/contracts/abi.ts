export const PROTOCOL_CONSTANTS = {
  CHAIN_ID_TESTNET: 97,
  CHAIN_ID_MAINNET: 56,
  PROTOCOL_ID_TESTNET: 10001,
  PROTOCOL_ID_MAINNET: 1,
  K: 32,
  TICK_BPS: 50, // 0.5% per tick (center / 200)
  BATCH_WINDOW_SEC: 60,
  DEFAULT_DEADLINE_SEC: 3600,
  DEFAULT_MIN_ANCHOR_VOLUME: 10_000n, // 0.01 BNB (10,000 raw cWBNB lots)
  MIN_FUNDED_PER_SIDE: 3,
  MAX_ORDERS_PER_SIDE: 1024,
  MAX_Q: 1_073_741_824n, // 1 << 30
  MAX_PRICE: 8_388_607n, // (1 << 23) - 1
  MAX_VIEWERS_PER_ORDER: 3,
  MAX_FULL_CLAIM_BATCH: 6,
  MAX_RATIONED_CLAIM_BATCH: 2,
  ORDER_FEE_WEI: 100_000_000_000_000n, // 0.0001 BNB (1e14 wei)
  CWBNB_RATE: 1_000_000_000_000n, // 10^12 wei per raw cWBNB unit (decimals = 6)
  LOT_SIZE_BNB: 0.000001, // 1 raw cWBNB = 10^-6 BNB = 1 lot in TwoSidedMarket
} as const;

export const CHAIN_97_ADDRESSES = {
  TwoSidedMarket: "0xD0D4DEa970Ff4a908A964d094aCf84D79840301E",
  ConfidentialWBNB: "0xA4F5dD56813f1AC0d1382cFBB8f298714e2031D4",
  MarketFactory: "0x5F10600E297839cC0BeCDF0e7730ec65aC602c2c",
  TwoSidedMarketImpl: "0x220384A170F31625e7f71b04F8514F1bE5386164",
  ClearingLibrary: "0x4A8535B6B889F232a15049FE550B79c085032494",
  OrdersLibrary: "0x2F5E5eC0241a5269a1DAA32423005858BE58d912",
  WBNB: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd",
  cUSDCMock: "0xbD875FBC6048461f703691793049Da082CeF9e78",
  USDCMock: "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC",
  BNB_ACL_HOST: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36",
  BNB_FHEVM_EXECUTOR: "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08",
  BNB_KMS_VERIFIER: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB",
  BNB_HCU_LIMIT: "0x7bDfa66E82659de3e47C6bc69E97B82f7142441E",
  RPC_URL: "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  FALLBACK_RPC_URL: "https://bsc-testnet-rpc.publicnode.com",
  EXPLORER_URL: "https://testnet.bscscan.com",
} as const;

export const CHAIN_56_ADDRESSES = {
  WBNB: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  EXPLORER_URL: "https://bscscan.com",
} as const;

export const BATCH_STATES = [
  "NONE",
  "OPEN",
  "CLEARING",
  "DECRYPTING",
  "REFUNDING",
  "SETTLED",
] as const;

export type BatchStateName = (typeof BATCH_STATES)[number];

/**
 * Exact ABI matching contracts/src/TwoSidedMarket.sol and CallbookBook.sol.
 */
export const TWO_SIDED_MARKET_ABI = [
  { type: "function", name: "BATCH_WINDOW", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "K", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
  { type: "function", name: "initialCenter", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "FEE", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "MAX_Q", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "MAX_ORDERS", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint16" }] },
  { type: "function", name: "MAX_FULL_CLAIM_BATCH", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "MAX_RATIONED_CLAIM_BATCH", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "DEFAULT_DEADLINE", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "DEFAULT_MIN_ANCHOR_VOLUME", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "minAnchorVolume", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "quote", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "base", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "deadline", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "current", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "latestSettled", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint64" }] },
  { type: "function", name: "nOrders", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "credits", stateMutability: "view", inputs: [{ name: "keeper", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  {
    type: "function",
    name: "info",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      { name: "state", type: "uint8" },
      { name: "closeAt", type: "uint64" },
      { name: "source", type: "uint64" },
      { name: "ladderId", type: "bytes32" },
      { name: "phase", type: "uint8" },
      { name: "cursor", type: "uint8" },
    ],
  },
  {
    type: "function",
    name: "prices",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [{ name: "", type: "uint64[]" }],
  },
  {
    type: "function",
    name: "counts",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      { name: "", type: "uint16" },
      { name: "", type: "uint16" },
    ],
  },
  {
    type: "function",
    name: "result",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "ok", type: "bool" },
          { name: "k", type: "uint8" },
          { name: "volume", type: "uint64" },
          { name: "buyersRationed", type: "bool" },
          { name: "priority", type: "uint64" },
          { name: "level", type: "uint64" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "handles",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [{ name: "", type: "bytes32[]" }],
  },
  {
    type: "function",
    name: "receipt",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "owner", type: "address" },
          { name: "batch", type: "uint64" },
          { name: "buy", type: "bool" },
          { name: "claimed", type: "bool" },
          { name: "limit", type: "bytes32" },
          { name: "requested", type: "bytes32" },
          { name: "q", type: "bytes32" },
          { name: "need", type: "bytes32" },
          { name: "escrow", type: "bytes32" },
          { name: "fill", type: "bytes32" },
          { name: "payment", type: "bytes32" },
          { name: "refund", type: "bytes32" },
          { name: "baseDebt", type: "bytes32" },
          { name: "quoteDebt", type: "bytes32" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "viewers",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "address[]" }],
  },
  {
    type: "function",
    name: "submitBuy",
    stateMutability: "payable",
    inputs: [
      { name: "ladderId", type: "bytes32" },
      { name: "maxBatchId", type: "uint64" },
      { name: "q", type: "bytes32" },
      { name: "limit", type: "bytes32" },
      { name: "proof", type: "bytes" },
    ],
    outputs: [{ name: "id", type: "uint256" }],
  },
  {
    type: "function",
    name: "submitSell",
    stateMutability: "payable",
    inputs: [
      { name: "ladderId", type: "bytes32" },
      { name: "maxBatchId", type: "uint64" },
      { name: "q", type: "bytes32" },
      { name: "limit", type: "bytes32" },
      { name: "proof", type: "bytes" },
    ],
    outputs: [{ name: "id", type: "uint256" }],
  },
  {
    type: "function",
    name: "disclose",
    stateMutability: "nonpayable",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "viewer", type: "address" },
    ],
    outputs: [],
  },
  { type: "function", name: "roll", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "clearStep", stateMutability: "nonpayable", inputs: [{ name: "id", type: "uint64" }], outputs: [] },
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    inputs: [
      { name: "id", type: "uint64" },
      { name: "cleartexts", type: "bytes" },
      { name: "proof", type: "bytes" },
    ],
    outputs: [],
  },
  { type: "function", name: "abort", stateMutability: "nonpayable", inputs: [{ name: "id", type: "uint64" }], outputs: [] },
  { type: "function", name: "claim", stateMutability: "nonpayable", inputs: [{ name: "ids", type: "uint256[]" }], outputs: [] },
  { type: "function", name: "claimRefund", stateMutability: "nonpayable", inputs: [{ name: "id", type: "uint256" }], outputs: [] },
  { type: "function", name: "claimShortfall", stateMutability: "nonpayable", inputs: [{ name: "id", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }], outputs: [] },
] as const;

/**
 * Exact ABI matching contracts/src/ConfidentialWBNB.sol (OZ ERC7984ERC20Wrapper v0.5.3 + depositAndWrap).
 */
export const CONFIDENTIAL_WBNB_ABI = [
  {
    type: "function",
    name: "depositAndWrap",
    stateMutability: "payable",
    inputs: [{ name: "to", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "wrap",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "unwrap",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "encryptedAmount", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "finalizeUnwrap",
    stateMutability: "nonpayable",
    inputs: [
      { name: "burntAmount", type: "bytes32" },
      { name: "cleartextAmount", type: "uint64" },
      { name: "decryptionProof", type: "bytes" },
    ],
    outputs: [],
  },
  { type: "function", name: "rate", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
  { type: "function", name: "underlying", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "confidentialBalanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "setOperator",
    stateMutability: "nonpayable",
    inputs: [
      { name: "operator", type: "address" },
      { name: "until", type: "uint48" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "isOperator",
    stateMutability: "view",
    inputs: [
      { name: "holder", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const USDC_MOCK_ABI = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;
