// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {MockIDR} from "../../src/MockIDR.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";
import {ReentrantToken} from "../mocks/ReentrantToken.sol";

/// @notice withdraw(): pull payments (ADR-002).
contract EscrowWithdrawTest is BaseTest {
    function test_withdraw_paysEachRecipient() public {
        bytes32 released = _fund();
        vm.prank(buyer);
        escrow.release(released);
        bytes32 refunded = _fund();
        vm.prank(seller);
        escrow.refund(refunded);

        (, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        address[3] memory accounts = [seller, treasury, buyer];
        uint256[3] memory expected = [sellerAmount, fee, AMOUNT];

        for (uint256 i = 0; i < accounts.length; i++) {
            uint256 walletBefore = token.balanceOf(accounts[i]);
            uint256 totalBefore = escrow.totalClaimable(address(token));

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.Withdrawn(address(token), accounts[i], expected[i]);
            vm.prank(accounts[i]);
            uint256 paid = escrow.withdraw(address(token));

            assertEq(paid, expected[i]);
            assertEq(token.balanceOf(accounts[i]) - walletBefore, expected[i]);
            assertEq(_claimable(accounts[i]), 0);
            assertEq(escrow.totalClaimable(address(token)), totalBefore - expected[i]);
            _assertSolvent();
        }
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    function test_withdraw_revertsWithNothingToWithdraw() public {
        vm.expectRevert(IRekberinEscrow.NothingToWithdraw.selector);
        vm.prank(stranger);
        escrow.withdraw(address(token));

        bytes32 dealId = _fund();
        vm.prank(seller);
        escrow.refund(dealId);
        vm.prank(buyer);
        escrow.withdraw(address(token));

        vm.expectRevert(IRekberinEscrow.NothingToWithdraw.selector);
        vm.prank(buyer);
        escrow.withdraw(address(token));
    }

    function test_withdraw_accumulatesAcrossDeals() public {
        for (uint256 i = 0; i < 3; i++) {
            bytes32 dealId = _fund();
            vm.prank(buyer);
            escrow.release(dealId);
        }
        (, uint256 sellerAmount,) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        assertEq(_claimable(seller), 3 * sellerAmount);
        vm.prank(seller);
        assertEq(escrow.withdraw(address(token)), 3 * sellerAmount);
    }

    function test_withdraw_keepsTokensSeparate() public {
        MockIDR other = new MockIDR();
        vm.prank(admin);
        escrow.setTokenAllowed(address(other), true);
        deal(address(other), buyer, AMOUNT);
        vm.prank(buyer);
        other.approve(address(escrow), AMOUNT);

        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.token = address(other);
        bytes32 otherDeal = _fundOffer(offer);
        bytes32 mainDeal = _fund();
        vm.startPrank(seller);
        escrow.refund(otherDeal);
        escrow.refund(mainDeal);
        vm.stopPrank();

        assertEq(escrow.claimable(address(other), buyer), AMOUNT);
        assertEq(escrow.claimable(address(token), buyer), AMOUNT);

        vm.prank(buyer);
        escrow.withdraw(address(other));
        assertEq(escrow.claimable(address(other), buyer), 0);
        assertEq(escrow.claimable(address(token), buyer), AMOUNT);
        assertEq(escrow.totalClaimable(address(token)), AMOUNT);
        assertEq(escrow.totalClaimable(address(other)), 0);
        assertEq(other.balanceOf(address(escrow)), 0);
        assertEq(token.balanceOf(address(escrow)), AMOUNT);
    }

    function test_withdraw_notBlockedByPause() public {
        bytes32 dealId = _fund();
        vm.prank(seller);
        escrow.refund(dealId);
        vm.prank(admin);
        escrow.pause();
        vm.prank(buyer);
        assertEq(escrow.withdraw(address(token)), AMOUNT);
    }

    function test_withdraw_cannotBeReentered() public {
        ReentrantToken rt = new ReentrantToken();
        vm.prank(admin);
        escrow.setTokenAllowed(address(rt), true);
        rt.mint(buyer, AMOUNT);
        vm.prank(buyer);
        rt.approve(address(escrow), AMOUNT);

        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.token = address(rt);
        bytes32 dealId = _fundOffer(offer);
        vm.prank(buyer);
        escrow.release(dealId);

        rt.arm(address(escrow), abi.encodeCall(escrow.withdraw, (address(rt))));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(seller);
        escrow.withdraw(address(rt));

        rt.disarm();
        (, uint256 sellerAmount,) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        vm.prank(seller);
        assertEq(escrow.withdraw(address(rt)), sellerAmount);
        assertEq(rt.balanceOf(seller), sellerAmount);
    }
}
