// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Base, State, Result, console2} from "./Base.t.sol";
import {Receipt as Ticket} from "../src/Orders.sol";

/// @notice Runs 24 consecutive real two-sided FHE batches on a single K=32 TwoSidedMarket instance.
///         Covers crossing (buy/sell rationed & exact), demand-full, supply-full, T=0, quorum failure,
///         ghost orders, prime-ratio rounding, pipelined settlement, empty batches, and center-price drift.
///         Asserts exact zero-dust lot and quote conservation on every single batch.
contract ContinuousBatchesTest is Base {
    struct BatchOrder {
        uint256 id;
        address owner;
        bool buy;
        uint64 requestedQ;
        uint8 limit;
        bool funded;
        uint64 expectedEscrow;
    }

    function _submitTracked(
        BatchOrder[] storage list,
        uint64 batchId,
        address u,
        bool buy,
        uint64 q,
        uint8 L,
        bool funded
    ) internal {
        uint64 priceL = eng.prices(batchId)[L > 31 ? 31 : L];
        uint64 need = buy ? q * priceL : q;
        if (funded) {
            if (buy) _fund(u, uint256(need) + 50_000, 0);
            else _fund(u, 0, uint256(q) + 50);
        } else {
            // Ensure wallet has strictly less than need so OZ ERC7984 silently transfers 0
            vm.deal(u, u.balance + 1 ether);
            vm.startPrank(u);
            cQ.setOperator(address(eng), uint48(block.timestamp + 365 days));
            cB.setOperator(address(eng), uint48(block.timestamp + 365 days));
            vm.stopPrank();
        }
        uint256 id = buy ? _buy(u, q, L) : _sell(u, q, L);
        assertEq(eng.receipt(id).batch, batchId, "order landed in expected batch");
        list.push(
            BatchOrder({
                id: id,
                owner: u,
                buy: buy,
                requestedQ: q,
                limit: L,
                funded: funded && q > 0,
                expectedEscrow: (funded && q > 0) ? need : 0
            })
        );
    }

    BatchOrder[] internal curOrders;

    struct BatchTotals {
        uint64 sumBuyLots;
        uint64 sumSellLots;
        uint64 sumQuotePaid;
        uint64 sumQuoteRecv;
    }

    function _claimOneAndVerify(BatchOrder storage bo, uint8 kStar, uint64 pStar, BatchTotals memory tot) internal {
        uint64 qBefore = _balQ(bo.owner);
        uint64 bBefore = _balB(bo.owner);
        eng.claim(_ids(bo.id, 1));

        Ticket memory t = eng.receipt(bo.id);
        uint64 x = plaintextOf(t.fill);
        uint64 pay = plaintextOf(t.payment);
        uint64 ref = plaintextOf(t.refund);
        assertEq(plaintextOf(t.baseDebt), 0, "zero base debt");
        assertEq(plaintextOf(t.quoteDebt), 0, "zero quote debt");
        assertEq(pay, x * pStar, "exact uniform clearing price");
        assertLe(x, bo.funded ? bo.requestedQ : 0, "fill <= funded q");
        if (x > 0) {
            if (bo.buy) assertGe(bo.limit, kStar, "buyer limit respected");
            else assertLe(bo.limit, kStar, "seller limit respected");
        }
        if (bo.buy) {
            assertEq(ref, bo.expectedEscrow - pay, "buyer exact quote refund");
            assertEq(_balB(bo.owner), bBefore + x, "buyer base delta");
            assertEq(_balQ(bo.owner), qBefore + ref, "buyer quote delta");
            tot.sumBuyLots += x;
            tot.sumQuotePaid += pay;
        } else {
            assertEq(ref, bo.expectedEscrow - x, "seller exact base refund");
            assertEq(_balQ(bo.owner), qBefore + pay, "seller quote delta");
            assertEq(_balB(bo.owner), bBefore + ref, "seller base delta");
            tot.sumSellLots += x;
            tot.sumQuoteRecv += pay;
        }
    }

    function _refundOneAndVerify(BatchOrder storage bo) internal {
        uint64 qBefore = _balQ(bo.owner);
        uint64 bBefore = _balB(bo.owner);
        eng.claimRefund(bo.id);
        if (bo.buy) {
            assertEq(_balQ(bo.owner), qBefore + bo.expectedEscrow, "buyer full principal refund");
            assertEq(_balB(bo.owner), bBefore, "buyer base unchanged on refund");
        } else {
            assertEq(_balB(bo.owner), bBefore + bo.expectedEscrow, "seller full principal refund");
            assertEq(_balQ(bo.owner), qBefore, "seller quote unchanged on refund");
        }
    }

    function _logBatch(
        uint64 batchId,
        string memory label,
        uint64 centerPrice,
        Result memory res,
        uint64 pStar,
        BatchTotals memory tot
    ) internal pure {
        string memory left = string.concat(
            "BATCH|",
            vm.toString(batchId),
            "|",
            label,
            "|center=",
            vm.toString(centerPrice),
            "|k*=",
            vm.toString(res.k),
            "|p*=",
            vm.toString(pStar),
            "|T=",
            vm.toString(res.volume)
        );
        string memory right = string.concat(
            "|buyRat=",
            res.buyersRationed ? "1" : "0",
            "|buyLots=",
            vm.toString(tot.sumBuyLots),
            "|sellLots=",
            vm.toString(tot.sumSellLots),
            "|qPaid=",
            vm.toString(tot.sumQuotePaid),
            "|qRecv=",
            vm.toString(tot.sumQuoteRecv)
        );
        console2.log(string.concat(left, right, "|resB=0|resQ=0"));
    }

    function _settleAndVerifyBatch(
        uint64 batchId,
        string memory label,
        bool expectOk,
        uint64 expectedSourceBefore
    ) internal returns (Result memory res) {
        (,, uint64 source,,,) = eng.info(batchId);
        assertEq(source, expectedSourceBefore, "batch source mismatch");
        uint64 centerPrice = eng.prices(batchId)[16];

        _clear(batchId);
        res = eng.result(batchId);
        assertEq(res.ok, expectOk, string.concat(label, ": ok mismatch"));

        uint64 pStar = res.ok ? eng.prices(batchId)[res.k] : 0;
        BatchTotals memory tot;

        uint256 n = curOrders.length;
        if (res.ok) {
            for (uint256 i; i < n; i++) {
                _claimOneAndVerify(curOrders[i], res.k, pStar, tot);
            }
            assertEq(tot.sumBuyLots, res.volume, string.concat(label, ": sumBuyLots != T"));
            assertEq(tot.sumSellLots, res.volume, string.concat(label, ": sumSellLots != T"));
            assertEq(tot.sumQuotePaid, res.volume * pStar, string.concat(label, ": sumQuotePaid != T*p*"));
            assertEq(tot.sumQuoteRecv, res.volume * pStar, string.concat(label, ": sumQuoteRecv != T*p*"));
            assertEq(tot.sumQuotePaid, tot.sumQuoteRecv, string.concat(label, ": quote conservation mismatch"));
        } else {
            assertEq(res.volume, 0, "failed batch volume must be 0");
            assertEq(uint8(_state(batchId)), uint8(State.REFUNDING), "failed batch enters REFUNDING");
            for (uint256 i; i < n; i++) {
                _refundOneAndVerify(curOrders[i]);
            }
        }

        assertEq(_balB(address(eng)), 0, string.concat(label, ": non-zero market base residue"));
        assertEq(_balQ(address(eng)), 0, string.concat(label, ": non-zero market quote residue"));

        _logBatch(batchId, label, centerPrice, res, pStar, tot);
        delete curOrders;
    }

    function _openNextBatch(uint64 expectedBatch) internal {
        if (eng.current() < expectedBatch) {
            vm.warp(_close(eng.current()) + 1);
            eng.roll();
        }
        assertEq(eng.current(), expectedBatch, "unexpected current batch id");
    }

    function test_continuous24BatchesExactConservation() public {
        _deployWithCenter(32, 600);
        uint64 lastGood = 0;

        // Batch 1: Crossing, buyers rationed (demand > supply at k*=20 -> upward drift)
        _submitTracked(curOrders, 1, _user(1), true, 40, 24, true);
        _submitTracked(curOrders, 1, _user(2), true, 30, 20, true);
        _submitTracked(curOrders, 1, _user(3), true, 25, 20, true);
        _submitTracked(curOrders, 1, _user(4), false, 20, 12, true);
        _submitTracked(curOrders, 1, _user(5), false, 25, 16, true);
        _submitTracked(curOrders, 1, _user(6), false, 15, 20, true);
        Result memory r = _settleAndVerifyBatch(1, "CROSS_BUY_RATIONED", true, lastGood);
        assertTrue(r.buyersRationed);
        assertEq(r.volume, 60);
        lastGood = 1;

        // Batch 2: Crossing, sellers rationed (supply > demand -> downward drift)
        _openNextBatch(2);
        // Note: batch 2 was rolled by clearStep(1) BEFORE settle(1), so batch 2 still has source=0;
        // roll batch 2 after close to observe batch 1's settled center in batch 3.
        _submitTracked(curOrders, 2, _user(1), true, 15, 18, true);
        _submitTracked(curOrders, 2, _user(2), true, 10, 14, true);
        _submitTracked(curOrders, 2, _user(3), true, 12, 12, true);
        _submitTracked(curOrders, 2, _user(4), false, 30, 12, true);
        _submitTracked(curOrders, 2, _user(5), false, 25, 12, true);
        _submitTracked(curOrders, 2, _user(6), false, 20, 10, true);
        r = _settleAndVerifyBatch(2, "CROSS_SELL_RATIONED", true, 0);
        assertFalse(r.buyersRationed);
        assertEq(r.volume, 37);
        lastGood = 2;

        // Batch 3: Exact match (demand == supply == 90), source should reflect batch 1 (settled when batch 2 opened? no, batch 3 rolled by clearStep(2) while latestSettled==1!)
        _openNextBatch(3);
        uint64 b3Source = 1;
        assertEq(eng.prices(3)[16], eng.prices(1)[eng.result(1).k], "batch 3 center == batch 1 p*");
        _submitTracked(curOrders, 3, _user(1), true, 30, 22, true);
        _submitTracked(curOrders, 3, _user(2), true, 30, 18, true);
        _submitTracked(curOrders, 3, _user(3), true, 30, 16, true);
        _submitTracked(curOrders, 3, _user(4), false, 20, 10, true);
        _submitTracked(curOrders, 3, _user(5), false, 35, 14, true);
        _submitTracked(curOrders, 3, _user(6), false, 35, 16, true);
        r = _settleAndVerifyBatch(3, "EXACT_MATCH", true, b3Source);
        assertEq(r.volume, 90);
        lastGood = 3;

        // Batch 4: No cross (T = 0) -> REFUNDING, latestSettled stays 3
        _openNextBatch(4);
        _submitTracked(curOrders, 4, _user(1), true, 20, 8, true);
        _submitTracked(curOrders, 4, _user(2), true, 20, 10, true);
        _submitTracked(curOrders, 4, _user(3), true, 20, 12, true);
        _submitTracked(curOrders, 4, _user(4), false, 20, 18, true);
        _submitTracked(curOrders, 4, _user(5), false, 20, 20, true);
        _submitTracked(curOrders, 4, _user(6), false, 20, 24, true);
        _settleAndVerifyBatch(4, "NO_CROSS_T0", false, 2);
        assertEq(eng.latestSettled(), 3);

        // Batch 5: Low buy quorum (2 funded buys + 2 ghost buys + 3 funded sells) -> REFUNDING
        _openNextBatch(5);
        _submitTracked(curOrders, 5, _user(1), true, 20, 25, true);
        _submitTracked(curOrders, 5, _user(2), true, 20, 25, true);
        _submitTracked(curOrders, 5, _user(70), true, 50, 31, false); // ghost
        _submitTracked(curOrders, 5, _user(71), true, 50, 31, false); // ghost
        _submitTracked(curOrders, 5, _user(4), false, 20, 5, true);
        _submitTracked(curOrders, 5, _user(5), false, 20, 5, true);
        _submitTracked(curOrders, 5, _user(6), false, 20, 5, true);
        _settleAndVerifyBatch(5, "LOW_QUORUM_BUYS", false, 3);
        assertEq(eng.latestSettled(), 3);

        // Batch 6: Strong demand -> high clearing level (k*=25)
        _openNextBatch(6);
        _submitTracked(curOrders, 6, _user(1), true, 50, 28, true);
        _submitTracked(curOrders, 6, _user(2), true, 40, 25, true);
        _submitTracked(curOrders, 6, _user(3), true, 30, 25, true);
        _submitTracked(curOrders, 6, _user(4), false, 25, 22, true);
        _submitTracked(curOrders, 6, _user(5), false, 25, 24, true);
        _submitTracked(curOrders, 6, _user(6), false, 25, 25, true);
        r = _settleAndVerifyBatch(6, "UPWARD_PRESSURE_1", true, 3);
        assertEq(r.k, 25);
        assertEq(r.volume, 75);

        // Batch 7: Continued demand pressure -> upward drift
        _openNextBatch(7);
        _submitTracked(curOrders, 7, _user(1), true, 60, 30, true);
        _submitTracked(curOrders, 7, _user(2), true, 45, 27, true);
        _submitTracked(curOrders, 7, _user(3), true, 35, 27, true);
        _submitTracked(curOrders, 7, _user(4), false, 30, 20, true);
        _submitTracked(curOrders, 7, _user(5), false, 30, 26, true);
        _submitTracked(curOrders, 7, _user(6), false, 20, 27, true);
        r = _settleAndVerifyBatch(7, "UPWARD_PRESSURE_2", true, 3);
        assertEq(r.k, 27);
        assertEq(r.volume, 80);

        // Batch 8: Supply surge -> downward drift (source=6, center == batch 6 p*)
        _openNextBatch(8);
        assertEq(eng.prices(8)[16], eng.prices(6)[25], "batch 8 center == batch 6 p*");
        _submitTracked(curOrders, 8, _user(1), true, 18, 10, true);
        _submitTracked(curOrders, 8, _user(2), true, 12, 8, true);
        _submitTracked(curOrders, 8, _user(3), true, 10, 6, true);
        _submitTracked(curOrders, 8, _user(4), false, 40, 6, true);
        _submitTracked(curOrders, 8, _user(5), false, 35, 6, true);
        _submitTracked(curOrders, 8, _user(6), false, 30, 4, true);
        r = _settleAndVerifyBatch(8, "DOWNWARD_PRESSURE", true, 6);
        assertFalse(r.buyersRationed);
        assertEq(r.volume, 40);

        // Batch 9: Low sell quorum (3 funded buys + 2 funded sells + 1 zero-qty sell) -> REFUNDING
        _openNextBatch(9);
        _submitTracked(curOrders, 9, _user(1), true, 10, 20, true);
        _submitTracked(curOrders, 9, _user(2), true, 10, 20, true);
        _submitTracked(curOrders, 9, _user(3), true, 10, 20, true);
        _submitTracked(curOrders, 9, _user(4), false, 10, 5, true);
        _submitTracked(curOrders, 9, _user(5), false, 10, 5, true);
        _submitTracked(curOrders, 9, _user(6), false, 0, 5, true); // zero qty -> unfunded
        _settleAndVerifyBatch(9, "LOW_QUORUM_SELLS", false, 7);
        assertEq(eng.latestSettled(), 8);

        // Batch 10: Multi-tier buyer priority + marginal rationing + out-of-the-money buyer
        _openNextBatch(10);
        _submitTracked(curOrders, 10, _user(1), true, 15, 28, true); // priority
        _submitTracked(curOrders, 10, _user(2), true, 23, 18, true); // marginal
        _submitTracked(curOrders, 10, _user(3), true, 19, 18, true); // marginal
        _submitTracked(curOrders, 10, _user(7), true, 17, 18, true); // marginal
        _submitTracked(curOrders, 10, _user(8), true, 50, 10, true); // below clearing price -> 0 fill
        _submitTracked(curOrders, 10, _user(4), false, 10, 5, true);
        _submitTracked(curOrders, 10, _user(5), false, 15, 12, true);
        _submitTracked(curOrders, 10, _user(6), false, 12, 18, true);
        r = _settleAndVerifyBatch(10, "MULTI_TIER_BUY", true, 8);
        assertEq(r.k, 18);
        assertEq(r.volume, 37);
        assertTrue(r.buyersRationed);

        // Batch 11: Multi-tier seller priority + marginal rationing + out-of-the-money seller
        _openNextBatch(11);
        _submitTracked(curOrders, 11, _user(1), true, 12, 20, true);
        _submitTracked(curOrders, 11, _user(2), true, 14, 15, true);
        _submitTracked(curOrders, 11, _user(3), true, 11, 14, true);
        _submitTracked(curOrders, 11, _user(4), false, 10, 5, true); // priority
        _submitTracked(curOrders, 11, _user(5), false, 29, 14, true); // marginal
        _submitTracked(curOrders, 11, _user(6), false, 23, 14, true); // marginal
        _submitTracked(curOrders, 11, _user(9), false, 19, 14, true); // marginal
        _submitTracked(curOrders, 11, _user(10), false, 50, 26, true); // above clearing price -> 0 fill
        r = _settleAndVerifyBatch(11, "MULTI_TIER_SELL", true, 8);
        assertEq(r.k, 14);
        assertEq(r.volume, 37);
        assertFalse(r.buyersRationed);

        // Batch 12: Ghost orders mixed on both sides
        _openNextBatch(12);
        _submitTracked(curOrders, 12, _user(72), true, 999, 31, false); // ghost buy
        _submitTracked(curOrders, 12, _user(1), true, 22, 19, true);
        _submitTracked(curOrders, 12, _user(2), true, 18, 17, true);
        _submitTracked(curOrders, 12, _user(3), true, 16, 17, true);
        _submitTracked(curOrders, 12, _user(73), false, 999, 0, false); // ghost sell
        _submitTracked(curOrders, 12, _user(4), false, 15, 11, true);
        _submitTracked(curOrders, 12, _user(5), false, 15, 15, true);
        _submitTracked(curOrders, 12, _user(6), false, 11, 17, true);
        r = _settleAndVerifyBatch(12, "GHOST_MIXED_CROSS", true, 10);
        assertEq(r.volume, 41);

        // Batch 13: Prime-ratio buyer rationing (quota=7, denom=11)
        _openNextBatch(13);
        _submitTracked(curOrders, 13, _user(1), true, 3, 16, true);
        _submitTracked(curOrders, 13, _user(2), true, 5, 16, true);
        _submitTracked(curOrders, 13, _user(3), true, 3, 16, true);
        _submitTracked(curOrders, 13, _user(4), false, 2, 10, true);
        _submitTracked(curOrders, 13, _user(5), false, 2, 12, true);
        _submitTracked(curOrders, 13, _user(6), false, 3, 16, true);
        r = _settleAndVerifyBatch(13, "PRIME_RATIO_BUY_7_11", true, 11);
        assertEq(r.volume, 7);
        assertTrue(r.buyersRationed);

        // Batch 14: Prime-ratio seller rationing (quota=13, denom=17)
        _openNextBatch(14);
        _submitTracked(curOrders, 14, _user(1), true, 4, 20, true);
        _submitTracked(curOrders, 14, _user(2), true, 4, 18, true);
        _submitTracked(curOrders, 14, _user(3), true, 5, 15, true);
        _submitTracked(curOrders, 14, _user(4), false, 5, 15, true);
        _submitTracked(curOrders, 14, _user(5), false, 7, 15, true);
        _submitTracked(curOrders, 14, _user(6), false, 5, 15, true);
        r = _settleAndVerifyBatch(14, "PRIME_RATIO_SELL_13_17", true, 12);
        assertEq(r.volume, 13);
        assertFalse(r.buyersRationed);

        // Batch 15: Second NO_CROSS_T0
        _openNextBatch(15);
        _submitTracked(curOrders, 15, _user(1), true, 10, 2, true);
        _submitTracked(curOrders, 15, _user(2), true, 10, 3, true);
        _submitTracked(curOrders, 15, _user(3), true, 10, 4, true);
        _submitTracked(curOrders, 15, _user(4), false, 10, 28, true);
        _submitTracked(curOrders, 15, _user(5), false, 10, 29, true);
        _submitTracked(curOrders, 15, _user(6), false, 10, 30, true);
        _settleAndVerifyBatch(15, "NO_CROSS_T0_2", false, 13);

        // Batch 16: High-tick breakout (k*=30)
        _openNextBatch(16);
        _submitTracked(curOrders, 16, _user(1), true, 50, 31, true);
        _submitTracked(curOrders, 16, _user(2), true, 40, 30, true);
        _submitTracked(curOrders, 16, _user(3), true, 30, 30, true);
        _submitTracked(curOrders, 16, _user(4), false, 20, 29, true);
        _submitTracked(curOrders, 16, _user(5), false, 25, 30, true);
        _submitTracked(curOrders, 16, _user(6), false, 30, 30, true);
        r = _settleAndVerifyBatch(16, "HIGH_TICK_BREAKOUT", true, 14);
        assertEq(r.k, 30);
        assertEq(r.volume, 75);

        // Batch 17: Low-tick retrace (k*=2)
        _openNextBatch(17);
        _submitTracked(curOrders, 17, _user(1), true, 20, 4, true);
        _submitTracked(curOrders, 17, _user(2), true, 15, 2, true);
        _submitTracked(curOrders, 17, _user(3), true, 15, 2, true);
        _submitTracked(curOrders, 17, _user(4), false, 30, 1, true);
        _submitTracked(curOrders, 17, _user(5), false, 35, 2, true);
        _submitTracked(curOrders, 17, _user(6), false, 30, 2, true);
        r = _settleAndVerifyBatch(17, "LOW_TICK_RETRACE", true, 14);
        assertEq(r.k, 2);
        assertEq(r.volume, 50);

        // Batch 18: Single level all same (k*=16, buyers rationed)
        _openNextBatch(18);
        _submitTracked(curOrders, 18, _user(1), true, 33, 16, true);
        _submitTracked(curOrders, 18, _user(2), true, 44, 16, true);
        _submitTracked(curOrders, 18, _user(3), true, 55, 16, true);
        _submitTracked(curOrders, 18, _user(4), false, 25, 16, true);
        _submitTracked(curOrders, 18, _user(5), false, 30, 16, true);
        _submitTracked(curOrders, 18, _user(6), false, 35, 16, true);
        r = _settleAndVerifyBatch(18, "SINGLE_LEVEL_BUY_RAT", true, 16);
        assertEq(r.k, 16);
        assertEq(r.volume, 90);
        assertTrue(r.buyersRationed);

        // Batch 19: Single level all same (k*=16, sellers rationed)
        _openNextBatch(19);
        _submitTracked(curOrders, 19, _user(1), true, 21, 16, true);
        _submitTracked(curOrders, 19, _user(2), true, 22, 16, true);
        _submitTracked(curOrders, 19, _user(3), true, 23, 16, true);
        _submitTracked(curOrders, 19, _user(4), false, 41, 16, true);
        _submitTracked(curOrders, 19, _user(5), false, 42, 16, true);
        _submitTracked(curOrders, 19, _user(6), false, 43, 16, true);
        r = _settleAndVerifyBatch(19, "SINGLE_LEVEL_SELL_RAT", true, 17);
        assertEq(r.k, 16);
        assertEq(r.volume, 66);
        assertFalse(r.buyersRationed);

        // Batch 20: Large lot conservation (thousands of lots, 0.01+ BNB scale)
        _openNextBatch(20);
        _submitTracked(curOrders, 20, _user(1), true, 12_345, 22, true);
        _submitTracked(curOrders, 20, _user(2), true, 23_456, 19, true);
        _submitTracked(curOrders, 20, _user(3), true, 34_567, 19, true);
        _submitTracked(curOrders, 20, _user(4), false, 15_000, 10, true);
        _submitTracked(curOrders, 20, _user(5), false, 17_777, 15, true);
        _submitTracked(curOrders, 20, _user(6), false, 19_999, 19, true);
        r = _settleAndVerifyBatch(20, "LARGE_LOT_CONSERVATION", true, 18);
        assertEq(r.volume, 52_776);

        // Batch 21: 6 full-side sellers + 4 rationed buyers
        _openNextBatch(21);
        _submitTracked(curOrders, 21, _user(1), true, 30, 20, true);
        _submitTracked(curOrders, 21, _user(2), true, 35, 18, true);
        _submitTracked(curOrders, 21, _user(3), true, 40, 18, true);
        _submitTracked(curOrders, 21, _user(7), true, 45, 18, true);
        _submitTracked(curOrders, 21, _user(4), false, 11, 10, true);
        _submitTracked(curOrders, 21, _user(5), false, 12, 12, true);
        _submitTracked(curOrders, 21, _user(6), false, 13, 14, true);
        _submitTracked(curOrders, 21, _user(8), false, 14, 15, true);
        _submitTracked(curOrders, 21, _user(9), false, 15, 16, true);
        _submitTracked(curOrders, 21, _user(10), false, 16, 18, true);
        r = _settleAndVerifyBatch(21, "SIX_FULL_SIDE_SELLERS", true, 19);
        assertEq(r.volume, 81);

        // Batch 22: Empty batch -> REFUNDING, center unchanged
        _openNextBatch(22);
        _settleAndVerifyBatch(22, "EMPTY_BATCH", false, 20);
        assertEq(eng.latestSettled(), 21);

        // Batch 23: Crossing at k*=22 (center shifts up for batch 25; batch 24 already rolled from 21)
        _openNextBatch(23);
        _submitTracked(curOrders, 23, _user(1), true, 45, 25, true);
        _submitTracked(curOrders, 23, _user(2), true, 40, 22, true);
        _submitTracked(curOrders, 23, _user(3), true, 35, 22, true);
        _submitTracked(curOrders, 23, _user(4), false, 25, 18, true);
        _submitTracked(curOrders, 23, _user(5), false, 30, 20, true);
        _submitTracked(curOrders, 23, _user(6), false, 35, 22, true);
        r = _settleAndVerifyBatch(23, "PIPELINED_SHIFT_UP", true, 21);
        assertEq(r.k, 22);
        assertEq(r.volume, 90);

        // Batch 24: Final convergence batch
        _openNextBatch(24);
        _submitTracked(curOrders, 24, _user(1), true, 50, 20, true);
        _submitTracked(curOrders, 24, _user(2), true, 60, 17, true);
        _submitTracked(curOrders, 24, _user(3), true, 70, 17, true);
        _submitTracked(curOrders, 24, _user(4), false, 40, 14, true);
        _submitTracked(curOrders, 24, _user(5), false, 50, 16, true);
        _submitTracked(curOrders, 24, _user(6), false, 60, 17, true);
        r = _settleAndVerifyBatch(24, "FINAL_CONVERGENCE", true, 21);
        assertEq(r.k, 17);
        assertEq(r.volume, 150);

        // Verify batch 25 (already opened when 24 closed) has source=23 and center == batch 23's p*
        (,, uint64 s25,,,) = eng.info(25);
        assertEq(s25, 23, "batch 25 anchored on batch 23");
        assertEq(eng.prices(25)[16], eng.prices(23)[22], "batch 25 center == batch 23 p*");

        // All keeper fee credits exactly equal total submitted orders * FEE
        uint256 totalOrders = eng.nOrders();
        assertEq(eng.credits(address(this)), totalOrders * FEE, "exact fee accounting across 24 batches");
        assertEq(address(eng).balance, totalOrders * FEE, "exact BNB balance across 24 batches");
        eng.withdraw(payable(_user(99)));
        assertEq(address(eng).balance, 0, "all keeper credits withdrawn cleanly");
    }
}
