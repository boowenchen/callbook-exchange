// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Base, Plaintexts, TwoSidedMarket, EncryptedInput, LibEncryptedInput, State} from "./Base.t.sol";
import {FHE, euint16, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {Batch} from "../src/Clearing.sol";

contract CapacityMarket is TwoSidedMarket {
    constructor() {
        current = 0; // test harness allows direct initialization
    }

    function prime() external {
        Batch storage s = batches[1];
        s.bids.count = s.asks.count = 1023;
        euint16 n = FHE.asEuint16(1023);
        euint64 total = FHE.asEuint64(uint64(1023) * MAX_Q);
        FHE.allowThis(n);
        FHE.allowThis(total);
        s.bids.funded = s.asks.funded = n;
        s.bids.totals[0] = s.asks.totals[0] = total;
    }

    function internalHandles() external view returns (euint16, euint64, euint64) {
        return (batches[1].bids.funded, batches[1].bids.totals[0], orders[0].snap[0]);
    }
}

contract BoundariesTest is Base {
    using LibEncryptedInput for EncryptedInput;

    function test_lastSlotAndAggregate() public {
        _tokens();
        CapacityMarket m = new CapacityMarket();
        m.initialize(address(cQ), address(cB), 1, (1 << 23) - 1, DEADLINE, 1);
        eng = m;
        m.prime();
        address u = _user(0);
        _fund(u, 1e17, 1e12);
        _buy(u, 1 << 30, 255);
        _sell(u, 1 << 30, 0);
        (uint16 b, uint16 s) = m.counts(1);
        assertEq(b, 1024);
        assertEq(s, 1024);
        (euint16 funded, euint64 total, euint64 snap) = m.internalHandles();
        assertEq(plaintextOf(funded), 1024);
        assertEq(plaintextOf(total), 1 << 40);
        assertEq(plaintextOf(snap), uint256(1023) << 30);
        IACL acl = IACL(fhevm.protocol().acl);
        assertFalse(acl.persistAllowed(euint64.unwrap(snap), u));
        assertFalse(acl.persistAllowed(euint64.unwrap(total), u));
        assertFalse(acl.isAllowedForDecryption(euint64.unwrap(total)));
        EncryptedInput memory e = encryptValues(tvUint64(1), tvUint8(0), address(m), u);
        bytes32 h = _ladder(1);
        vm.startPrank(u);
        vm.expectRevert();
        m.submitBuy{value: FEE}(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        vm.expectRevert();
        m.submitSell{value: FEE}(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        vm.stopPrank();
        _clear(1);
        assertEq(eng.result(1).volume, 1 << 40);
    }

    function test_crossBatchProofAndSolvency() public {
        _deploy(8);
        _seed();
        _steps(1);
        _seed();
        _steps(2);
        (bytes memory data, bytes memory proof) = _signed(1);
        vm.expectRevert();
        eng.settle(2, data, proof);
        (bytes memory data2, bytes memory proof2) = _signed(2);
        eng.settle(2, data2, proof2);
        eng.settle(1, data, proof);
        assertEq(eng.latestSettled(), 2);
        for (uint256 i; i < 6; i++) {
            eng.claim(_ids(i, 1));
        }
        assertEq(_balQ(address(eng)), 30 * eng.prices(2)[3]);
        assertEq(_balB(address(eng)), 15);
        for (uint256 i = 6; i < 12; i++) {
            eng.claim(_ids(i, 1));
        }
        assertEq(_balQ(address(eng)), 0);
        assertEq(_balB(address(eng)), 0);
    }

    function _signed(uint64 id) private returns (bytes memory, bytes memory) {
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(eng.handles(id));
        return (p.abiEncoded(), proof);
    }

    function test_allFalseAndNoCross() public {
        _deploy(8);
        for (uint256 i; i < 3; i++) {
            _fund(_user(i), 1e8, 1000);
            _buy(_user(i), 1, 7);
            _sell(_user(i), 10, 0);
        }
        _clear(1);
        assertEq(eng.result(1).k, 0);
        assertEq(eng.result(1).volume, 3);
        assertFalse(eng.result(1).buyersRationed);
        for (uint256 i; i < 3; i++) {
            _buy(_user(i), 1, 0);
            _sell(_user(i), 10, 7);
        }
        _clear(2);
        assertEq(uint8(_state(2)), uint8(State.REFUNDING));
        assertEq(eng.latestSettled(), 1);
        assertEq(eng.result(2).volume, 0);
    }
}
