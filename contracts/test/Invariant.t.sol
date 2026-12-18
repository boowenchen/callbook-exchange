// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Base, State, Result} from "./Base.t.sol";
import {Receipt as Ticket} from "../src/Orders.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {euint64} from "@fhevm/solidity/lib/FHE.sol";

interface IDriver {
    function advance(uint256 seed) external;
}

contract Handler {
    IDriver private immutable driver;

    constructor(IDriver d) {
        driver = d;
    }

    function step(uint256 seed) external {
        driver.advance(seed);
    }
}

/// @notice Stateful invariant campaign verifying I1-I13 across random order sets, clears, timeouts, and claim orders.
contract InvariantTest is Base, IDriver {
    Handler handler;
    uint64[6] qty;
    uint8[6] level;
    uint64[6] escrow;
    bool[6] done;
    uint64 leftBase;
    uint64 leftQuote;
    uint64 filledBuy;
    uint64 filledSell;
    uint64 paid;
    uint64 received;
    uint256 delivered;
    uint64 volume;
    bool decided;

    function setUp() public override {
        super.setUp();
        _deploy(4);
        handler = new Handler(this);
        targetContract(address(handler));
        for (uint256 i; i < 6; i++) {
            _fund(_user(i), 1e9, 1000);
        }
    }

    function advance(uint256 seed) external {
        require(msg.sender == address(handler));
        uint256 n = eng.nOrders();
        if (n < 6) {
            uint64 q = uint64(1 + seed % 30);
            if (seed % 13 == 0) q = 0;
            uint8 k = uint8((seed >> 8) % 4);
            level[n] = k;
            qty[n] = q;
            if (n < 3) {
                _buy(_user(n), q, k);
                escrow[n] = q * eng.prices(1)[k];
                leftQuote += escrow[n];
            } else {
                _sell(_user(n), q, k);
                escrow[n] = q;
                leftBase += q;
            }
            return;
        }
        if (!decided) {
            decided = true;
            if (seed % 5 == 0) {
                if (seed % 2 == 0) {
                    vm.warp(_close(1) + 1);
                    eng.clearStep(1);
                }
                vm.warp(_close(1) + DEADLINE + 1);
                eng.abort(1); // I10
                assertEq(uint8(_state(1)), uint8(State.REFUNDING));
            } else {
                _clear(1);
                volume = _maxVolume();
                assertEq(eng.result(1).volume, volume); // I5
                assertEq(eng.latestSettled(), volume == 0 ? 0 : 1); // I6
            }
        }
        if (delivered == 6) return;
        uint256 i = seed % 6;
        while (done[i]) i = (i + 1) % 6;
        done[i] = true;
        delivered++;
        _deliver(i);
    }

    function _maxVolume() private view returns (uint64 best) {
        for (uint256 i; i < 6; i++) {
            if (qty[i] == 0) return 0;
        }
        for (uint8 k; k < 4; k++) {
            uint64 d;
            uint64 s;
            for (uint256 i; i < 3; i++) {
                if (level[i] >= k) d += qty[i];
                if (level[i + 3] <= k) s += qty[i + 3];
            }
            uint64 t = d < s ? d : s;
            if (t > best) best = t;
        }
    }

    function _deliver(uint256 i) private {
        address u = _user(i);
        uint64 q0 = _balQ(u);
        uint64 b0 = _balB(u);
        bool success = _state(1) == State.SETTLED;
        if (success) eng.claim(_ids(i, 1));
        else eng.claimRefund(i);
        Ticket memory t = eng.receipt(i);
        uint64 x = plaintextOf(t.fill);
        uint64 pay = plaintextOf(t.payment);
        uint64 refund = plaintextOf(t.refund);
        assertEq(pay, x * eng.prices(1)[eng.result(1).k]); // I2
        if (x != 0) assertTrue(t.buy ? level[i] >= eng.result(1).k : level[i] <= eng.result(1).k); // I3
        assertLe(x, qty[i]); // I4
        assertLe(t.buy ? pay : x, escrow[i]);
        assertEq(refund, escrow[i] - (t.buy ? pay : x));
        if (volume == 0) {
            assertEq(x, 0);
            assertEq(refund, escrow[i]);
        }
        if (t.buy) {
            filledBuy += x;
            paid += pay;
        } else {
            filledSell += x;
            received += pay;
        }
        leftQuote -= t.buy ? refund : pay;
        leftBase -= t.buy ? x : refund;
        assertEq(_balQ(u), q0 + (t.buy ? refund : pay)); // I13
        assertEq(_balB(u), b0 + (t.buy ? x : refund));
        assertEq(plaintextOf(t.baseDebt), 0);
        assertEq(plaintextOf(t.quoteDebt), 0);
        vm.expectRevert();
        if (success) eng.claim(_ids(i, 1)); // I12
        else eng.claimRefund(i);
        eng.claimShortfall(i);
        assertEq(_balQ(u), q0 + (t.buy ? refund : pay));
        assertEq(_balB(u), b0 + (t.buy ? x : refund));
    }

    function invariant_I1_to_I13() public {
        assertEq(_balQ(address(eng)), leftQuote); // I7
        assertEq(_balB(address(eng)), leftBase);
        if (delivered == 6) {
            assertEq(filledBuy, volume); // I1
            assertEq(filledSell, volume);
            assertEq(paid, received);
            assertEq(leftBase, 0);
            assertEq(leftQuote, 0);
        }
        IACL acl = IACL(fhevm.protocol().acl);
        for (uint256 i; i < eng.nOrders(); i++) {
            Ticket memory t = eng.receipt(i);
            assertEq(t.claimed, done[i]);
            assertTrue(acl.persistAllowed(euint64.unwrap(t.q), t.owner)); // I8
            assertFalse(acl.isAllowedForDecryption(euint64.unwrap(t.q)));
            assertFalse(acl.persistAllowed(euint64.unwrap(t.q), _user(77)));
            assertEq(plaintextOf(t.q), qty[i]); // I9
            assertLt(plaintextOf(t.escrow), 1 << 53); // I11
        }
    }
}
