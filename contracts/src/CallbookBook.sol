// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, externalEuint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig, ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Batch, Side, Result, State, Clearing} from "./Clearing.sol";
import {Orders, Order, Receipt, IConf} from "./Orders.sol";

interface ICappedWrapper is IConf {
    function maxTotalSupply() external view returns (uint256);
}

/// @title CallbookBook
/// @notice Permissionless, non-upgradeable, admin-free confidential continuous batch book.
///         Keepers earn pull credits; all token deliveries go strictly to the recorded order owner.
abstract contract CallbookBook is ZamaMultiChainConfig, ReentrancyGuardTransient {
    uint64 public constant MAX_Q = Orders.MAX_Q;
    uint16 public constant MAX_ORDERS = 1024;
    uint64 internal constant MAX_VOLUME = MAX_Q * uint64(MAX_ORDERS);
    uint64 internal constant MAX_PRICE = (1 << 23) - 1;
    uint256 public constant MAX_FULL_CLAIM_BATCH = 6;
    uint256 public constant MAX_RATIONED_CLAIM_BATCH = 2;
    uint64 public constant DEFAULT_DEADLINE = 3600;
    uint64 public constant DEFAULT_MIN_ANCHOR_VOLUME = 10_000; // 0.01 BNB (10,000 raw cWBNB lots)
    uint16 public constant MIN_QUORUM_PER_SIDE = 3;
    uint256 public constant FEE = 1e14;
    uint256 internal constant CLEAR_SHARE = FEE * 6 / 10;
    uint256 internal constant CLAIM_SHARE = FEE * 3 / 10;

    IConf public quote;
    IConf public base;
    uint64 public deadline;
    uint64 public minAnchorVolume;
    uint64 public current;
    uint64 public latestSettled;
    uint256 public nOrders;
    mapping(uint64 => Batch) internal batches;
    mapping(uint256 => Order) internal orders;
    mapping(address => uint256) public credits;

    error WrongState();
    error InvalidConfig();
    error WrongBatch();
    error InvalidOrder();
    error InvalidFee();

    event Opened(uint64 indexed batch, bytes32 indexed ladderId, uint64 source, uint64 closeAt);
    event Submitted(uint256 indexed id, uint64 indexed batch, address indexed owner, bool buy);
    event Advanced(uint64 indexed batch, State state, uint8 phase, uint8 cursor);
    event Disclosed(uint256 indexed id, address indexed viewer);
    event Claimed(uint256 indexed id, bool refundOnly);
    event Retried(uint256 indexed id);
    event Reward(address indexed keeper, uint256 amount);

    function _initialize(address q, address b, uint64 timeout, uint64 minAnchor) internal {
        if (current != 0 || q == b || q.code.length == 0 || b.code.length == 0 || timeout == 0) revert InvalidConfig();
        // Clones do not execute constructors; install chain-selected Zama coprocessor config in clone storage.
        FHE.setCoprocessor(ZamaConfig.getCoprocessorConfig());
        _checkSupply(q);
        _checkSupply(b);
        quote = IConf(q);
        base = IConf(b);
        deadline = timeout;
        minAnchorVolume = minAnchor;
    }

    function _checkSupply(address token) private view {
        uint256 cap = ICappedWrapper(token).maxTotalSupply();
        if (cap == 0 || cap > type(uint64).max) revert InvalidConfig();
    }

    function _open(uint64[] memory grid, uint64 window, uint64 center) internal {
        if (grid.length == 0 || grid.length > 32 || window == 0) revert InvalidConfig();
        uint64 last = 0;
        for (uint256 i; i < grid.length; i++) {
            if (grid[i] <= last || grid[i] > MAX_PRICE) revert InvalidConfig();
            last = grid[i];
        }
        Batch storage s = batches[++current];
        s.state = State.OPEN;
        s.prices = grid;
        s.source = latestSettled;
        s.ladderId = keccak256(abi.encode(center, grid));
        s.closeAt = uint64(block.timestamp) + window;
        emit Opened(current, s.ladderId, s.source, s.closeAt);
    }

    function _roll() internal virtual {}

    function info(uint64 id)
        external
        view
        returns (State state, uint64 closeAt, uint64 source, bytes32 ladderId, uint8 phase, uint8 cursor)
    {
        Batch storage s = batches[id];
        return (s.state, s.closeAt, s.source, s.ladderId, s.phase, s.cursor);
    }

    function prices(uint64 id) external view returns (uint64[] memory) {
        return batches[id].prices;
    }

    function result(uint64 id) external view returns (Result memory) {
        return batches[id].result;
    }

    function handles(uint64 id) external view returns (bytes32[] memory) {
        return batches[id].handles;
    }

    function receipt(uint256 id) external view returns (Receipt memory) {
        return orders[id].data;
    }

    function viewers(uint256 id) external view returns (address[] memory) {
        return orders[id].viewers;
    }

    function counts(uint64 id) external view returns (uint16, uint16) {
        return (batches[id].bids.count, batches[id].asks.count);
    }

    function submitBuy(
        bytes32 ladderId,
        uint64 maxBatchId,
        externalEuint64 q,
        externalEuint8 limit,
        bytes calldata proof
    ) external payable nonReentrant returns (uint256 id) {
        id = _reserve(true, ladderId, maxBatchId);
        Orders.take(orders[id], batches[current], quote, q, limit, proof);
    }

    function _reserve(bool buy, bytes32 ladderId, uint64 maxBatchId) internal returns (uint256 id) {
        if (msg.value != FEE) revert InvalidFee();
        _roll();
        Batch storage s = batches[current];
        if (s.state != State.OPEN || block.timestamp > s.closeAt || current > maxBatchId || s.ladderId != ladderId) {
            revert WrongBatch();
        }
        Side storage side = buy ? s.bids : s.asks;
        if (side.count >= MAX_ORDERS) revert InvalidOrder();
        side.count++;
        id = nOrders++;
        Receipt storage r = orders[id].data;
        r.owner = msg.sender;
        r.batch = current;
        r.buy = buy;
        emit Submitted(id, current, msg.sender, buy);
    }

    function disclose(uint256 id, address viewer) external nonReentrant {
        Orders.disclose(orders[id], viewer);
        emit Disclosed(id, viewer);
    }

    function _live(Batch storage s, State expected) internal view {
        if (s.state != expected || block.timestamp > uint256(s.closeAt) + deadline) revert WrongState();
    }

    function clearStep(uint64 id) external nonReentrant {
        Batch storage s = batches[id];
        if (s.state == State.OPEN) {
            if (block.timestamp <= s.closeAt) revert WrongState();
            if (id == current) _roll();
            // Zero-FHE fast-cancel when public order counts cannot satisfy >= 3 funded orders per side (RT-05).
            if (s.bids.count < MIN_QUORUM_PER_SIDE || s.asks.count < MIN_QUORUM_PER_SIDE) {
                s.state = State.REFUNDING;
                _finishFees(s);
                emit Advanced(id, s.state, s.phase, s.cursor);
                return;
            }
            s.state = State.CLEARING;
        }
        _live(s, State.CLEARING);
        uint8 levels = Clearing.step(s);
        uint256 pool = _size(s) * CLEAR_SHARE;
        uint256 reward = pool * (levels == 0 ? 1 : levels) / (3 * s.prices.length + 2);
        if (s.phase == 5) reward = pool - s.paid;
        s.paid += reward;
        _reward(msg.sender, reward);
        emit Advanced(id, s.state, s.phase, s.cursor);
    }

    function settle(uint64 id, bytes calldata cleartexts, bytes calldata proof) external nonReentrant {
        Batch storage s = batches[id];
        _live(s, State.DECRYPTING);
        Clearing.verify(s, cleartexts, proof);
        // Require matched volume >= minAnchorVolume before moving the rolling ladder center (RT-03).
        if (s.state == State.SETTLED && id > latestSettled && s.result.volume >= minAnchorVolume) {
            latestSettled = id;
        }
        _finishFees(s);
        emit Advanced(id, s.state, s.phase, s.cursor);
    }

    function abort(uint64 id) external nonReentrant {
        Batch storage s = batches[id];
        if (
            s.state == State.NONE || s.state == State.SETTLED || s.state == State.REFUNDING
                || block.timestamp <= uint256(s.closeAt) + deadline
        ) revert WrongState();
        if (id == current) _roll();
        s.state = State.REFUNDING;
        _finishFees(s);
        emit Advanced(id, s.state, s.phase, s.cursor);
    }

    function _size(Batch storage s) private view returns (uint256) {
        return s.bids.count + s.asks.count;
    }

    function _finishFees(Batch storage s) internal {
        uint256 budget = _size(s) * (FEE - CLAIM_SHARE);
        _reward(msg.sender, budget - s.paid);
        s.paid = budget;
    }

    function _reward(address who, uint256 amount) internal {
        if (amount == 0) return;
        credits[who] += amount;
        emit Reward(who, amount);
    }

    function withdraw(address payable to) external nonReentrant {
        uint256 amount = credits[msg.sender];
        require(amount > 0 && to != address(0));
        credits[msg.sender] = 0;
        (bool sent,) = to.call{value: amount}("");
        require(sent);
    }

    function _claimable(uint256 id, State expected) internal view returns (Order storage o) {
        o = orders[id];
        if (o.data.claimed || batches[o.data.batch].state != expected) revert InvalidOrder();
    }

    function claim(uint256[] calldata ids) external nonReentrant {
        if (ids.length == 0 || ids.length > MAX_FULL_CLAIM_BATCH) revert InvalidOrder();
        for (uint256 i; i < ids.length; i++) {
            Order storage o = _claimable(ids[i], State.SETTLED);
            Batch storage s = batches[o.data.batch];
            if (ids.length > MAX_RATIONED_CLAIM_BATCH && Orders.rationed(s.result, o.data.buy)) {
                revert InvalidOrder();
            }
            Orders.deliver(o, s, base, quote);
            emit Claimed(ids[i], false);
        }
        _reward(msg.sender, CLAIM_SHARE * ids.length);
    }

    function claimRefund(uint256 id) external nonReentrant {
        Order storage o = _claimable(id, State.REFUNDING);
        Orders.refund(o, o.data.buy ? quote : base);
        _reward(msg.sender, CLAIM_SHARE);
        emit Claimed(id, true);
    }

    function claimShortfall(uint256 id) external nonReentrant {
        Order storage o = orders[id];
        if (!o.data.claimed) revert InvalidOrder();
        Orders.retry(o, base, quote, batches[o.data.batch].state == State.REFUNDING);
        emit Retried(id);
    }
}
