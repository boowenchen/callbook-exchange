// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {EncryptedInput, LibEncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {euint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {console2} from "forge-std/console2.sol";
import {ConfidentialWBNB} from "../src/ConfidentialWBNB.sol";
import {MarketFactory} from "../src/MarketFactory.sol";
import {TwoSidedMarket} from "../src/TwoSidedMarket.sol";
import {Receipt as OrderReceipt} from "../src/Orders.sol";
import {Result, State} from "../src/Clearing.sol";

interface IRealCUSDC {
    function wrap(address to, uint256 amount) external returns (euint64);
    function setOperator(address operator, uint48 until) external;
    function confidentialBalanceOf(address a) external view returns (euint64);
    function confidentialTotalSupply() external view returns (euint64);
    function decimals() external view returns (uint8);
    function underlying() external view returns (address);
}

interface IUSDCMock {
    function mint(address to, uint256 amount) external;
    function approve(address s, uint256 a) external returns (bool);
}

interface IACLv {
    function persistAllowed(bytes32 handle, address account) external view returns (bool);
}

interface IHCULimit {
    function getMaxHCUPerTx() external view returns (uint48);
    function getMaxHCUDepthPerTx() external view returns (uint48);
    function getGlobalHCUCapPerBlock() external view returns (uint48);
}

