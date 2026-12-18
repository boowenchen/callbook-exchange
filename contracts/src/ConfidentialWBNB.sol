// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

interface IWBNB is IERC20 {
    function deposit() external payable;
    function withdraw(uint256 wad) external;
}

/// @title ConfidentialWBNB
/// @notice Unmodified OpenZeppelin ERC7984ERC20Wrapper (v0.5.3) over WBNB with ZamaMultiChainConfig
///         (supports BSC Testnet chain 97, BSC Mainnet chain 56, and local chain 31337).
///         For 18-decimal WBNB, OZ sets decimals() = 6 and rate() = 10^12 wei per confidential raw unit.
contract ConfidentialWBNB is ZamaMultiChainConfig, ERC7984ERC20Wrapper {
    error InvalidNativeAmount();

    constructor(IERC20 wbnb) ERC7984("Confidential Wrapped BNB", "cWBNB", "") ERC7984ERC20Wrapper(wbnb) {}

    /// @notice Deposits native BNB into WBNB and wraps directly to cWBNB in one transaction.
    /// @dev Requires msg.value to be a positive exact multiple of rate() (10^12 wei).
    function depositAndWrap(address to) external payable returns (euint64) {
        uint256 r = rate();
        if (msg.value == 0 || msg.value % r != 0) revert InvalidNativeAmount();
        IWBNB(underlying()).deposit{value: msg.value}();
        euint64 wrapped = _mint(to, FHE.asEuint64(SafeCast.toUint64(msg.value / r)));
        FHE.allowTransient(wrapped, msg.sender);
        return wrapped;
    }
}
