// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {CallbookBook} from "./CallbookBook.sol";
import {Batch} from "./Clearing.sol";
import {Orders} from "./Orders.sol";
import {externalEuint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";

/// @title TwoSidedMarket
/// @notice Continuous 60-second two-sided confidential batch auction with a moving 0.5%/tick price ladder.
contract TwoSidedMarket is CallbookBook {
    uint64 public constant BATCH_WINDOW = 60;
    uint8 public K;
    uint64 public initialCenter;

    /// @dev Lock the implementation contract against direct initialization (RT-11).
    ///      EIP-1167 clones do not execute constructors and start with current == 0.
    constructor() {
        current = type(uint64).max;
    }

    function initialize(address q, address b, uint8 levels, uint64 center, uint64 timeout, uint64 minAnchor)
        external
        nonReentrant
    {
        if (levels == 0 || levels > 32 || center == 0 || center > MAX_PRICE) revert InvalidConfig();
        _initialize(q, b, timeout, minAnchor);
        K = levels;
        initialCenter = center;
        _next();
    }

    function roll() external nonReentrant {
        if (current == 0 || block.timestamp <= batches[current].closeAt) revert WrongState();
        _roll();
    }

    function _roll() internal override {
        if (current != 0 && block.timestamp > batches[current].closeAt) _next();
    }

    function _next() private {
        Batch storage source = batches[latestSettled];
        uint64 center = latestSettled == 0 ? initialCenter : source.prices[source.result.k];
        uint64 step = center / 200;
        if (step == 0) step = 1;
        uint64 below = K / 2;
        if (below * step >= center) below = (center - 1) / step;
        uint64 first = center - below * step;
        uint64 span = (K - 1) * step;
        if (first + span > MAX_PRICE) first = center - ((span - (MAX_PRICE - center) + step - 1) / step) * step;
        uint64[] memory grid = new uint64[](K);
        for (uint8 i; i < K; i++) {
            grid[i] = first + i * step;
        }
        _open(grid, BATCH_WINDOW, center);
    }

    function submitSell(
        bytes32 ladderId,
        uint64 maxBatchId,
        externalEuint64 q,
        externalEuint8 limit,
        bytes calldata proof
    ) external payable nonReentrant returns (uint256 id) {
        id = _reserve(false, ladderId, maxBatchId);
        Orders.take(orders[id], batches[current], base, q, limit, proof);
    }
}
