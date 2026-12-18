// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Base, Plaintexts, State, ConfidentialWBNB, EncryptedInput, LibEncryptedInput} from "./Base.t.sol";
import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {Receipt as Ticket} from "../src/Orders.sol";

/// @notice Verifies OZ ERC7984ERC20Wrapper (cWBNB) wrap/unwrap, 18->6 decimal scaling, native depositAndWrap,
///         and silent zero-transfer ghost-bid prevention.
contract WrapperTest is Base {
    using LibEncryptedInput for EncryptedInput;

    function test_wrapperMetadataAndRounding() public {
        _deploy(32);
        assertEq(cB.underlying(), address(uB));
        assertEq(cB.decimals(), 6);
        assertEq(cB.rate(), 1e12);
        assertEq(cB.maxTotalSupply(), type(uint64).max);
        assertEq(cQ.decimals(), 6);
        assertEq(cQ.rate(), 1);

        address alice = _user(1);
        uint256 rawWei = 250 * 1e12 + 777; // 250 confidential units + 777 wei remainder
        uB.mint(alice, rawWei);
        vm.startPrank(alice);
        uB.approve(address(cB), rawWei);
        cB.wrap(alice, rawWei);
        vm.stopPrank();

        assertEq(_balB(alice), 250, "wrapped exact floor(amount / rate)");
        assertEq(uB.balanceOf(alice), 777, "sub-rate wei remainder stays with caller");
        assertEq(uB.balanceOf(address(cB)), 250 * 1e12, "wrapper holds exact backed WBNB");
        assertEq(cB.inferredTotalSupply(), 250);
    }

    function test_depositAndWrapAndUnwrapRoundTrip() public {
        _deploy(32);
        address alice = _user(2);
        vm.deal(alice, 5 ether);

        // Non-zero and exact multiple of rate() required
        vm.startPrank(alice);
        vm.expectRevert(ConfidentialWBNB.InvalidNativeAmount.selector);
        cB.depositAndWrap{value: 0}(alice);
        vm.expectRevert(ConfidentialWBNB.InvalidNativeAmount.selector);
        cB.depositAndWrap{value: 1e12 + 1}(alice);

        // Deposit 0.5 BNB -> 500,000 raw cWBNB
        cB.depositAndWrap{value: 0.5 ether}(alice);
        vm.stopPrank();

        assertEq(_balB(alice), 500_000);
        assertEq(uB.balanceOf(address(cB)), 0.5 ether);

        // Unwrap 200,000 raw cWBNB -> 0.2 WBNB via KMS public decryption proof
        EncryptedInput memory enc = encryptValues(tvUint64(200_000), address(cB), alice);
        vm.prank(alice);
        bytes32 reqId = cB.unwrap(alice, alice, enc.externalEuint64At(0), enc.inputProof());
        assertEq(cB.unwrapRequester(reqId), alice);
        assertEq(_balB(alice), 300_000);

        bytes32[] memory hs = new bytes32[](1);
        hs[0] = reqId;
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(hs);
        uint64 clearAmt = abi.decode(pt.abiEncoded(), (uint64));
        assertEq(clearAmt, 200_000);

        cB.finalizeUnwrap(reqId, clearAmt, proof);
        assertEq(uB.balanceOf(alice), 0.2 ether, "exact WBNB unlocked");
        assertEq(cB.unwrapRequester(reqId), address(0), "request cleared");

        // Replay must revert
        vm.expectRevert();
        cB.finalizeUnwrap(reqId, clearAmt, proof);

        // Alice can unwrap WBNB back to native BNB
        uint256 bnbBefore = alice.balance;
        vm.prank(alice);
        uB.withdraw(0.2 ether);
        assertEq(alice.balance, bnbBefore + 0.2 ether);
    }

    function test_silentZeroTransferPreventsGhostBidsAndAsks() public {
        _deploy(32);

        // 3 legitimate funded buyers and 3 legitimate funded sellers
        for (uint256 i; i < 3; i++) {
            _fund(_user(i), 10_000_000, 100);
            _buy(_user(i), 10, 16); // center level
            _sell(_user(i), 10, 16);
        }

        // Ghost bidder: holds only 1 raw cUSDC (far below need = 500 * p[31]) -> OZ ERC7984 silently transfers 0
        address ghostBuyer = _user(50);
        _fund(ghostBuyer, 1, 0);
        uint256 ghostBuyId = _buy(ghostBuyer, 500, 31);

        // Ghost seller: holds only 1 raw cWBNB (below need = 500 lots) -> OZ ERC7984 silently transfers 0
        address ghostSeller = _user(51);
        _fund(ghostSeller, 0, 1);
        uint256 ghostSellId = _sell(ghostSeller, 500, 0);

        Ticket memory gb = eng.receipt(ghostBuyId);
        assertEq(plaintextOf(gb.escrow), 0, "OZ silent transfer moved 0 quote");
        assertEq(plaintextOf(gb.q), 0, "ghost bid zeroed out by isFunded");

        Ticket memory gs = eng.receipt(ghostSellId);
        assertEq(plaintextOf(gs.escrow), 0, "OZ silent transfer moved 0 base");
        assertEq(plaintextOf(gs.q), 0, "ghost ask zeroed out by isFunded");

        // Clear batch: ghost orders must NOT shift k* or inflate volume T (still 30 lots at level 16)
        _clear(1);
        assertTrue(eng.result(1).ok);
        assertEq(eng.result(1).k, 16, "ghost orders did not move clearing price");
        assertEq(eng.result(1).volume, 30, "ghost orders did not inflate matched volume");

        // Claim all 8 orders (6 legitimate + 2 ghosts)
        for (uint256 i; i < 8; i++) {
            eng.claim(_ids(i, 1));
        }

        // Ghost wallets keep their original 1 unit untouched and steal 0 from market escrow
        assertEq(_balQ(ghostBuyer), 1, "ghost buyer balance unchanged");
        assertEq(_balB(ghostBuyer), 0, "ghost buyer receives 0 lots");
        assertEq(plaintextOf(eng.receipt(ghostBuyId).refund), 0, "ghost buyer refund is 0 (from actual escrow)");

        assertEq(_balB(ghostSeller), 1, "ghost seller balance unchanged");
        assertEq(_balQ(ghostSeller), 0, "ghost seller receives 0 proceeds");
        assertEq(plaintextOf(eng.receipt(ghostSellId).refund), 0, "ghost seller refund is 0 (from actual escrow)");

        // Market holds exact zero residue
        assertEq(_balQ(address(eng)), 0, "zero quote residue");
        assertEq(_balB(address(eng)), 0, "zero base residue");
    }

    function test_ghostOrdersCannotFakeSideQuorum() public {
        _deploy(32);

        // 2 funded buyers + 5 ghost buyers (public count = 7, funded = 2 < 3)
        for (uint256 i; i < 2; i++) {
            _fund(_user(i), 10_000_000, 0);
            _buy(_user(i), 10, 20);
        }
        for (uint256 i = 10; i < 15; i++) {
            _fund(_user(i), 1, 0);
            _buy(_user(i), 100, 31); // silent zero transfer
        }
        // 3 funded sellers
        for (uint256 i = 20; i < 23; i++) {
            _fund(_user(i), 0, 100);
            _sell(_user(i), 10, 10);
        }

        _clear(1);
        assertFalse(eng.result(1).ok, "quorum counts funded orders only");
        assertEq(eng.result(1).volume, 0);
        assertEq(uint8(_state(1)), uint8(State.REFUNDING));

        // All orders refund cleanly
        for (uint256 i; i < 10; i++) {
            eng.claimRefund(i);
        }
        assertEq(_balQ(address(eng)), 0);
        assertEq(_balB(address(eng)), 0);
        assertEq(_balQ(_user(0)), 10_000_000);
        assertEq(_balB(_user(20)), 100);
    }
}
