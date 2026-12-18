// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {
    Base,
    Plaintexts,
    State,
    Result,
    TwoSidedMarket,
    MarketFactory,
    ConfidentialWBNB,
    EncryptedInput,
    LibEncryptedInput
} from "./Base.t.sol";
import {Orders, Receipt as Ticket} from "../src/Orders.sol";
import {FHE, euint64, ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

contract FundingProbe is ZamaMultiChainConfig {
    function check(uint64 q, uint64 need, uint64 t) external returns (ebool) {
        return Orders.isFunded(FHE.asEuint64(q), FHE.asEuint64(need), FHE.asEuint64(t));
    }
}

contract RestrictedWBNB is ConfidentialWBNB {
    bool public hold;

    constructor(IERC20 wbnb) ConfidentialWBNB(wbnb) {}

    function pausePayment(bool pause) external {
        hold = pause;
    }

    function confidentialTransfer(address to, euint64 amount) public override(ERC7984, IERC7984) returns (euint64) {
        return super.confidentialTransfer(to, hold ? FHE.asEuint64(0) : amount);
    }
}

contract MarketTest is Base {
    using LibEncryptedInput for EncryptedInput;

    function test_initializationAndMultiChainConfig() public {
        _deploy(32);
        assertEq(eng.K(), 32);
        assertEq(eng.deadline(), 3600);
        assertEq(eng.MAX_FULL_CLAIM_BATCH(), 6);
        assertEq(eng.MAX_RATIONED_CLAIM_BATCH(), 2);
        assertEq(eng.confidentialProtocolId(), type(uint256).max); // local chain 31337
        assertEq(cB.confidentialProtocolId(), type(uint256).max);

        // Verify ZamaMultiChainConfig protocol IDs for BSC Testnet (97) and BSC Mainnet (56)
        vm.chainId(97);
        assertEq(eng.confidentialProtocolId(), 10001);
        assertEq(cB.confidentialProtocolId(), 10001);
        vm.chainId(56);
        assertEq(eng.confidentialProtocolId(), 1);
        assertEq(cB.confidentialProtocolId(), 1);
        vm.chainId(31337);

        vm.expectRevert();
        eng.initialize(address(cQ), address(cB), 8, 100, 50, 1);
        // RT-11: implementation contract itself is permanently locked against direct initialization
        address impl = factory.implementation();
        vm.expectRevert();
        TwoSidedMarket(impl).initialize(address(cQ), address(cB), 32, 600, 3600, 10_000);
        vm.expectRevert();
        new MarketFactory(address(cQ), 33, 10, 1);
        vm.expectRevert();
        new MarketFactory(address(cQ), 0, 10, 1);
        vm.expectRevert();
        new MarketFactory(address(cQ), 1, 0, 1);

        MarketFactory f = new MarketFactory(address(cQ), 32, 3600, 10_000);
        vm.expectRevert();
        f.create(address(cQ), 100);
        vm.expectRevert();
        f.create(address(cB), 0);
        vm.expectRevert();
        f.create(address(cB), 1 << 23);

        assertEq(f.create(address(cB), 1).prices(1)[0], 1);
        assertEq(f.create(address(cB), (1 << 23) - 1).prices(1)[31], (1 << 23) - 1);
        assertEq(_close(1), block.timestamp + 60);

        vm.expectRevert();
        eng.roll();
    }

    function test_ladderAndMaxBatch() public {
        _deploy(8);
        address u = _user(0);
        _fund(u, 100_000, 10);
        bytes32 h = _ladder(1);
        EncryptedInput memory e = encryptValues(tvUint64(1), tvUint8(2), address(eng), u);
        vm.startPrank(u);
        vm.expectRevert();
        eng.submitBuy(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        vm.expectRevert();
        eng.submitBuy{value: FEE}(bytes32(0), 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        vm.warp(_close(1));
        vm.expectRevert();
        eng.clearStep(1);
        eng.submitBuy{value: FEE}(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        vm.warp(block.timestamp + 1);
        vm.expectRevert();
        eng.submitBuy{value: FEE}(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        eng.submitBuy{value: FEE}(h, 2, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        vm.stopPrank();
        assertEq(eng.receipt(1).batch, 2);
        assertEq(_ladder(2), h);
    }

    function test_signedSettlementPipeline() public {
        _deploy(8);
        _seed();
        _steps(1);
        assertEq(eng.current(), 2);
        assertEq(_ladder(1), _ladder(2));
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(eng.handles(1));
        bytes memory bad = p.abiEncoded();
        bad[95] = bytes1(uint8(bad[95]) ^ 1);
        vm.expectRevert();
        eng.settle(1, bad, proof);
        vm.expectRevert();
        eng.settle(2, p.abiEncoded(), proof);
        vm.expectRevert();
        eng.clearStep(1);
        vm.warp(_close(2) + 1);
        eng.settle(1, p.abiEncoded(), proof);
        vm.expectRevert();
        eng.settle(1, p.abiEncoded(), proof);
        eng.roll();
        (,, uint64 source,,,) = eng.info(3);
        assertEq(source, 1);
        assertEq(eng.prices(3)[4], eng.prices(1)[3]);
        assertNotEq(_ladder(1), _ladder(3));
        vm.warp(_close(1) + DEADLINE + 1);
        vm.expectRevert();
        eng.abort(1);
    }

    function _abortAt(uint8 stage) private {
        _deploy(8);
        _seed();
        vm.expectRevert();
        eng.claimRefund(0);
        vm.expectRevert();
        eng.claim(_ids(0, 1));
        vm.expectRevert();
        eng.claimShortfall(0);
        vm.warp(_close(1) + 1);
        if (stage == 1) eng.clearStep(1);
        if (stage == 2) _steps(1);
        // At exact 1-hour boundary (closeAt + 3600), abort must still revert
        vm.warp(_close(1) + DEADLINE);
        vm.expectRevert();
        eng.abort(1);
        // 1 second past 1-hour deadline (closeAt + 3601), normal steps stop and anyone can abort
        vm.warp(block.timestamp + 1);
        vm.expectRevert();
        eng.clearStep(1);
        vm.expectRevert();
        eng.settle(1, "", "");
        vm.prank(_user(66));
        eng.abort(1);
        assertEq(uint8(_state(1)), uint8(State.REFUNDING));
        vm.expectRevert();
        eng.abort(1);
        vm.expectRevert();
        eng.claim(_ids(0, 1));
        for (uint256 i; i < 6; i++) {
            eng.claimRefund(i);
        }
        vm.expectRevert();
        eng.claimRefund(0);
        for (uint256 i; i < 3; i++) {
            assertEq(_balQ(_user(i)), 1e10);
            assertEq(_balB(_user(i)), 1000);
        }
        assertEq(eng.credits(address(this)) + eng.credits(_user(66)), 6 * FEE);
        assertEq(eng.latestSettled(), 0);
    }

    function test_abortOpenAfter1Hour() public {
        _abortAt(0);
    }

    function test_abortClearingAfter1Hour() public {
        _abortAt(1);
    }

    function test_abortDecryptingAfter1Hour() public {
        _abortAt(2);
    }

    function test_feesClaimLimitSixAndReplay() public {
        _deploy(8);
        // Submit 7 sells (full side) and 3 buys (rationed side) so we can test 6 vs 7 full-side batch claim
        for (uint256 i; i < 3; i++) {
            _fund(_user(i), 1e10, 1000);
            _buy(_user(i), 20, 5); // ids 0,1,2 -> total bid 60
        }
        for (uint256 i; i < 7; i++) {
            _fund(_user(10 + i), 0, 1000);
            _sell(_user(10 + i), 3, 2); // ids 3..9 -> total ask 21 (full side)
        }
        _clear(1);
        assertTrue(eng.result(1).buyersRationed);

        // 0 orders -> revert
        vm.expectRevert();
        eng.claim(_ids(0, 0));
        // 7 full-side orders -> revert (hard cap is 6 to keep HCU <= 15M)
        vm.expectRevert();
        eng.claim(_ids(3, 7));
        // 3 rationed-side orders -> revert (hard cap is 2)
        vm.expectRevert();
        eng.claim(_ids(0, 3));
        // Refund on settled batch -> revert
        vm.expectRevert();
        eng.claimRefund(0);
        // Duplicate ID in batch -> revert
        uint256[] memory dup = _ids(0, 2);
        dup[1] = 0;
        vm.expectRevert();
        eng.claim(dup);
        assertFalse(eng.receipt(0).claimed);

        // 6 full-side orders in one tx -> succeeds!
        eng.claim(_ids(3, 6));
        // 7th full-side order individually
        eng.claim(_ids(9, 1));
        // 2 rationed-side orders in one tx -> succeeds!
        eng.claim(_ids(0, 2));
        // 3rd rationed-side order
        eng.claim(_ids(2, 1));

        // Double claim -> revert
        vm.expectRevert();
        eng.claim(_ids(0, 1));

        assertEq(eng.credits(address(this)), 10 * FEE);
        vm.expectRevert();
        eng.withdraw(payable(address(0)));
        eng.withdraw(payable(_user(60)));
        assertEq(_user(60).balance, 10 * FEE);
        vm.expectRevert();
        eng.withdraw(payable(_user(60)));
    }

    function _assertAclGranted(Ticket memory r, address who) internal view {
        IACL acl = IACL(fhevm.protocol().acl);
        assertTrue(acl.persistAllowed(euint8.unwrap(r.limit), who));
        assertTrue(acl.persistAllowed(euint64.unwrap(r.requested), who));
        assertTrue(acl.persistAllowed(euint64.unwrap(r.q), who));
        assertTrue(acl.persistAllowed(euint64.unwrap(r.need), who));
        assertTrue(acl.persistAllowed(euint64.unwrap(r.escrow), who));
        if (r.claimed) {
            assertTrue(acl.persistAllowed(euint64.unwrap(r.payment), who));
            assertTrue(acl.persistAllowed(euint64.unwrap(r.refund), who));
            assertTrue(acl.persistAllowed(euint64.unwrap(r.fill), who));
            assertTrue(acl.persistAllowed(euint64.unwrap(r.baseDebt), who));
            assertTrue(acl.persistAllowed(euint64.unwrap(r.quoteDebt), who));
        }
    }

    function _assertAclDenied(Ticket memory r, address who) internal view {
        IACL acl = IACL(fhevm.protocol().acl);
        assertFalse(acl.persistAllowed(euint8.unwrap(r.limit), who));
        assertFalse(acl.persistAllowed(euint64.unwrap(r.requested), who));
        assertFalse(acl.persistAllowed(euint64.unwrap(r.q), who));
        assertFalse(acl.persistAllowed(euint64.unwrap(r.need), who));
        assertFalse(acl.persistAllowed(euint64.unwrap(r.escrow), who));
        if (r.claimed) {
            assertFalse(acl.persistAllowed(euint64.unwrap(r.payment), who));
            assertFalse(acl.persistAllowed(euint64.unwrap(r.refund), who));
            assertFalse(acl.persistAllowed(euint64.unwrap(r.fill), who));
            assertFalse(acl.persistAllowed(euint64.unwrap(r.baseDebt), who));
            assertFalse(acl.persistAllowed(euint64.unwrap(r.quoteDebt), who));
        }
    }

    function test_viewerAclPositiveNegativeAndShortfall() public {
        _tokens();
        RestrictedWBNB b = new RestrictedWBNB(uB);
        cB = b;
        factory = new MarketFactory(address(cQ), 8, DEADLINE, 1);
        eng = factory.create(address(b), 600);
        _seed();

        address owner0 = _user(0);
        address viewer1 = _user(11);
        address viewer2 = _user(12);
        address viewer3 = _user(13);
        address unauthorized = _user(14);

        // Unauthorized caller cannot disclose; owner cannot disclose to zero or self
        vm.expectRevert();
        eng.disclose(0, viewer1);
        vm.startPrank(owner0);
        vm.expectRevert();
        eng.disclose(0, address(0));
        vm.expectRevert();
        eng.disclose(0, owner0);

        // Viewer1 granted before claim
        eng.disclose(0, viewer1);
        vm.stopPrank();

        _assertAclGranted(eng.receipt(0), owner0);
        _assertAclGranted(eng.receipt(0), viewer1);
        _assertAclDenied(eng.receipt(0), viewer2);
        _assertAclDenied(eng.receipt(0), unauthorized);

        // Clear and simulate shortfall during claim
        _clear(1);
        b.pausePayment(true);
        eng.claim(_ids(0, 1));
        assertEq(plaintextOf(eng.receipt(0).baseDebt), 5);
        assertEq(_balB(owner0), 995);

        // Viewer1 automatically receives output ACL on claim
        _assertAclGranted(eng.receipt(0), viewer1);
        _assertAclDenied(eng.receipt(0), unauthorized);

        // Duplicate viewer reverts; viewer2 & viewer3 granted after claim receive outputs immediately; 4th reverts
        vm.startPrank(owner0);
        vm.expectRevert();
        eng.disclose(0, viewer1);
        eng.disclose(0, viewer2);
        eng.disclose(0, viewer3);
        vm.expectRevert();
        eng.disclose(0, unauthorized);
        vm.stopPrank();

        assertEq(eng.viewers(0).length, 3);
        _assertAclGranted(eng.receipt(0), viewer2);
        _assertAclGranted(eng.receipt(0), viewer3);
        _assertAclDenied(eng.receipt(0), unauthorized);

        // Retry shortfall -> all viewers synced on new debt handles
        b.pausePayment(false);
        eng.claimShortfall(0);
        assertEq(plaintextOf(eng.receipt(0).baseDebt), 0);
        _assertAclGranted(eng.receipt(0), viewer1);
        _assertAclGranted(eng.receipt(0), viewer2);
        _assertAclGranted(eng.receipt(0), viewer3);
        _assertAclDenied(eng.receipt(0), unauthorized);

        // Repeat retry is a safe no-op
        eng.claimShortfall(0);
        assertEq(_balB(owner0), 1000);
    }

    function test_fundedPredicate() public {
        FundingProbe p = new FundingProbe();
        assertFalse(plaintextOf(p.check(0, 8, 8)));
        assertFalse(plaintextOf(p.check(8, 0, 0)));
        assertFalse(plaintextOf(p.check(8, 10, 5)));
        assertTrue(plaintextOf(p.check(8, 10, 10)));
    }

    function test_unfundedRefund() public {
        _deploy(8);
        _seed();
        _fund(_user(7), 1, 0);
        _buy(_user(7), 9, 6);
        _clear(1);
        eng.claim(_ids(6, 1));
        assertEq(plaintextOf(eng.receipt(6).refund), 0);
        assertEq(_balQ(_user(7)), 1);
    }

    function test_prefixAndPriority() public {
        _deploy(8);
        _fund(_user(0), 1e9, 1000);
        _buy(_user(0), 1, 7);
        for (uint256 i; i < 4; i++) {
            _buy(_user(0), 1, 4);
        }
        for (uint256 i; i < 3; i++) {
            _sell(_user(0), 1, 0);
        }
        _clear(1);
        assertEq(eng.result(1).k, 4);
        uint256[5] memory expected = [uint256(1), 0, 1, 0, 1];
        for (uint256 i; i < 5; i++) {
            eng.claim(_ids(i, 1));
            assertEq(plaintextOf(eng.receipt(i).fill), expected[i]);
        }
    }

    function test_zeroQuantityAndSideQuorum() public {
        _deploy(8);
        _fund(_user(0), 1e9, 1000);
        for (uint256 i; i < 3; i++) {
            _buy(_user(0), i == 1 ? 0 : 10, 7);
            _sell(_user(0), 1, 0);
        }
        _clear(1);
        assertEq(abi.encode(eng.result(1)), abi.encode(Result(false, 0, 0, false, 0, 0)));
    }

    function test_emptyNoTrade() public {
        _deploy(32);
        _clear(1);
        assertEq(uint8(_state(1)), uint8(State.REFUNDING));
        assertEq(eng.latestSettled(), 0);
    }

    function test_limits() public {
        _tokens();
        factory = new MarketFactory(address(cQ), 32, DEADLINE, 10_000);
        eng = factory.create(address(cB), (1 << 23) - 1);
        _fund(_user(0), 1e17, 1e12);
        _buy(_user(0), type(uint64).max, 255);
        Ticket memory r = eng.receipt(0);
        assertEq(plaintextOf(r.q), 1 << 30);
        assertEq(plaintextOf(r.limit), 31);
        assertEq(plaintextOf(r.escrow), uint256(1 << 30) * ((1 << 23) - 1));
        assertEq(eng.MAX_ORDERS(), 1024);
    }

    /// @notice RT-03 regression: 3-lot dust wash-trade at L=31 settles cleanly but does NOT shift latestSettled
    ///         or the rolling ladder center when volume < minAnchorVolume (default 10,000 lots = 0.01 BNB).
    function test_rt03_dustWashTradeCannotShiftLadderAnchor() public {
        _deployWithConfig(32, 600, 10_000);
        assertEq(eng.minAnchorVolume(), 10_000);

        // Batch 1: Attacker submits 3 buys + 3 sells of 1 lot each at extreme top tick L=31 (p=645, +7.5%)
        for (uint256 i; i < 3; i++) {
            _fund(_user(i), 100_000_000, 50_000);
            _buy(_user(i), 1, 31);
            _sell(_user(i), 1, 31);
        }
        _clear(1);
        assertTrue(eng.result(1).ok, "dust batch still settles");
        assertEq(eng.result(1).volume, 3, "matched volume is 3 lots");
        assertEq(eng.result(1).k, 31, "clearing level is 31");
        assertEq(eng.latestSettled(), 0, "dust volume < 10,000 must NOT move latestSettled anchor");

        // Roll to batch 3 (after batch 1 settled): ladder center MUST stay pinned at 600, NOT 645
        vm.warp(_close(2) + 1);
        eng.roll();
        assertEq(eng.current(), 3);
        assertEq(eng.prices(3)[16], 600, "ladder center immune to 3-lot wash trade");

        // Batch 3: Genuine volume >= 10,000 lots at L=22 (p=618) DOES advance the ladder anchor
        for (uint256 i; i < 3; i++) {
            _buy(_user(i), 4_000, 22);
            _sell(_user(i), 3_500, 22);
        }
        _clear(3);
        assertTrue(eng.result(3).ok);
        assertEq(eng.result(3).volume, 10_500);
        assertEq(eng.latestSettled(), 3, "volume >= minAnchorVolume updates latestSettled");

        vm.warp(_close(4) + 1);
        eng.roll();
        assertEq(eng.prices(5)[16], eng.prices(3)[22], "batch 5 center shifts to batch 3 genuine clearing price");
    }

    /// @notice RT-05 regression: Publicly sub-quorum (<3 bids or <3 asks) and empty batches fast-cancel to
    ///         REFUNDING in a single 0-HCU clearStep() call, paying full clearing/completion fee and enabling refunds.
    function test_rt05_subQuorumFastCancelZeroHcu() public {
        _deploy(32);
        // Only 2 bids and 1 ask (<3 per side)
        _fund(_user(0), 1e8, 1000);
        _fund(_user(1), 1e8, 1000);
        _buy(_user(0), 10, 20);
        _buy(_user(1), 15, 20);
        _sell(_user(0), 10, 10);

        vm.warp(_close(1) + 1);
        resetHCU();
        eng.clearStep(1);
        assertEq(lastHCU().transaction, 0, "fast-cancel uses 0 HCU");
        assertEq(uint8(_state(1)), uint8(State.REFUNDING), "single clearStep transitions directly to REFUNDING");
        assertEq(eng.latestSettled(), 0);

        for (uint256 i; i < 3; i++) {
            eng.claimRefund(i);
        }
        assertEq(_balQ(_user(0)), 1e8);
        assertEq(_balQ(_user(1)), 1e8);
        assertEq(_balB(_user(0)), 1000);
        assertEq(eng.credits(address(this)), 3 * FEE, "all order fees accounted cleanly");
    }

    /// @notice RT-10 regression: Re-derived r.escrow handle does NOT grant persistent ACL to the ERC-7984 token,
    ///         so an authorized viewer cannot escalate r.escrow to permanent public on-chain disclosure.
    function test_rt10_viewerCannotEscalateEscrowToPublicDisclosure() public {
        _deploy(8);
        _fund(_user(0), 1e9, 1000);
        _buy(_user(0), 10, 4);
        address viewer = _user(25);
        vm.prank(_user(0));
        eng.disclose(0, viewer);

        euint64 escrowHandle = eng.receipt(0).escrow;
        IACL acl = IACL(fhevm.protocol().acl);
        assertTrue(acl.persistAllowed(euint64.unwrap(escrowHandle), viewer), "viewer can privately decrypt escrow");
        assertFalse(acl.persistAllowed(euint64.unwrap(escrowHandle), address(cQ)), "token has NO ACL on r.escrow");
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(escrowHandle)), "escrow is not publicly decryptable");

        // Attempting to escalate via ERC7984.requestDiscloseEncryptedAmount must revert (token cannot make it public)
        vm.prank(viewer);
        vm.expectRevert();
        cQ.requestDiscloseEncryptedAmount(escrowHandle);
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(escrowHandle)), "escrow remains private");
    }
}
