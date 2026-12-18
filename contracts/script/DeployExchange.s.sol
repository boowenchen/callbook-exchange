// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ConfidentialWBNB} from "../src/ConfidentialWBNB.sol";
import {MarketFactory} from "../src/MarketFactory.sol";
import {TwoSidedMarket} from "../src/TwoSidedMarket.sol";

/// @title DeployExchange
/// @notice Deploys ConfidentialWBNB, MarketFactory (K=32, deadline=3600s), and the cWBNB/quote TwoSidedMarket.
///         Defaults to BSC Testnet (chain 97) official WBNB and Zama cUSDCMock addresses.
///         Supports BSC Mainnet (chain 56) when QUOTE_TOKEN is supplied via environment variable.
contract DeployExchange is Script {
    // BSC Testnet (chain 97)
    address public constant BSC_TESTNET_WBNB = 0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd;
    address public constant BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    address public constant BSC_TESTNET_USDC = 0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC;

    // BSC Mainnet (chain 56)
    address public constant BSC_MAINNET_WBNB = 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c;

    uint8 public constant DEFAULT_LEVELS = 32;
    uint64 public constant DEFAULT_DEADLINE = 3600;
    uint64 public constant DEFAULT_MIN_ANCHOR_VOLUME = 10_000; // 0.01 BNB (prevents dust wash-trade ladder drift)
    uint64 public constant DEFAULT_CENTER = 600; // $600 / BNB (1 raw cWBNB = 1e-6 BNB, 1 raw cUSDC = 1e-6 USDC)

    function run()
        external
        returns (ConfidentialWBNB cWbnb, MarketFactory factory, TwoSidedMarket market)
    {
        address wbnb;
        address quoteToken;
        if (block.chainid == 97) {
            wbnb = vm.envOr("WBNB_ADDRESS", BSC_TESTNET_WBNB);
            quoteToken = vm.envOr("QUOTE_TOKEN", BSC_TESTNET_CUSDC);
        } else if (block.chainid == 56) {
            wbnb = vm.envOr("WBNB_ADDRESS", BSC_MAINNET_WBNB);
            quoteToken = vm.envAddress("QUOTE_TOKEN");
        } else {
            wbnb = vm.envAddress("WBNB_ADDRESS");
            quoteToken = vm.envAddress("QUOTE_TOKEN");
        }
        uint64 initialCenter = uint64(vm.envOr("INITIAL_CENTER", uint256(DEFAULT_CENTER)));
        uint64 minAnchor = uint64(vm.envOr("MIN_ANCHOR_VOLUME", uint256(DEFAULT_MIN_ANCHOR_VOLUME)));

        vm.startBroadcast();
        cWbnb = new ConfidentialWBNB(IERC20(wbnb));
        factory = new MarketFactory(quoteToken, DEFAULT_LEVELS, DEFAULT_DEADLINE, minAnchor);
        market = factory.create(address(cWbnb), initialCenter);
        vm.stopBroadcast();

        require(cWbnb.underlying() == wbnb, "cWBNB underlying mismatch");
        require(cWbnb.decimals() == 6, "cWBNB decimals mismatch");
        require(cWbnb.rate() == 1e12, "cWBNB rate mismatch");
        require(market.K() == DEFAULT_LEVELS, "K mismatch");
        require(market.deadline() == DEFAULT_DEADLINE, "deadline mismatch");
        require(market.minAnchorVolume() == minAnchor, "minAnchorVolume mismatch");
        require(market.MAX_FULL_CLAIM_BATCH() == 6, "claim batch limit mismatch");

        console2.log("Chain ID:", block.chainid);
        console2.log("Protocol ID:", market.confidentialProtocolId());
        console2.log("WBNB:", wbnb);
        console2.log("Quote token:", quoteToken);
        console2.log("ConfidentialWBNB:", address(cWbnb));
        console2.log("MarketFactory:", address(factory));
        console2.log("TwoSidedMarket (cWBNB/quote):", address(market));
        console2.log("Initial center (USD/BNB):", initialCenter);
    }
}
