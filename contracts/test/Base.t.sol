// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {EncryptedInput, LibEncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {euint64} from "encrypted-types/EncryptedTypes.sol";
import {console2} from "forge-std/console2.sol";
import {CallbookBook} from "../src/CallbookBook.sol";
import {TwoSidedMarket} from "../src/TwoSidedMarket.sol";
import {MarketFactory} from "../src/MarketFactory.sol";
import {ConfidentialWBNB} from "../src/ConfidentialWBNB.sol";
import {State, Result} from "../src/Clearing.sol";
import {MockUSDC, MockWBNB, ConfidentialUSDC} from "./mocks/Tokens.sol";

abstract contract Base is TestFhevm {
    using LibEncryptedInput for EncryptedInput;

    MockUSDC internal uQ;
    MockWBNB internal uB;
    ConfidentialUSDC internal cQ;
    ConfidentialWBNB internal cB;
    MarketFactory internal factory;
    TwoSidedMarket internal eng;

    uint256 constant FEE = 1e14;
    uint64 constant DEADLINE = 3600;
    uint256 constant WBNB_RATE = 1e12;

    function setUp() public virtual override {
        super.setUp();
        disableHCULimits();
    }

    function _tokens() internal {
        uQ = new MockUSDC();
        uB = new MockWBNB();
        cQ = new ConfidentialUSDC(uQ);
        cB = new ConfidentialWBNB(uB);
    }

    function _deploy(uint8 k) internal {
        _deployWithCenter(k, 600);
    }

    function _deployWithCenter(uint8 k, uint64 center) internal {
        _deployWithConfig(k, center, 1);
    }

    function _deployWithConfig(uint8 k, uint64 center, uint64 minAnchor) internal {
        _tokens();
        factory = new MarketFactory(address(cQ), k, DEADLINE, minAnchor);
        eng = factory.create(address(cB), center);
    }

    function _user(uint256 i) internal pure returns (address) {
        return address(uint160(0xA11CE0000 + i));
    }

    function _fund(address u, uint256 quoteRaw, uint256 baseLots) internal {
        vm.deal(u, u.balance + 10 ether);
        if (quoteRaw > 0) {
            uQ.mint(u, quoteRaw);
            vm.startPrank(u);
            uQ.approve(address(cQ), quoteRaw);
            cQ.wrap(u, quoteRaw);
            vm.stopPrank();
        }
        if (baseLots > 0) {
            uint256 weiAmt = baseLots * WBNB_RATE;
            uB.mint(u, weiAmt);
            vm.startPrank(u);
            uB.approve(address(cB), weiAmt);
            cB.wrap(u, weiAmt);
            vm.stopPrank();
        }
        vm.startPrank(u);
        cQ.setOperator(address(eng), uint48(block.timestamp + 365 days));
        cB.setOperator(address(eng), uint48(block.timestamp + 365 days));
        vm.stopPrank();
    }

    function _buy(address u, uint64 q, uint8 L) internal returns (uint256 id) {
        EncryptedInput memory e = encryptValues(tvUint64(q), tvUint8(L), address(eng), u);
        bytes32 ladder = _ladder(eng.current());
        vm.prank(u);
        id = eng.submitBuy{value: FEE}(
            ladder, type(uint64).max, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof()
        );
    }

    function _sell(address u, uint64 q, uint8 L) internal returns (uint256 id) {
        EncryptedInput memory e = encryptValues(tvUint64(q), tvUint8(L), address(eng), u);
        bytes32 ladder = _ladder(eng.current());
        vm.prank(u);
        id = eng.submitSell{value: FEE}(
            ladder, type(uint64).max, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof()
        );
    }

    function _ladder(uint64 id) internal view returns (bytes32 hash) {
        (,,, hash,,) = eng.info(id);
    }

    function _close(uint64 id) internal view returns (uint64 t) {
        (, t,,,,) = eng.info(id);
    }

    function _state(uint64 id) internal view returns (State st) {
        (st,,,,,) = eng.info(id);
    }

    function _steps(uint64 id) internal {
        if (block.timestamp <= _close(id)) vm.warp(_close(id) + 1);
        for (uint256 i; i < 6 && _state(id) != State.DECRYPTING; i++) {
            eng.clearStep(id);
        }
        assertEq(uint8(_state(id)), uint8(State.DECRYPTING));
    }

    function _clear(uint64 id) internal {
        if (block.timestamp <= _close(id)) vm.warp(_close(id) + 1);
        for (uint256 i; i < 6 && _state(id) != State.DECRYPTING && _state(id) != State.REFUNDING; i++) {
            eng.clearStep(id);
        }
        if (_state(id) == State.REFUNDING) return;
        assertEq(uint8(_state(id)), uint8(State.DECRYPTING));
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(eng.handles(id));
        eng.settle(id, p.abiEncoded(), proof);
    }

    function _ids(uint256 first, uint256 n) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](n);
        for (uint256 i; i < n; i++) {
            ids[i] = first + i;
        }
    }

    function _seed() internal {
        for (uint256 i; i < 3; i++) {
            _fund(_user(i), 1e10, 1000);
            _buy(_user(i), 10, 3);
            _sell(_user(i), 5, 0);
        }
    }

    function _balQ(address u) internal returns (uint64) {
        euint64 h = cQ.confidentialBalanceOf(u);
        if (euint64.unwrap(h) == bytes32(0)) return 0;
        return plaintextOf(h);
    }

    function _balB(address u) internal returns (uint64) {
        euint64 h = cB.confidentialBalanceOf(u);
        if (euint64.unwrap(h) == bytes32(0)) return 0;
        return plaintextOf(h);
    }
}
