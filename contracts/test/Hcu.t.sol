// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {
    Base,
    State,
    Plaintexts,
    FhevmHCUMeter,
    console2,
    MarketFactory,
    EncryptedInput,
    LibEncryptedInput
} from "./Base.t.sol";

/// @notice Measures HCU, FHE depth, and gas for every production entry point.
///         Asserts the strict S1 safety envelope: <= 15,000,000 HCU and <= 4,000,000 depth on every call,
///         including full-side batch claims at the reduced cap of 6 orders.
contract HcuTest is Base {
    using LibEncryptedInput for EncryptedInput;

    uint256 internal constant SAFE_HCU = 15_000_000;
    uint256 internal constant SAFE_DEPTH = 4_000_000;

    function _start() private returns (uint256) {
        resetHCU();
        return gasleft();
    }

    function _check(string memory label, uint256 beforeGas) private {
        uint256 gasUsed = beforeGas - gasleft();
        FhevmHCUMeter memory m = lastHCU();
        console2.log(
            string.concat(
                "ROW|", label, "|", vm.toString(m.transaction), "|", vm.toString(m.maxHandle), "|", vm.toString(gasUsed)
            )
        );
        assertLe(m.transaction, SAFE_HCU, string.concat(label, " exceeded 15M HCU safety line"));
        assertLe(m.maxHandle, SAFE_DEPTH, string.concat(label, " exceeded 4M depth safety line"));
    }

    function _meterClear() private {
        vm.warp(_close(1) + 1);
        uint256 g;
        for (uint256 i; i < 6; i++) {
            g = _start();
            eng.clearStep(1);
            _check(string.concat("clear ", vm.toString(i)), g);
        }
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(eng.handles(1));
        g = _start();
        eng.settle(1, p.abiEncoded(), proof);
        _check("settle", g);
    }

    function _orderMeter(bool buy, address u, string memory label) internal {
        EncryptedInput memory e = encryptValues(tvUint64(type(uint64).max), tvUint8(255), address(eng), u);
        bytes32 h = _ladder(1);
        vm.prank(u);
        uint256 g = gasleft();
        if (buy) eng.submitBuy{value: FEE}(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        else eng.submitSell{value: FEE}(h, 1, e.externalEuint64At(0), e.externalEuint8At(1), e.inputProof());
        _check(label, g);
    }

    function _orders(uint8 k) private {
        _tokens();
        MarketFactory f = new MarketFactory(address(cQ), k, DEADLINE, 10_000);
        uint256 g = _start();
        eng = f.create(address(cB), (1 << 23) - 1);
        _check("create + initialize", g);
        address u = _user(0);
        _fund(u, 1e17, 1e12);
        resetHCU();
        _orderMeter(true, u, "buy first");
        resetHCU();
        _orderMeter(true, u, "buy subsequent");
        resetHCU();
        _orderMeter(false, u, "sell first");
        resetHCU();
        _orderMeter(false, u, "sell subsequent");
    }

    function test_orders16() public {
        _orders(16);
    }

    function test_orders24() public {
        _orders(24);
    }

    function test_orders32() public {
        _orders(32);
    }

    function _marketMeter(bool partialBuy) private {
        _deploy(32);
        address u = _user(0);
        _fund(u, 1e17, 1e12);
        for (uint256 i; i < 8; i++) {
            _buy(u, partialBuy ? 1000 : 200, i == 0 ? 31 : 20);
        }
        for (uint256 i; i < 8; i++) {
            _sell(u, partialBuy ? 200 : 1000, i == 0 ? 0 : 10);
        }
        for (uint256 i; i < 16; i++) {
            for (uint256 j; j < 3; j++) {
                resetHCU();
                vm.prank(u);
                uint256 beforeGas = gasleft();
                eng.disclose(i, _user(j + 1));
                if (i == 0 && j == 2) _check("disclose", beforeGas);
            }
        }
        _meterClear();
        uint256 first = partialBuy ? 0 : 8;
        uint256 full = partialBuy ? 8 : 0;
        uint256 g = _start();
        eng.claim(_ids(first, 1));
        _check("rationed x1", g);
        g = _start();
        eng.claim(_ids(first + 1, 2));
        _check("rationed x2", g);
        g = _start();
        eng.claim(_ids(full, 1));
        _check("full x1", g);
        g = _start();
        eng.claim(_ids(full + 1, 6));
        _check("full x6", g);
        g = _start();
        eng.claimShortfall(first);
        _check("retry", g);
        vm.warp(_close(2) + 1);
        g = _start();
        eng.roll();
        _check("roll", g);
        g = _start();
        eng.withdraw(payable(_user(55)));
        _check("withdraw", g);
    }

    function test_buyRationed() public {
        _marketMeter(true);
    }

    function test_sellRationed() public {
        _marketMeter(false);
    }

    function test_wrapperAndRefundMeter() public {
        _deploy(32);
        address u = _user(0);
        vm.deal(u, 5 ether);
        uint256 g = _start();
        vm.prank(u);
        cB.depositAndWrap{value: 1 ether}(u);
        _check("cWBNB depositAndWrap", g);

        EncryptedInput memory enc = encryptValues(tvUint64(100_000), address(cB), u);
        g = _start();
        vm.prank(u);
        bytes32 reqId = cB.unwrap(u, u, enc.externalEuint64At(0), enc.inputProof());
        _check("cWBNB unwrap", g);

        bytes32[] memory hs = new bytes32[](1);
        hs[0] = reqId;
        (Plaintexts memory pt, bytes memory proof) = decryptPublicWithSignatures(hs);
        uint64 amt = abi.decode(pt.abiEncoded(), (uint64));
        g = _start();
        cB.finalizeUnwrap(reqId, amt, proof);
        _check("cWBNB finalizeUnwrap", g);

        // Timeout abort + refund HCU
        _seed();
        vm.warp(_close(1) + DEADLINE + 1);
        g = _start();
        eng.abort(1);
        _check("abort (1h timeout)", g);
        g = _start();
        eng.claimRefund(0);
        _check("claimRefund", g);

        // Sub-quorum fast-cancel HCU (RT-05: 0 HCU)
        vm.warp(_close(2) + 1);
        g = _start();
        eng.clearStep(2);
        _check("clearStep (sub-quorum fast-cancel)", g);
        assertEq(lastHCU().transaction, 0);
    }
}
