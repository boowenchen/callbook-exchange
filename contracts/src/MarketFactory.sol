// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {TwoSidedMarket} from "./TwoSidedMarket.sol";

/// @title MarketFactory
/// @notice Admin-free, immutable factory deploying non-upgradeable TwoSidedMarket clones.
contract MarketFactory {
    address public immutable implementation;
    address public immutable quote;
    uint64 public immutable deadline;
    uint64 public immutable minAnchorVolume;
    uint8 public immutable levels;

    event Created(address indexed market, address indexed base, uint64 center);

    constructor(address q, uint8 k, uint64 timeout, uint64 minAnchor) {
        require(q.code.length != 0 && k > 0 && k <= 32 && timeout > 0);
        implementation = address(new TwoSidedMarket());
        quote = q;
        levels = k;
        deadline = timeout;
        minAnchorVolume = minAnchor;
    }

    function create(address base, uint64 center) external returns (TwoSidedMarket market) {
        market = TwoSidedMarket(Clones.clone(implementation));
        market.initialize(quote, base, levels, center, deadline, minAnchorVolume);
        emit Created(address(market), base, center);
    }
}
