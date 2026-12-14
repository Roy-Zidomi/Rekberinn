// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice ERC-20 that calls back into a target during a transfer, once armed. Used to prove that
///         RekberinEscrow.fund and withdraw cannot be re-entered. A failing callback bubbles its
///         revert data, so tests can expect the exact ReentrancyGuard error.
contract ReentrantToken is ERC20 {
    address public target;
    bytes public payload;
    bool private _inCallback;

    constructor() ERC20("Reentrant", "RE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @notice Every later transfer (not mint or burn) calls `target` with `payload`.
    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
    }

    function disarm() external {
        target = address(0);
        delete payload;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (target == address(0) || _inCallback || from == address(0) || to == address(0)) return;

        _inCallback = true;
        (bool ok, bytes memory ret) = target.call(payload);
        _inCallback = false;
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}
