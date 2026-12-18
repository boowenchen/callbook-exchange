// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16, euint64} from "@fhevm/solidity/lib/FHE.sol";

enum State {
    NONE,
    OPEN,
    CLEARING,
    DECRYPTING,
    REFUNDING,
    SETTLED
}

struct Result {
    bool ok;
    uint8 k;
    uint64 volume;
    bool buyersRationed;
    uint64 priority;
    uint64 level;
}

struct Side {
    uint16 count;
    euint16 funded;
    euint64[32] totals;
}

struct Batch {
    State state;
    uint8 phase;
    uint8 cursor;
    uint64 closeAt;
    uint64 source;
    bytes32 ladderId;
    uint64[] prices;
    Side bids;
    Side asks;
    ebool[32] flags;
    euint8 count;
    euint64 a;
    euint64 b;
    ebool ok;
    ebool buyers;
    euint8 k;
    euint64 volume;
    euint64[4] selected;
    bytes32[] handles;
    Result result;
    uint256 paid;
}

/// @title Clearing
/// @notice Linked library for bounded two-sided FHE batch clearing (K <= 32, >= 3 funded orders per side).
///         All ACL and coprocessor calls execute in the calling market's storage context.
library Clearing {
    uint16 internal constant MIN_FUNDED_PER_SIDE = 3;

    function _tree8(euint8[32] memory a, uint256 n) internal returns (euint8) {
        while (n > 1) {
            uint256 h = (n + 1) / 2;
            for (uint256 i = 0; i < n / 2; i++) {
                a[i] = FHE.add(a[i], a[i + h]);
            }
            n = h;
        }
        return a[0];
    }

    function _tree64(euint64[32] memory a, uint256 n) internal returns (euint64) {
        while (n > 1) {
            uint256 h = (n + 1) / 2;
            for (uint256 i = 0; i < n / 2; i++) {
                a[i] = FHE.add(a[i], a[i + h]);
            }
            n = h;
        }
        return a[0];
    }

    function step(Batch storage s) external returns (uint8 levels) {
        uint8 n = uint8(s.prices.length);
        if (s.phase == 0) {
            _flags(s, n);
        } else if (s.phase == 1) {
            _edges(s, n);
        } else if (s.phase == 2) {
            _choose(s);
        } else if (s.phase == 3) {
            uint8 hi = n - s.cursor > 16 ? s.cursor + 16 : n;
            levels = hi - s.cursor;
            _collect(s, hi, n);
            if (hi < n) {
                s.cursor = hi;
                return levels;
            }
            s.cursor = 0;
        } else {
            _publish(s);
        }
        if (s.phase < 2) levels = n;
        s.phase++;
    }

    function _flags(Batch storage s, uint8 n) private {
        euint8[32] memory c;
        euint64 z = FHE.asEuint64(0);
        FHE.allowThis(z);
        for (uint8 k; k < n; k++) {
            if (s.bids.count == 0) s.bids.totals[k] = z;
            if (!FHE.isInitialized(s.asks.totals[k])) s.asks.totals[k] = z;
            ebool f = FHE.ge(s.bids.totals[k], s.asks.totals[k]);
            FHE.allowThis(f);
            s.flags[k] = f;
            c[k] = FHE.asEuint8(f);
        }
        s.count = _tree8(c, n);
        FHE.allowThis(s.count);
    }

    function _edges(Batch storage s, uint8 n) private {
        euint64 z = FHE.asEuint64(0);
        euint64[32] memory a;
        euint64[32] memory b;
        ebool prev = FHE.not(s.flags[0]);
        for (uint8 k; k < n; k++) {
            ebool edge = k + 1 < n ? FHE.and(s.flags[k], FHE.not(s.flags[k + 1])) : s.flags[k];
            a[k] = FHE.select(edge, s.asks.totals[k], z);
            b[k] = FHE.select(prev, s.bids.totals[k], z);
            prev = edge;
        }
        s.a = _tree64(a, n);
        s.b = _tree64(b, n);
        FHE.allowThis(s.a);
        FHE.allowThis(s.b);
    }

    function _choose(Batch storage s) private {
        ebool left = FHE.ge(s.a, s.b);
        euint64 volume = FHE.select(left, s.a, s.b);
        euint8 k = FHE.select(left, FHE.sub(s.count, uint8(1)), s.count);
        ebool quorum = FHE.and(
            FHE.ge(s.bids.funded, MIN_FUNDED_PER_SIDE),
            FHE.ge(s.asks.funded, MIN_FUNDED_PER_SIDE)
        );
        ebool ok = FHE.and(quorum, FHE.gt(volume, uint64(0)));
        s.ok = ok;
        s.buyers = FHE.and(ok, left);
        s.volume = FHE.select(ok, volume, FHE.asEuint64(0));
        s.k = FHE.select(ok, k, FHE.asEuint8(0));
        FHE.allowThis(s.ok);
        FHE.allowThis(s.buyers);
        FHE.allowThis(s.volume);
        FHE.allowThis(s.k);
    }

    function _collect(Batch storage s, uint8 hi, uint8 n) private {
        euint64 z = FHE.asEuint64(0);
        euint64[32][4] memory values;
        uint8 lo = s.cursor;
        for (uint8 k = lo; k < hi; k++) {
            ebool g = FHE.eq(s.k, k);
            uint8 i = k - lo;
            values[0][i] = FHE.select(g, s.bids.totals[k], z);
            values[1][i] = k + 1 < n ? FHE.select(g, s.bids.totals[k + 1], z) : z;
            values[2][i] = FHE.select(g, s.asks.totals[k], z);
            values[3][i] = k > 0 ? FHE.select(g, s.asks.totals[k - 1], z) : z;
        }
        for (uint8 i; i < 4; i++) {
            euint64 total = _tree64(values[i], hi - lo);
            if (lo != 0) total = FHE.add(s.selected[i], total);
            FHE.allowThis(total);
            s.selected[i] = total;
        }
    }

    function _publish(Batch storage s) private {
        FHE.makePubliclyDecryptable(s.ok);
        FHE.makePubliclyDecryptable(s.k);
        FHE.makePubliclyDecryptable(s.volume);
        FHE.makePubliclyDecryptable(s.buyers);
        s.handles.push(FHE.toBytes32(s.ok));
        s.handles.push(FHE.toBytes32(s.k));
        s.handles.push(FHE.toBytes32(s.volume));
        s.handles.push(FHE.toBytes32(s.buyers));
        _publishTier(s, 1);
        _publishTier(s, 0);
        s.state = State.DECRYPTING;
    }

    function _publishTier(Batch storage s, uint8 index) private {
        euint64 value = FHE.select(s.buyers, s.selected[index], s.selected[index + 2]);
        value = FHE.select(s.ok, value, FHE.asEuint64(0));
        FHE.allowThis(value);
        FHE.makePubliclyDecryptable(value);
        s.handles.push(FHE.toBytes32(value));
    }

    function verify(Batch storage s, bytes calldata cleartexts, bytes calldata proof) external {
        FHE.checkSignatures(s.handles, cleartexts, proof);
        Result memory r = abi.decode(cleartexts, (Result));
        s.result = r;
        s.state = r.ok ? State.SETTLED : State.REFUNDING;
    }
}
