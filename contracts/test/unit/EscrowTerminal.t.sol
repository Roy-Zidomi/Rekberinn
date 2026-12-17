// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice INV-3 as unit tests: Released, Refunded and Resolved have no way out, whoever calls,
///         with valid signatures, at any time.
contract EscrowTerminalTest is BaseTest {
    function test_finalStates_rejectEveryTransition() public {
        for (uint256 route = 0; route < 4; route++) {
            (bytes32 dealId, IRekberinEscrow.State finalState) = _toFinal(route);
            _assertLocked(dealId, finalState);
            vm.warp(block.timestamp + 365 days);
            _assertLocked(dealId, finalState);
        }
    }

    function test_finalStates_offerCannotFundAgain() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);
        vm.prank(seller);
        escrow.refund(dealId);

        vm.expectRevert(IRekberinEscrow.DealAlreadyExists.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    /// @dev route 0: release, 1: refund, 2: settle, 3: finalizeRuling.
    function _toFinal(uint256 route) internal returns (bytes32 dealId, IRekberinEscrow.State finalState) {
        if (route == 0) {
            dealId = _toDelivered();
            vm.prank(buyer);
            escrow.release(dealId);
            return (dealId, IRekberinEscrow.State.Released);
        }
        if (route == 1) {
            dealId = _fundAndShip();
            vm.prank(seller);
            escrow.refund(dealId);
            return (dealId, IRekberinEscrow.State.Refunded);
        }
        if (route == 2) {
            dealId = _toDisputed();
            IRekberinEscrow.Settlement memory s = _settlement(dealId, 5000);
            escrow.settle(s, _signSettlement(buyerKey, s), _signSettlement(sellerKey, s));
            return (dealId, IRekberinEscrow.State.Resolved);
        }
        dealId = _toRuled(2500);
        vm.warp(block.timestamp + APPEAL_WINDOW);
        escrow.finalizeRuling(dealId);
        return (dealId, IRekberinEscrow.State.Resolved);
    }

    function _assertLocked(bytes32 dealId, IRekberinEscrow.State finalState) internal {
        bytes memory err = abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, finalState);
        IRekberinEscrow.Deal memory before = escrow.getDeal(dealId);

        vm.expectRevert(err);
        vm.prank(buyer);
        escrow.release(dealId);

        vm.expectRevert(err);
        vm.prank(seller);
        escrow.refund(dealId);

        vm.expectRevert(err);
        vm.prank(buyer);
        escrow.cancelUnshipped(dealId);

        vm.expectRevert(err);
        vm.prank(seller);
        escrow.markShipped(dealId, keccak256(abi.encode("fresh tracking", dealId, block.timestamp)));

        vm.expectRevert(err);
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);

        vm.expectRevert(err);
        vm.prank(seller);
        escrow.appeal(dealId);

        vm.expectRevert(err);
        vm.prank(buyer);
        escrow.escalate(dealId);

        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory attestationSig = _signAttestation(oracleKey, a);
        vm.expectRevert(err);
        escrow.submitDeliveryAttestation(a, attestationSig);

        IRekberinEscrow.Ruling memory r = _ruling(dealId, 5000, false);
        bytes memory rulingSig = _signRuling(wasitKey, r);
        vm.expectRevert(err);
        escrow.submitRuling(r, rulingSig);

        vm.expectRevert(err);
        vm.prank(panel);
        escrow.resolveByPanel(dealId, 5000, PANEL_RULING_HASH);

        vm.expectRevert(err);
        escrow.finalizeAfterInspection(dealId);

        vm.expectRevert(err);
        escrow.finalizeRuling(dealId);

        vm.expectRevert(err);
        escrow.forceSplit(dealId);

        IRekberinEscrow.Settlement memory s = _settlement(dealId, 5000);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);
        vm.expectRevert(err);
        escrow.settle(s, buyerSig, sellerSig);

        IRekberinEscrow.Deal memory afterCalls = escrow.getDeal(dealId);
        assertEq(uint8(afterCalls.state), uint8(finalState));
        assertEq(afterCalls.buyerBps, before.buyerBps);
        assertEq(afterCalls.rulingHash, before.rulingHash);
    }
}
