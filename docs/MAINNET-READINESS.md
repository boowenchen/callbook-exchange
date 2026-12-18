# Mainnet Readiness Matrix (`callbook-exchange`)

This document separates engineering properties **already verified** on local FHEVM and BSC Testnet (chain 97) fork from **external mainnet dependencies** required before a BSC Mainnet (chain 56) production launch. Deploying to mainnet is **not** a one-line address swap.

| Already Verified (Local FHEVM + Chain 97 Fork) | Mainnet-Dependent Prerequisites (BSC Mainnet, Chain 56) |
| --- | --- |
| **Admin-free, non-upgradeable contracts**: `TwoSidedMarket` (EIP-1167 clone), `MarketFactory`, `Clearing`, `Orders`, and `ConfidentialWBNB` contain no owner, no pause switch, and no upgrade path. | **Zama FHEVM protocol live on BSC Mainnet (chain 56)**: Zama's `ZamaConfig` already embeds chain 56 addresses, but live BSC Mainnet coprocessor, KMS, and relayer rollout is externally scheduled by Zama (target 2027 Q1). |
| **Multi-chain config verified**: `CallbookBook` and `ConfidentialWBNB` inherit `ZamaMultiChainConfig` (`confidentialProtocolId()` returns `10001` on chain 97 and `1` on chain 56); clones install `ZamaConfig.getCoprocessorConfig()` in `initialize()`. | **Mainnet `HCULimit` parameters**: Chain 97 enforces 20,000,000 HCU/tx, 5,000,000 depth/tx, and no per-block cap. Mainnet may introduce a per-block HCU ceiling or tighter per-tx limits (our 15M HCU / 4M depth safety margin and keeper `HCUBlockLimitExceeded` retry logic mitigate this, but must be re-verified on chain 56). |
| **Unmodified OpenZeppelin `ERC7984ERC20Wrapper` v0.5.3**: Compiles cleanly under `@fhevm/solidity` 0.14.9, wraps 18-decimal BSC WBNB (`rate = 10^12`, `decimals = 6`), passes wrap/unwrap/rounding/silent-zero-transfer tests, and integrates with live chain 97 `WBNB` (`0xae13...a7cd`) and `cUSDCMock` (`0xbD87...9e78`). | **Official mainnet confidential quote token**: Testnet uses Zama's `cUSDCMock` (`0xbD875FBC6048461f703691793049Da082CeF9e78`). Mainnet requires official Zama/issuer-backed `cUSDT` or `cUSDC` wrapper contracts with verified `maxTotalSupply()` and non-rebasing exact-transfer semantics. |
| **Exact conservation & invariants verified**: 24 consecutive real two-sided FHE batches (0-dust lot & quote conservation), 64 fuzz runs + 112 deterministic brute-force differential seeds, I1–I13 stateful invariants (24 runs × 14 depth = 336 calls), 5/5 mutation tests killed, and Slither 0.11.6 static analysis triaged. | **Independent third-party security audit**: Internal testing, differential fuzzing, mutation testing, and Slither are not a substitute for an external FHE + smart-contract audit before handling real mainnet funds. |
| **Autonomous keeper service (`keeper/`)**: Verified in TypeScript with deterministic simulation tests (6-step clearing, KMS settle, chunked claims capped at 6 full / 2 rationed, 1-hour timeout abort recovery, `HCUBlockLimitExceeded` deferral) inside a strict 128 MB Docker memory limit. | **Mainnet gas economics & fee calibration**: Current public order fee (`0.0001 BNB`, split 60% clearing / 30% claiming / 10% completion) is sized for testnet. Mainnet deployment must re-calibrate `FEE` against live BSC gas prices and Zama protocol fees so third-party keepers remain sustainably profitable. |
| **Timeout recovery (I10)**: Permissionless `abort()` after `closeAt + 3600s` verified from `OPEN`, `CLEARING`, and `DECRYPTING` states, restoring 100% of escrowed principal without admin intervention. | **Relayer & KMS SLA / unwrap availability**: Although market refunds require zero decryption once aborted, unwrapping ERC-7984 balances back to plain WBNB/USDC via `finalizeUnwrap()` relies on Zama public decryption availability. |

## Network Address Summary

| Network | Asset / Contract | Address | Status |
| --- | --- | --- | --- |
| BSC Testnet (97) | Callbook `TwoSidedMarket` (`cWBNB/cUSDCMock`) | `0xD0D4DEa970Ff4a908A964d094aCf84D79840301E` | Live on Chain 97 (EIP-1167 clone of verified impl) |
| BSC Testnet (97) | Callbook `ConfidentialWBNB` (`cWBNB`) | `0xA4F5dD56813f1AC0d1382cFBB8f298714e2031D4` | Live on Chain 97 (Sourcify `exact_match`) |
| BSC Testnet (97) | Callbook `MarketFactory` | `0x5F10600E297839cC0BeCDF0e7730ec65aC602c2c` | Live on Chain 97 (Sourcify `match`) |
| BSC Testnet (97) | Callbook `TwoSidedMarket` (Implementation) | `0x220384A170F31625e7f71b04F8514F1bE5386164` | Live on Chain 97 (Sourcify `match`) |
| BSC Testnet (97) | Callbook `Clearing` (Library) | `0x4A8535B6B889F232a15049FE550B79c085032494` | Live on Chain 97 (Sourcify `exact_match`) |
| BSC Testnet (97) | Callbook `Orders` (Library) | `0x2F5E5eC0241a5269a1DAA32423005858BE58d912` | Live on Chain 97 (Sourcify `exact_match`) |
| BSC Testnet (97) | Official WBNB | `0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd` | Live (`cWBNB.underlying()`) |
| BSC Testnet (97) | Zama Official `cUSDCMock` | `0xbD875FBC6048461f703691793049Da082CeF9e78` | Live (`market.quote()`) |
| BSC Testnet (97) | Zama Official `USDCMock` | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` | Live |
| BSC Testnet (97) | Zama `BNB_ACL_HOST` | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` | Live |
| BSC Testnet (97) | Zama `BNB_FHEVM_EXECUTOR` | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` | Live |
| BSC Testnet (97) | Zama `BNB_KMS_VERIFIER` | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` | Live |
| BSC Testnet (97) | Zama `BNB_HCU_LIMIT` | `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E` | Live (20M tx / 5M depth verified) |
| BSC Mainnet (56) | Official WBNB | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` | Live on BSC Mainnet |
| BSC Mainnet (56) | Official `cUSDT` / `cUSDC` | Pending Zama mainnet launch | Mainnet prerequisite |
