// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ConfidentialWBNB} from "../../src/ConfidentialWBNB.sol";

/// @notice 6-decimal mock USDC mirroring Zama's BSC Testnet USDCMock.
contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin (Mock)", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice 18-decimal mock WBNB mirroring BSC WBNB (deposit/withdraw + test mint).
contract MockWBNB is ERC20 {
    constructor() ERC20("Wrapped BNB", "WBNB") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 wad) external {
        _burn(msg.sender, wad);
        (bool ok,) = msg.sender.call{value: wad}("");
        require(ok, "ETH transfer failed");
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    receive() external payable {
        _mint(msg.sender, msg.value);
    }
}

/// @notice Unmodified OZ ERC7984ERC20Wrapper over 6-decimal MockUSDC (rate = 1, decimals = 6).
contract ConfidentialUSDC is ZamaMultiChainConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 underlying_) ERC7984("Confidential USDC", "cUSDC", "") ERC7984ERC20Wrapper(underlying_) {}
}

/// @notice Re-export alias for local tests.
contract TestConfidentialWBNB is ConfidentialWBNB {
    constructor(IERC20 wbnb) ConfidentialWBNB(wbnb) {}
}
