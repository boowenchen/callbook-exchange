// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Base, State, Result, console2} from "./Base.t.sol";

/// @notice Randomized differential tests against a plaintext brute-force oracle: T = max_k min(DL_k, SL_k).
contract CorrectTest is Base {
    struct O {
        address u;
        bool buy;
        uint64 q;
        uint8 L;
        bool funded;
        uint256 id;
    }

    uint8 internal KK;
    O[] internal os;
    uint256 internal fails;
    string internal firstFail;

    function _r(uint256 seed, uint256 i, uint256 mod) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, i))) % mod;
    }

    function _bad(string memory why) internal {
        if (fails == 0) firstFail = why;
        fails++;
    }

    function _gen(uint256 seed) internal {
        delete os;
        uint256 kind = seed % 8;
        uint256 nB = 1 + _r(seed, 1, 6);
        uint256 nS = 1 + _r(seed, 2, 6);
        if (kind == 3 || kind == 7 || kind == 4) {
            nB += 2;
            nS += 2;
        }
        if (kind == 5) {
            nB = 1 + _r(seed, 1, 2);
            nS = 1 + _r(seed, 2, 2);
        }
        uint256 n = nB + nS;
        uint64 fixedQ = uint64(50 + _r(seed, 3, 100));
        uint8 fixedL = uint8(_r(seed, 4, KK));
        for (uint256 i = 0; i < n; i++) {
            O memory o;
            o.u = _user(i);
            o.buy = i < nB;
            o.q = uint64(1 + _r(seed, 10 + i, 200));
            o.L = uint8(_r(seed, 50 + i, KK + 3)); // may exceed K-1 -> clamped
            o.funded = true;
            if (kind == 0) o.funded = false;
            if (kind == 6) o.funded = _r(seed, 80 + i, 4) != 0;
            if (kind == 5 && i > 0) o.funded = false;
            if (kind == 2) {
                o.L = o.buy ? uint8(_r(seed, 50 + i, KK / 2)) : uint8(KK / 2 + 1 + _r(seed, 50 + i, KK / 2 - 1));
            }
            if (kind == 3) o.L = fixedL;
            if (kind == 4) o.q = fixedQ;
            if (kind == 7) {
                o.L = o.buy ? uint8(KK - 1) : 0;
                o.q = fixedQ;
            }
            os.push(o);
        }
        if (kind == 7) {
            uint64 b;
            uint64 s;
            for (uint256 i = 0; i < n; i++) {
                if (os[i].buy) b += os[i].q;
                else s += os[i].q;
            }
            if (b > s) os[n - 1].q += b - s;
            else os[0].q += s - b;
        }
    }

    function _clampL(uint8 L) internal view returns (uint8) {
        return L > KK - 1 ? KK - 1 : L;
    }

    uint256[] internal qb0;
    uint256[] internal bb0;
    uint64[] internal DLo;
    uint64[] internal SLo;

    function _run(uint256 seed) internal returns (bool ok) {
        fails = 0;
        firstFail = "";
        _deploy(KK);
        _gen(seed);
        uint256 n = os.length;
        delete qb0;
        delete bb0;
        for (uint256 i = 0; i < n; i++) {
            O storage o = os[i];
            uint64 need = o.q * eng.prices(1)[_clampL(o.L)];
            if (o.buy) _fund(o.u, o.funded ? need + 777 : need - 1, 0);
            else _fund(o.u, 0, o.funded ? o.q + 5 : o.q - 1);
        }
        for (uint256 i = 0; i < n; i++) {
            O storage o = os[i];
            o.id = o.buy ? _buy(o.u, o.q, o.L) : _sell(o.u, o.q, o.L);
        }
        for (uint256 i = 0; i < n; i++) {
            qb0.push(_balQ(os[i].u));
            bb0.push(_balB(os[i].u));
        }
        (uint64 T, uint256 buys, uint256 sells) = _oracleT();
        if (buys < 3 || sells < 3) T = 0;
        _clear(1);
        if (eng.result(1).volume != T) _bad("T mismatch");
        if (T == 0) assertEq(abi.encode(eng.result(1)), abi.encode(Result(false, 0, 0, false, 0, 0)));
        uint8 ks = T > 0 ? _checkClear() : 0;
        _claimAll(T, ks);
        if (_balQ(address(eng)) != 0) _bad("market quote residue");
        if (_balB(address(eng)) != 0) _bad("market base residue");
        ok = fails == 0;
        if (!ok) console2.log(string.concat("seed ", vm.toString(seed), " FAIL: ", firstFail));
    }

    function _oracleT() internal returns (uint64 T, uint256 buys, uint256 sells) {
        delete DLo;
        delete SLo;
        for (uint8 k = 0; k < KK; k++) {
            DLo.push(0);
            SLo.push(0);
        }
        for (uint256 i = 0; i < os.length; i++) {
            O storage o = os[i];
            if (!o.funded) continue;
            if (o.buy) buys++;
            else sells++;
            uint8 L = _clampL(o.L);
            for (uint8 k = 0; k < KK; k++) {
                if (o.buy && L >= k) DLo[k] += o.q;
                if (!o.buy && L <= k) SLo[k] += o.q;
            }
        }
        for (uint8 k = 0; k < KK; k++) {
            uint64 m = DLo[k] < SLo[k] ? DLo[k] : SLo[k];
            if (m > T) T = m;
        }
    }

    function _checkClear() internal returns (uint8 ks) {
        uint256 c;
        for (uint8 k = 0; k < KK; k++) {
            if (DLo[k] >= SLo[k]) c++;
        }
        uint64 va = c > 0 ? SLo[c - 1] : 0;
        uint64 vb = c < KK ? DLo[c] : 0;
        ks = uint8(va >= vb ? c - 1 : c);
        Result memory r = eng.result(1);
        if (r.k != ks) _bad("k* mismatch");
        assertTrue(r.ok);
        assertEq(r.buyersRationed, va >= vb);
        assertEq(r.level, va >= vb ? DLo[ks] : SLo[ks]);
        assertEq(r.priority, va >= vb ? (ks + 1 < KK ? DLo[ks + 1] : 0) : (ks > 0 ? SLo[ks - 1] : 0));
    }

    function _claimAll(uint64 T, uint8 ks) internal {
        uint64 pStar = T > 0 ? eng.prices(1)[ks] : 0;
        uint64 sumX;
        uint64 sumY;
        for (uint256 i = 0; i < os.length; i++) {
            O storage o = os[i];
            uint256[] memory ids = new uint256[](1);
            ids[0] = o.id;
            vm.prank(o.u);
            if (T > 0) eng.claim(ids);
            else eng.claimRefund(o.id);
            uint64 x = (o.funded && T > 0) ? _expectX(i, T, ks) : 0;
            _checkOne(i, x, pStar, ks);
            if (o.buy) sumX += x;
            else sumY += x;
        }
        if (sumX != T) _bad("sum x != T");
        if (sumY != T) _bad("sum y != T");
    }

    function _checkOne(uint256 i, uint64 x, uint64 pStar, uint8 ks) internal {
        O storage o = os[i];
        uint256 qb1 = _balQ(o.u);
        uint256 bb1 = _balB(o.u);
        uint8 L = _clampL(o.L);
        uint256 need = uint256(o.q) * eng.prices(1)[L];
        if (o.buy) {
            uint256 esc = o.funded ? need : 0;
            if (bb1 != bb0[i] + x) _bad("buyer lots != expected x");
            if (qb1 != qb0[i] + esc - uint256(x) * pStar) _bad("buyer quote delta wrong");
            if (x > o.q) _bad("x > q");
            if (x > 0 && L < ks) _bad("buyer limit violated");
        } else {
            uint256 esc = o.funded ? o.q : 0;
            if (qb1 != qb0[i] + uint256(x) * pStar) _bad("seller proceeds wrong");
            if (bb1 != bb0[i] + esc - x) _bad("seller refund wrong");
            if (x > o.q) _bad("y > q");
            if (x > 0 && L > ks) _bad("seller limit violated");
        }
    }

    function _inLayer(bool buy, uint8 L, uint8 ks) internal pure returns (uint8) {
        if (buy ? L > ks : L < ks) return 1;
        if (L == ks) return 2;
        return 0;
    }

    function _layerSum(bool buy, uint8 ks, uint8 layer, uint256 upTo) internal view returns (uint64 s) {
        for (uint256 j = 0; j < upTo; j++) {
            O storage o = os[j];
            if (!o.funded || o.buy != buy) continue;
            if (_inLayer(buy, _clampL(o.L), ks) == layer) s += o.q;
        }
    }

    function _expectX(uint256 i, uint64 T, uint8 ks) internal view returns (uint64) {
        O storage me = os[i];
        uint8 layer = _inLayer(me.buy, _clampL(me.L), ks);
        if (layer == 0) return 0;
        uint64 Ap = _layerSum(me.buy, ks, 1, os.length);
        uint64 Tp = T < Ap ? T : Ap;
        uint64 A = layer == 1 ? Ap : _layerSum(me.buy, ks, 2, os.length);
        uint64 Tt = layer == 1 ? Tp : T - Tp;
        if (A == 0) return 0;
        uint64 P = _layerSum(me.buy, ks, layer, i);
        return uint64((uint256(Tt) * (P + me.q)) / A - (uint256(Tt) * P) / A);
    }

    function _batch(uint256 from, uint256 to, uint8 k) internal {
        KK = k;
        disableHCULimits();
        for (uint256 s = from; s < to; s++) {
            uint256 snapshot = fhevm.snapshotState();
            assertTrue(_run(s), string.concat("seed ", vm.toString(s), ": ", firstFail));
            fhevm.revertToState(snapshot);
        }
    }

    function testFuzz_twoSided(uint256 seed) public {
        KK = uint8(8 + seed % 25);
        assertTrue(_run(seed), firstFail);
    }

    function test_seeds_k16_a() public {
        _batch(0, 16, 16);
    }

    function test_seeds_k16_b() public {
        _batch(16, 32, 16);
    }

    function test_seeds_k16_c() public {
        _batch(32, 48, 16);
    }

    function test_seeds_k16_d() public {
        _batch(48, 64, 16);
    }

    function test_seeds_k8_a() public {
        _batch(200, 216, 8);
    }

    function test_seeds_k8_b() public {
        _batch(216, 232, 8);
    }

    function test_seeds_k32_a() public {
        _batch(1000, 1008, 32);
    }

    function test_seeds_k32_b() public {
        _batch(1008, 1016, 32);
    }
}
