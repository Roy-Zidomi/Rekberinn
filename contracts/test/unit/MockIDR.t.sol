// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {Test} from "forge-std/Test.sol";

import {MockIDR} from "../../src/MockIDR.sol";

/// @notice MockIDR: metadata, faucet with a 24-hour cooldown per address, ERC-2612 permit.
contract MockIDRTest is Test {
    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    MockIDR internal token;
    address internal alice;
    uint256 internal aliceKey;
    address internal bob = makeAddr("bob");

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new MockIDR();
        (alice, aliceKey) = makeAddrAndKey("alice");
    }

    function test_metadata() public view {
        assertEq(token.name(), "Mock Rupiah");
        assertEq(token.symbol(), "mIDR");
        assertEq(token.decimals(), 2);
        assertEq(token.totalSupply(), 0);
        assertEq(token.FAUCET_AMOUNT(), 1_000_000_000, "10.000.000 mIDR in base units");
        assertEq(token.FAUCET_COOLDOWN(), 24 hours);
    }

    function test_faucet_mintsAndRecordsTime() public {
        vm.expectEmit(address(token));
        emit MockIDR.FaucetUsed(alice, 1_000_000_000);
        vm.prank(alice);
        token.faucet();

        assertEq(token.balanceOf(alice), 1_000_000_000);
        assertEq(token.totalSupply(), 1_000_000_000);
        assertEq(token.lastFaucetAt(alice), block.timestamp);
    }

    function test_faucet_cooldownEndsAfterExactly24Hours() public {
        vm.prank(alice);
        token.faucet();
        uint256 availableAt = block.timestamp + 24 hours;

        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(MockIDR.FaucetCooldown.selector, availableAt));
        vm.prank(alice);
        token.faucet();

        vm.warp(availableAt);
        vm.prank(alice);
        token.faucet();
        assertEq(token.balanceOf(alice), 2_000_000_000);
        assertEq(token.lastFaucetAt(alice), availableAt);
    }

    function test_faucet_cooldownIsPerAddress() public {
        vm.prank(alice);
        token.faucet();
        vm.prank(bob);
        token.faucet();
        assertEq(token.balanceOf(bob), 1_000_000_000);
    }

    function test_permit_setsAllowanceAndBumpsNonce() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 domainSeparator = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Mock Rupiah"), keccak256("1"), block.chainid, address(token))
        );
        assertEq(token.DOMAIN_SEPARATOR(), domainSeparator);

        (uint8 v, bytes32 r, bytes32 s) = _signPermit(aliceKey, alice, bob, 500, 0, deadline);
        token.permit(alice, bob, 500, deadline, v, r, s);
        assertEq(token.allowance(alice, bob), 500);
        assertEq(token.nonces(alice), 1);

        // The same signature cannot be used twice: the nonce moved on.
        vm.expectRevert();
        token.permit(alice, bob, 500, deadline, v, r, s);
    }

    function test_permit_revertsWhenExpired() public {
        uint256 deadline = block.timestamp - 1;
        (uint8 v, bytes32 r, bytes32 s) = _signPermit(aliceKey, alice, bob, 500, 0, deadline);
        vm.expectRevert(abi.encodeWithSelector(ERC20Permit.ERC2612ExpiredSignature.selector, deadline));
        token.permit(alice, bob, 500, deadline, v, r, s);
    }

    function test_permit_revertsForWrongSigner() public {
        uint256 deadline = block.timestamp + 1 hours;
        (, uint256 bobKey) = makeAddrAndKey("bob");
        (uint8 v, bytes32 r, bytes32 s) = _signPermit(bobKey, alice, bob, 500, 0, deadline);
        vm.expectRevert(abi.encodeWithSelector(ERC20Permit.ERC2612InvalidSigner.selector, bob, alice));
        token.permit(alice, bob, 500, deadline, v, r, s);
    }

    function _signPermit(uint256 key, address owner, address spender, uint256 value, uint256 nonce, uint256 deadline)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, nonce, deadline));
        (v, r, s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash)));
    }
}