/// @notice BSC Testnet (chain 97) fork integration tests against live official Zama Core contracts,
///         cUSDCMock (0xbD87...9e78), USDCMock (0xF468...24DC), and BSC Testnet WBNB (0xae13...a7cd).
///         Runs when BNB_SMART_CHAIN_TESTNET_RPC_URL is set (optional FORK_BLOCK pins a block).
contract ForkTest is TestFhevm {
    using LibEncryptedInput for EncryptedInput;

    address constant CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    address constant USDC = 0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC;
    address constant WBNB = 0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd;
    address constant ZAMA_ACL = 0x9Adac873Ae2f737AF011f0778305Cff0B220ac36;
    address constant ZAMA_EXECUTOR = 0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08;
    address constant ZAMA_KMS = 0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB;
    address constant ZAMA_HCU_LIMIT = 0x7bDfa66E82659de3e47C6bc69E97B82f7142441E;

    uint256 constant FEE = 1e14;

    bool internal forked;
    ConfidentialWBNB internal cWbnb;
    MarketFactory internal factory;
    TwoSidedMarket internal market;

    function setUp() public override {
        super.setUp();
        if (bytes(vm.envOr("BNB_SMART_CHAIN_TESTNET_RPC_URL", string(""))).length == 0) return;
        uint256 forkBlock = vm.envOr("FORK_BLOCK", uint256(0));
        if (forkBlock > 0) {
            fhevm.createSelectFork(getFhevmChain("bnb_smart_chain_testnet"), forkBlock);
        } else {
            fhevm.createSelectFork(getFhevmChain("bnb_smart_chain_testnet"));
        }
        forked = true;
        // Pre-fork cUSDCMock total supply handle has no local plaintext unless initialized for fork simulation
        euint64 ts = IRealCUSDC(CUSDC).confidentialTotalSupply();
        forkUnknown(ts, 1e12);
    }

    function _user(uint256 i) internal pure returns (address) {
        return address(uint160(0xB0B0000 + i));
    }

    function _deployExchange(uint8 levels) internal {
        cWbnb = new ConfidentialWBNB(IERC20(WBNB));
        factory = new MarketFactory(CUSDC, levels, 3600, 1);
        market = factory.create(address(cWbnb), 600);
    }

    function _fundBuyer(address u, uint256 quoteRaw) internal {
        vm.deal(u, 1 ether);
        IUSDCMock(USDC).mint(u, quoteRaw);
        vm.startPrank(u);
        IUSDCMock(USDC).approve(CUSDC, quoteRaw);
        IRealCUSDC(CUSDC).wrap(u, quoteRaw);
        IRealCUSDC(CUSDC).setOperator(address(market), uint48(block.timestamp + 1 days));
        cWbnb.setOperator(address(market), uint48(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function _fundSeller(address u, uint256 baseLots) internal {
        uint256 weiAmt = baseLots * 1e12;
        vm.deal(u, weiAmt + 1 ether);
        vm.startPrank(u);
        cWbnb.depositAndWrap{value: weiAmt}(u);
        IRealCUSDC(CUSDC).setOperator(address(market), uint48(block.timestamp + 1 days));
        cWbnb.setOperator(address(market), uint48(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function _verifyLiveContracts() internal view {
        assertGt(CUSDC.code.length, 0, "cUSDCMock code");
        assertGt(USDC.code.length, 0, "USDCMock code");
        assertGt(WBNB.code.length, 0, "WBNB code");
        assertGt(ZAMA_ACL.code.length, 0, "Zama ACL code");
        assertGt(ZAMA_EXECUTOR.code.length, 0, "Zama Executor code");
        assertGt(ZAMA_KMS.code.length, 0, "Zama KMS code");
        assertGt(ZAMA_HCU_LIMIT.code.length, 0, "Zama HCULimit code");

        assertEq(IRealCUSDC(CUSDC).underlying(), USDC, "cUSDCMock underlying");
        assertEq(IRealCUSDC(CUSDC).decimals(), 6, "cUSDCMock decimals");
        assertEq(IERC20Metadata(WBNB).decimals(), 18, "WBNB decimals");
        assertEq(IHCULimit(ZAMA_HCU_LIMIT).getMaxHCUPerTx(), 20_000_000, "chain 97 HCU tx cap");
        assertEq(IHCULimit(ZAMA_HCU_LIMIT).getMaxHCUDepthPerTx(), 5_000_000, "chain 97 HCU depth cap");
    }

    /// @notice Verifies live chain-97 contracts, K=32 production deployment, real cUSDCMock buy & cWBNB sell
    ///         under live HCULimit (20M/5M), persistent ACL entries, and 1-hour timeout refund path.
    function test_fork_chain97_k32AdmissionAclAndRefund() public {
        vm.skip(!forked);
        assertEq(block.chainid, 97);
        _verifyLiveContracts();

        _deployExchange(32);
        assertEq(cWbnb.decimals(), 6, "cWBNB decimals");
        assertEq(cWbnb.rate(), 1e12, "cWBNB rate");
        assertEq(cWbnb.underlying(), WBNB, "cWBNB underlying");
        assertEq(market.K(), 32, "K=32");
        assertEq(market.deadline(), 3600, "1h deadline");
        assertEq(market.MAX_FULL_CLAIM_BATCH(), 6, "claim cap=6");
        assertEq(market.confidentialProtocolId(), 10001, "BSC testnet protocolId");
        assertEq(cWbnb.confidentialProtocolId(), 10001, "cWBNB protocolId");

        address buyer = _user(1);
        address seller = _user(2);
        (,,, bytes32 ladder,,) = market.info(1);

        resetHCU();
        _fundBuyer(buyer, 10_000_000);
        resetHCU();
        EncryptedInput memory eb = encryptValues(tvUint64(500), tvUint8(20), address(market), buyer);
        vm.prank(buyer);
        uint256 buyId = market.submitBuy{value: FEE}(ladder, 1, eb.externalEuint64At(0), eb.externalEuint8At(1), eb.inputProof());

        resetHCU();
        _fundSeller(seller, 1000);
        resetHCU();
        EncryptedInput memory es = encryptValues(tvUint64(400), tvUint8(10), address(market), seller);
        vm.prank(seller);
        uint256 sellId = market.submitSell{value: FEE}(ladder, 1, es.externalEuint64At(0), es.externalEuint8At(1), es.inputProof());

        OrderReceipt memory rb = market.receipt(buyId);
        OrderReceipt memory rs = market.receipt(sellId);
        uint64 expectedNeed = 500 * market.prices(1)[20];
        assertEq(plaintextOf(rb.escrow), expectedNeed, "real cUSDCMock moved exact need");
        assertEq(plaintextOf(rb.q), 500, "funded buy q kept");
        assertEq(plaintextOf(rs.escrow), 400, "real cWBNB moved exact lots");
        assertEq(plaintextOf(rs.q), 400, "funded sell q kept");

        // Verify persistent ACL on real Zama ACL host
        assertTrue(IACLv(ZAMA_ACL).persistAllowed(euint64.unwrap(rb.escrow), address(market)), "market buy escrow ACL");
        assertTrue(IACLv(ZAMA_ACL).persistAllowed(euint64.unwrap(rb.escrow), buyer), "buyer escrow ACL");
        assertTrue(IACLv(ZAMA_ACL).persistAllowed(euint64.unwrap(rs.escrow), address(market)), "market sell escrow ACL");
        assertTrue(IACLv(ZAMA_ACL).persistAllowed(euint64.unwrap(rs.escrow), seller), "seller escrow ACL");

        // Timeout past 1h -> abort -> refund on real cUSDCMock and cWBNB
        (, uint64 closeAt,,,,) = market.info(1);
        vm.warp(closeAt + 3601);
        resetHCU();
        market.abort(1);
        (State st,,,,,) = market.info(1);
        assertEq(uint8(st), uint8(State.REFUNDING), "aborted to REFUNDING");
        resetHCU();
        market.claimRefund(buyId);
        resetHCU();
        market.claimRefund(sellId);

        assertEq(plaintextOf(IRealCUSDC(CUSDC).confidentialBalanceOf(buyer)), 10_000_000, "real cUSDCMock refunded");
        assertEq(plaintextOf(cWbnb.confidentialBalanceOf(seller)), 1000, "real cWBNB refunded");
        console2.log("FORK_CHAIN97_K32_OK|block=", block.number, "|need=", expectedNeed);
    }

    function _verifyForkConservation(uint64 pStar) internal {
        uint64[3] memory sellQ = [uint64(250), 250, 200];
        uint64 sumBuyLots;
        uint64 sumSellQuote;
        for (uint256 i; i < 3; i++) {
            address b = _user(11 + i);
            uint64 bBal = plaintextOf(cWbnb.confidentialBalanceOf(b));
            uint64 qBal = plaintextOf(IRealCUSDC(CUSDC).confidentialBalanceOf(b));
            assertEq(qBal, 10_000_000 - bBal * pStar, "buyer exact quote balance");
            sumBuyLots += bBal;
        }
        for (uint256 i; i < 3; i++) {
            address s = _user(14 + i);
            uint64 qBal = plaintextOf(IRealCUSDC(CUSDC).confidentialBalanceOf(s));
            uint64 bBal = plaintextOf(cWbnb.confidentialBalanceOf(s));
            assertEq(bBal, 1000 - sellQ[i], "seller exact base balance");
            assertEq(qBal, sellQ[i] * pStar, "seller exact proceeds");
            sumSellQuote += qBal;
        }
        assertEq(sumBuyLots, 700, "exact buyer lot conservation");
        assertEq(sumSellQuote, 700 * pStar, "exact quote conservation");
        assertEq(plaintextOf(IRealCUSDC(CUSDC).confidentialBalanceOf(address(market))), 0, "0 cUSDC residue");
        assertEq(plaintextOf(cWbnb.confidentialBalanceOf(address(market))), 0, "0 cWBNB residue");
        console2.log("FORK_CHAIN97_CONSERVATION|lots=", sumBuyLots, "|quote=", sumSellQuote);
    }

    /// @notice Full end-to-end two-sided clearing, KMS signature settle, and exact conservation
    ///         on live chain-97 cUSDCMock + ConfidentialWBNB(real WBNB).
    function test_fork_chain97_twoSidedSettlementExactConservation() public {
        vm.skip(!forked);
        assertEq(block.chainid, 97);

        _deployExchange(8);
        uint64[3] memory buyQ = [uint64(400), 300, 300];
        uint64[3] memory sellQ = [uint64(250), 250, 200];
        (,,, bytes32 ladder,,) = market.info(1);
        uint256[6] memory ids;

        for (uint256 i; i < 3; i++) {
            address b = _user(11 + i);
            resetHCU();
            _fundBuyer(b, 10_000_000);
            resetHCU();
            EncryptedInput memory e = encryptValues(tvUint64(buyQ[i]), tvUint8(6), address(market), b);
            vm.prank(b);
            ids[i] = market.submitBuy{value: FEE}(ladder, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        }
        for (uint256 i; i < 3; i++) {
            address s = _user(14 + i);
            resetHCU();
            _fundSeller(s, 1000);
            resetHCU();
            EncryptedInput memory e = encryptValues(tvUint64(sellQ[i]), tvUint8(2), address(market), s);
            vm.prank(s);
            ids[3 + i] =
                market.submitSell{value: FEE}(ladder, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        }

        (, uint64 closeAt,,,,) = market.info(1);
        vm.warp(closeAt + 1);
        for (uint256 stepIdx; stepIdx < 5; stepIdx++) {
            resetHCU();
            market.clearStep(1);
        }
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(market.handles(1));
        resetHCU();
        market.settle(1, pt.abiEncoded(), proof);

        Result memory res = market.result(1);
        assertTrue(res.ok, "fork batch settled");
        assertEq(res.volume, 700, "exact matched lots = 700");
        assertTrue(res.buyersRationed, "buyers rationed");
        uint64 pStar = market.prices(1)[res.k];

        uint256[] memory bPair = new uint256[](2);
        bPair[0] = ids[0];
        bPair[1] = ids[1];
        resetHCU();
        market.claim(bPair);
        uint256[] memory bLast = new uint256[](1);
        bLast[0] = ids[2];
        resetHCU();
        market.claim(bLast);
        uint256[] memory sAll = new uint256[](3);
        sAll[0] = ids[3];
        sAll[1] = ids[4];
        sAll[2] = ids[5];
        resetHCU();
        market.claim(sAll);

        _verifyForkConservation(pStar);
        console2.log("FORK_CHAIN97_SETTLED_OK|block=", block.number, "|p*=", pStar);
    }
}
