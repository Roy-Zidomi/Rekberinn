// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @title MockIDR
/// @notice Valueless test rupiah for Rekberin. Testnet only.
/// @dev    Two decimals, so Rp1 equals 100 base units. Anyone may mint through the faucet,
///         at most FAUCET_AMOUNT per address per FAUCET_COOLDOWN.
contract MockIDR is ERC20, ERC20Permit {
    /// @notice Amount minted by one faucet call: 10,000,000 mIDR.
    uint256 public constant FAUCET_AMOUNT = 1_000_000_000;

    /// @notice Minimum time between two faucet calls of the same address.
    uint256 public constant FAUCET_COOLDOWN = 24 hours;

    /// @notice Timestamp of the last faucet call per address; zero if the faucet was never used.
    mapping(address account => uint256 timestamp) public lastFaucetAt;

    event FaucetUsed(address indexed account, uint256 amount);

    /// @notice The caller used the faucet less than FAUCET_COOLDOWN ago.
    error FaucetCooldown(uint256 availableAt);

    constructor() ERC20("Mock Rupiah", "mIDR") ERC20Permit("Mock Rupiah") {}

    /// @notice mIDR uses two decimals, like rupiah amounts written with sen.
    function decimals() public pure override returns (uint8) {
        return 2;
    }

    /// @notice Mint FAUCET_AMOUNT to the caller. Callable once per FAUCET_COOLDOWN per address.
    function faucet() external {
        uint256 last = lastFaucetAt[msg.sender];
        if (last != 0) {
            uint256 availableAt = last + FAUCET_COOLDOWN;
            if (block.timestamp < availableAt) revert FaucetCooldown(availableAt);
        }

        lastFaucetAt[msg.sender] = block.timestamp;
        _mint(msg.sender, FAUCET_AMOUNT);

        emit FaucetUsed(msg.sender, FAUCET_AMOUNT);
    }
}
