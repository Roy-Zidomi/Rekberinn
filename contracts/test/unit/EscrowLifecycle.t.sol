// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice The happy path and its one-party exits: markShipped, cancelUnshipped, release, refund,
///         finalizeAfterInspection.
contract EscrowLifecycleTest is BaseTest {
    bytes32 internal constant TRACKING = keccak256("jne:DEMO-OK-1234");

    /*//////////////////////////////////////////////////////////////
                               MARK SHIPPED
    //////////////////////////////////////////////////////////////*/

    function test_markShipped_movesToShipped() public {
        bytes32 dealId = _fund();
        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DealShipped(dealId, TRACKING);
        vm.prank(seller);
        escrow.markShipped(dealId, TRACKING);

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Shipped));
        assertEq(d.trackingHash, TRACKING);
        assertEq(d.shippedAt, uint64(block.timestamp));
        assertTrue(escrow.trackingUsed(TRACKING));
    }

    function test_markShipped_allowedUntilLastSecondOfShipWindow() public {
        bytes32 dealId = _fund();
        vm.warp(block.timestamp + SHIP_WINDOW - 1);
        vm.prank(seller);
        escrow.markShipped(dealId, TRACKING);
        _assertState(dealId, IRekberinEscrow.State.Shipped);
    }

    function test_markShipped_revertsAtShipDeadline() public {
        bytes32 dealId = _fund();
        uint64 deadline = escrow.getDeal(dealId).fundedAt + SHIP_WINDOW;
        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooLate.selector, deadline));
        vm.prank(seller);
        escrow.markShipped(dealId, TRACKING);
    }

    function test_markShipped_revertsForNonSeller() public {
        bytes32 dealId = _fund();
        address[2] memory callers = [buyer, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.expectRevert(IRekberinEscrow.NotSeller.selector);
            vm.prank(callers[i]);
            escrow.markShipped(dealId, TRACKING);
        }
    }

    function test_markShipped_revertsOnReusedTrackingHash() public {
        bytes32 first = _fund();
        bytes32 second = _fund();
        vm.prank(seller);
        escrow.markShipped(first, TRACKING);

        vm.expectRevert(IRekberinEscrow.TrackingAlreadyUsed.selector);
        vm.prank(seller);
        escrow.markShipped(second, TRACKING);

        // The hash stays used after the first deal is final (INV-7).
        vm.prank(buyer);
        escrow.release(first);
        vm.expectRevert(IRekberinEscrow.TrackingAlreadyUsed.selector);
        vm.prank(seller);
        escrow.markShipped(second, TRACKING);
    }

    function test_markShipped_revertsOutsideFunded() public {
        _expectInvalidState(keccak256("unknown"), IRekberinEscrow.State.None);
        bytes32 shipped = _toState(IRekberinEscrow.State.Shipped);
        _expectInvalidState(shipped, IRekberinEscrow.State.Shipped);
        bytes32 delivered = _toState(IRekberinEscrow.State.Delivered);
        _expectInvalidState(delivered, IRekberinEscrow.State.Delivered);

        bytes32 released = _fund();
        vm.prank(buyer);
        escrow.release(released);
        _expectInvalidState(released, IRekberinEscrow.State.Released);
    }

    function _expectInvalidState(bytes32 dealId, IRekberinEscrow.State current) internal {
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, current));
        vm.prank(seller);
        escrow.markShipped(dealId, keccak256(abi.encode("tracking", dealId)));
    }

    /*//////////////////////////////////////////////////////////////
                             CANCEL UNSHIPPED
    //////////////////////////////////////////////////////////////*/

    function test_cancelUnshipped_revertsBeforeShipDeadline() public {
        bytes32 dealId = _fund();
        uint64 availableAt = escrow.getDeal(dealId).fundedAt + SHIP_WINDOW;
        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, availableAt));
        vm.prank(buyer);
        escrow.cancelUnshipped(dealId);
    }

    function test_cancelUnshipped_refundsInFullAtShipDeadline() public {
        bytes32 dealId = _fund();
        vm.warp(block.timestamp + SHIP_WINDOW);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DealRefunded(dealId, AMOUNT);
        vm.prank(buyer);
        escrow.cancelUnshipped(dealId);

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Refunded));
        assertEq(d.buyerBps, RekberinTypes.BPS);
        assertEq(_claimable(buyer), AMOUNT);
        assertEq(_claimable(seller), 0);
        assertEq(_claimable(treasury), 0);
        assertEq(escrow.totalLocked(address(token)), 0);
        assertEq(escrow.totalClaimable(address(token)), AMOUNT);
        _assertSolvent();
    }

    function test_cancelUnshipped_revertsForNonBuyer() public {
        bytes32 dealId = _fund();
        vm.warp(block.timestamp + SHIP_WINDOW);
        address[2] memory callers = [seller, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.expectRevert(IRekberinEscrow.NotBuyer.selector);
            vm.prank(callers[i]);
            escrow.cancelUnshipped(dealId);
        }
    }

    function test_cancelUnshipped_revertsOutsideFunded() public {
        bytes32 shipped = _toState(IRekberinEscrow.State.Shipped);
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Shipped));
        vm.prank(buyer);
        escrow.cancelUnshipped(shipped);

        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        vm.prank(buyer);
        escrow.cancelUnshipped(keccak256("unknown"));
    }

    /*//////////////////////////////////////////////////////////////
                                 RELEASE
    //////////////////////////////////////////////////////////////*/

    function test_release_fromEveryActiveState() public {
        IRekberinEscrow.State[6] memory states = _activeStates();
        (, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        assertEq(fee, AMOUNT * FEE_BPS / RekberinTypes.BPS);

        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            uint256 sellerBefore = _claimable(seller);
            uint256 treasuryBefore = _claimable(treasury);
            uint256 buyerBefore = _claimable(buyer);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.DealReleased(dealId, sellerAmount, fee);
            vm.prank(buyer);
            escrow.release(dealId);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Released));
            assertEq(d.buyerBps, 0);
            assertEq(_claimable(seller) - sellerBefore, sellerAmount);
            assertEq(_claimable(treasury) - treasuryBefore, fee);
            assertEq(_claimable(buyer), buyerBefore);
            _assertSolvent();
        }
        assertEq(escrow.totalLocked(address(token)), 0);
        assertEq(escrow.totalClaimable(address(token)), 6 * AMOUNT);
    }

    function test_release_revertsForNonBuyer() public {
        bytes32 dealId = _fund();
        address[2] memory callers = [seller, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.expectRevert(IRekberinEscrow.NotBuyer.selector);
            vm.prank(callers[i]);
            escrow.release(dealId);
        }
    }

    function test_release_revertsOnUnknownDeal() public {
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        vm.prank(buyer);
        escrow.release(keccak256("unknown"));
    }

    /*//////////////////////////////////////////////////////////////
                                  REFUND
    //////////////////////////////////////////////////////////////*/

    function test_refund_fromEveryActiveState() public {
        IRekberinEscrow.State[6] memory states = _activeStates();
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            uint256 buyerBefore = _claimable(buyer);
            uint256 treasuryBefore = _claimable(treasury);
            uint256 sellerBefore = _claimable(seller);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.DealRefunded(dealId, AMOUNT);
            vm.prank(seller);
            escrow.refund(dealId);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Refunded));
            assertEq(d.buyerBps, RekberinTypes.BPS);
            assertEq(_claimable(buyer) - buyerBefore, AMOUNT);
            assertEq(_claimable(treasury), treasuryBefore, "refund charges no fee");
            assertEq(_claimable(seller), sellerBefore);
            _assertSolvent();
        }
    }

    function test_refund_revertsForNonSeller() public {
        bytes32 dealId = _fund();
        address[2] memory callers = [buyer, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.expectRevert(IRekberinEscrow.NotSeller.selector);
            vm.prank(callers[i]);
            escrow.refund(dealId);
        }
    }

    function test_refund_revertsOnUnknownDeal() public {
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        vm.prank(seller);
        escrow.refund(keccak256("unknown"));
    }

    /*//////////////////////////////////////////////////////////////
                         FINALIZE AFTER INSPECTION
    //////////////////////////////////////////////////////////////*/

    function test_finalizeAfterInspection_releasesAtInspectionDeadline() public {
        bytes32 dealId = _toDelivered();
        vm.warp(escrow.getDeal(dealId).deliveredAt + INSPECTION_WINDOW);
        (, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DealReleased(dealId, sellerAmount, fee);
        vm.prank(stranger);
        escrow.finalizeAfterInspection(dealId);

        _assertState(dealId, IRekberinEscrow.State.Released);
        assertEq(_claimable(seller), sellerAmount);
        assertEq(_claimable(treasury), fee);
        _assertSolvent();
    }

    function test_finalizeAfterInspection_revertsBeforeDeadline() public {
        bytes32 dealId = _toDelivered();
        uint64 availableAt = escrow.getDeal(dealId).deliveredAt + INSPECTION_WINDOW;
        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, availableAt));
        escrow.finalizeAfterInspection(dealId);
    }

    function test_finalizeAfterInspection_revertsOutsideDelivered() public {
        bytes32 shipped = _toState(IRekberinEscrow.State.Shipped);
        bytes32 disputed = _toState(IRekberinEscrow.State.Disputed);
        vm.warp(block.timestamp + 30 days);

        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Shipped));
        escrow.finalizeAfterInspection(shipped);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Disputed));
        escrow.finalizeAfterInspection(disputed);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        escrow.finalizeAfterInspection(keccak256("unknown"));
    }

    /*//////////////////////////////////////////////////////////////
                                HAPPY PATH
    //////////////////////////////////////////////////////////////*/

    /// @dev US-01 to US-06 end to end: fund, ship, deliver, inspect, finalize, withdraw.
    function test_happyPath_fundShipDeliverFinalizeWithdraw() public {
        uint256 buyerStart = token.balanceOf(buyer);
        bytes32 dealId = _toDelivered();
        vm.warp(block.timestamp + INSPECTION_WINDOW);
        escrow.finalizeAfterInspection(dealId);

        (, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        vm.prank(seller);
        assertEq(escrow.withdraw(address(token)), sellerAmount);
        vm.prank(treasury);
        assertEq(escrow.withdraw(address(token)), fee);

        assertEq(token.balanceOf(seller), sellerAmount);
        assertEq(token.balanceOf(treasury), fee);
        assertEq(token.balanceOf(buyer), buyerStart - AMOUNT);
        assertEq(token.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalLocked(address(token)), 0);
        assertEq(escrow.totalClaimable(address(token)), 0);
    }
}
