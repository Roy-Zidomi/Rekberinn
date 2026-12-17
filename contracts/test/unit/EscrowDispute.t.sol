// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RekberinEscrow} from "../../src/RekberinEscrow.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice Delivery attestations and the dispute entry points: submitDeliveryAttestation,
///         openDispute, appeal, escalate.
contract EscrowDisputeTest is BaseTest {
    /*//////////////////////////////////////////////////////////////
                           DELIVERY ATTESTATION
    //////////////////////////////////////////////////////////////*/

    function test_attestation_deliveredMovesToDelivered() public {
        bytes32 dealId = _fundAndShip();
        vm.warp(block.timestamp + 90);
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        a.observedAt = uint64(block.timestamp - 30);
        bytes memory sig = _signAttestation(oracleKey, a);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DeliveryAttested(dealId, RekberinTypes.DELIVERY_DELIVERED, a.observedAt);
        vm.prank(stranger);
        escrow.submitDeliveryAttestation(a, sig);

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Delivered));
        assertEq(d.deliveredAt, uint64(block.timestamp));
        assertEq(d.disputedAt, 0);
    }

    function test_attestation_invalidOpensDisputeAsOracle() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_INVALID);
        bytes memory sig = _signAttestation(oracleKey, a);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DeliveryAttested(dealId, RekberinTypes.DELIVERY_INVALID, a.observedAt);
        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DisputeOpened(dealId, oracle, RekberinTypes.INVALID_SHIPMENT_REASON);
        vm.prank(relayer);
        escrow.submitDeliveryAttestation(a, sig);

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Disputed));
        assertEq(d.disputedAt, uint64(block.timestamp));
        assertEq(d.deliveredAt, 0);
    }

    function test_attestation_revertsOutsideShipped() public {
        IRekberinEscrow.State[5] memory states = [
            IRekberinEscrow.State.Funded,
            IRekberinEscrow.State.Delivered,
            IRekberinEscrow.State.Disputed,
            IRekberinEscrow.State.Ruled,
            IRekberinEscrow.State.PanelReview
        ];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            _expectAttestationRevert(
                _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED),
                abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i])
            );
        }
        _expectAttestationRevert(
            _attestation(keccak256("unknown"), RekberinTypes.DELIVERY_DELIVERED),
            abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None)
        );
    }

    function test_attestation_revertsOnUnknownStatus() public {
        bytes32 dealId = _fundAndShip();
        uint8[3] memory statuses = [0, 3, 255];
        for (uint256 i = 0; i < statuses.length; i++) {
            _expectAttestationRevert(
                _attestation(dealId, statuses[i]),
                abi.encodeWithSelector(IRekberinEscrow.InvalidDeliveryStatus.selector)
            );
        }
    }

    function test_attestation_revertsOnTrackingMismatch() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        a.trackingHash = keccak256("another parcel");
        _expectAttestationRevert(a, abi.encodeWithSelector(IRekberinEscrow.TrackingMismatch.selector));
    }

    function test_attestation_deadlineIsInclusive() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _signAttestation(oracleKey, a);

        vm.warp(uint256(a.deadline) + 1);
        vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.submitDeliveryAttestation(a, sig);

        vm.warp(a.deadline);
        escrow.submitDeliveryAttestation(a, sig);
        _assertState(dealId, IRekberinEscrow.State.Delivered);
    }

    function test_attestation_revertsForSignersWithoutOracleRole() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        uint256[4] memory keys = [wasitKey, sellerKey, buyerKey, uint256(keccak256("stranger key"))];
        for (uint256 i = 0; i < keys.length; i++) {
            bytes memory sig = _signAttestation(keys[i], a);
            vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
            escrow.submitDeliveryAttestation(a, sig);
        }
    }

    function test_attestation_revertsOnTamperedOrMalformedSignature() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _signAttestation(oracleKey, a);

        IRekberinEscrow.DeliveryAttestation memory changed = _attestation(dealId, RekberinTypes.DELIVERY_INVALID);
        changed.observedAt = a.observedAt;
        changed.deadline = a.deadline;
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(changed, sig);

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(a, hex"deadbeef");

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(a, _highS(sig));
    }

    function test_attestation_revertsOnSignatureForAnotherDeployment() public {
        RekberinEscrow other = _deployOtherEscrow();
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _sign(oracleKey, other.hashDeliveryAttestation(a));
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(a, sig);
    }

    function test_attestation_cannotBeReplayed() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _signAttestation(oracleKey, a);
        escrow.submitDeliveryAttestation(a, sig);

        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Delivered));
        escrow.submitDeliveryAttestation(a, sig);
    }

    function _expectAttestationRevert(IRekberinEscrow.DeliveryAttestation memory a, bytes memory err) internal {
        bytes memory sig = _signAttestation(oracleKey, a);
        vm.expectRevert(err);
        vm.prank(relayer);
        escrow.submitDeliveryAttestation(a, sig);
    }

    /*//////////////////////////////////////////////////////////////
                         OPEN DISPUTE (DELIVERED)
    //////////////////////////////////////////////////////////////*/

    function test_openDispute_buyerDuringInspection() public {
        bytes32 dealId = _toDelivered();
        vm.warp(escrow.getDeal(dealId).deliveredAt + INSPECTION_WINDOW - 1);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DisputeOpened(dealId, buyer, REASON_HASH);
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Disputed));
        assertEq(d.disputedAt, uint64(block.timestamp));
    }

    function test_openDispute_revertsAtInspectionDeadline() public {
        bytes32 dealId = _toDelivered();
        uint64 deadline = escrow.getDeal(dealId).deliveredAt + INSPECTION_WINDOW;
        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooLate.selector, deadline));
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);
    }

    function test_openDispute_onlyBuyerAfterDelivery() public {
        bytes32 dealId = _toDelivered();
        address[2] memory callers = [seller, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.expectRevert(IRekberinEscrow.NotBuyer.selector);
            vm.prank(callers[i]);
            escrow.openDispute(dealId, REASON_HASH);
        }
    }

    /*//////////////////////////////////////////////////////////////
                          OPEN DISPUTE (SHIPPED)
    //////////////////////////////////////////////////////////////*/

    function test_openDispute_eitherPartyAfterDeliveryWindow() public {
        address[2] memory parties = [buyer, seller];
        for (uint256 i = 0; i < parties.length; i++) {
            bytes32 dealId = _fundAndShip();
            vm.warp(escrow.getDeal(dealId).shippedAt + DELIVERY_WINDOW);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.DisputeOpened(dealId, parties[i], REASON_HASH);
            vm.prank(parties[i]);
            escrow.openDispute(dealId, REASON_HASH);
            _assertState(dealId, IRekberinEscrow.State.Disputed);
        }
    }

    function test_openDispute_revertsBeforeDeliveryWindowEnds() public {
        bytes32 dealId = _fundAndShip();
        uint64 availableAt = escrow.getDeal(dealId).shippedAt + DELIVERY_WINDOW;
        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, availableAt));
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);
    }

    function test_openDispute_strangerCannotDisputeShippedDeal() public {
        bytes32 dealId = _fundAndShip();
        vm.warp(block.timestamp + DELIVERY_WINDOW);
        vm.expectRevert(IRekberinEscrow.NotParty.selector);
        vm.prank(stranger);
        escrow.openDispute(dealId, REASON_HASH);
    }

    function test_openDispute_revertsInOtherStates() public {
        IRekberinEscrow.State[4] memory states = [
            IRekberinEscrow.State.Funded,
            IRekberinEscrow.State.Disputed,
            IRekberinEscrow.State.Ruled,
            IRekberinEscrow.State.PanelReview
        ];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i]));
            vm.prank(buyer);
            escrow.openDispute(dealId, REASON_HASH);
        }
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        vm.prank(buyer);
        escrow.openDispute(keccak256("unknown"), REASON_HASH);
    }

    /*//////////////////////////////////////////////////////////////
                                  APPEAL
    //////////////////////////////////////////////////////////////*/

    function test_appeal_eitherPartyDuringAppealWindow() public {
        address[2] memory parties = [buyer, seller];
        for (uint256 i = 0; i < parties.length; i++) {
            bytes32 dealId = _toRuled(7500);
            vm.warp(escrow.getDeal(dealId).ruledAt + APPEAL_WINDOW - 1);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.PanelReviewStarted(dealId, parties[i], IRekberinEscrow.ReviewReason.Appeal);
            vm.prank(parties[i]);
            escrow.appeal(dealId);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.PanelReview));
            assertEq(d.panelAt, uint64(block.timestamp));
        }
    }

    function test_appeal_revertsAtAppealDeadline() public {
        bytes32 dealId = _toRuled(5000);
        uint64 deadline = escrow.getDeal(dealId).ruledAt + APPEAL_WINDOW;
        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooLate.selector, deadline));
        vm.prank(seller);
        escrow.appeal(dealId);
    }

    function test_appeal_revertsForStranger() public {
        bytes32 dealId = _toRuled(5000);
        vm.expectRevert(IRekberinEscrow.NotParty.selector);
        vm.prank(stranger);
        escrow.appeal(dealId);
    }

    function test_appeal_revertsOutsideRuled() public {
        IRekberinEscrow.State[2] memory states = [IRekberinEscrow.State.Disputed, IRekberinEscrow.State.PanelReview];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i]));
            vm.prank(buyer);
            escrow.appeal(dealId);
        }
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        vm.prank(buyer);
        escrow.appeal(keccak256("unknown"));
    }

    /*//////////////////////////////////////////////////////////////
                                 ESCALATE
    //////////////////////////////////////////////////////////////*/

    function test_escalate_eitherPartyAfterRulingTimeout() public {
        address[2] memory parties = [buyer, seller];
        for (uint256 i = 0; i < parties.length; i++) {
            bytes32 dealId = _toDisputed();
            vm.warp(escrow.getDeal(dealId).disputedAt + RULING_TIMEOUT);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.PanelReviewStarted(dealId, parties[i], IRekberinEscrow.ReviewReason.RulingTimeout);
            vm.prank(parties[i]);
            escrow.escalate(dealId);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.PanelReview));
            assertEq(d.panelAt, uint64(block.timestamp));
        }
    }

    function test_escalate_revertsBeforeRulingTimeout() public {
        bytes32 dealId = _toDisputed();
        uint64 availableAt = escrow.getDeal(dealId).disputedAt + RULING_TIMEOUT;
        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, availableAt));
        vm.prank(buyer);
        escrow.escalate(dealId);
    }

    function test_escalate_revertsForStranger() public {
        bytes32 dealId = _toDisputed();
        vm.warp(block.timestamp + RULING_TIMEOUT);
        vm.expectRevert(IRekberinEscrow.NotParty.selector);
        vm.prank(stranger);
        escrow.escalate(dealId);
    }

    function test_escalate_revertsOutsideDisputed() public {
        IRekberinEscrow.State[2] memory states = [IRekberinEscrow.State.Shipped, IRekberinEscrow.State.Ruled];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i]));
            vm.prank(buyer);
            escrow.escalate(dealId);
        }
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        vm.prank(buyer);
        escrow.escalate(keccak256("unknown"));
    }

    /*//////////////////////////////////////////////////////////////
                         SNAPSHOTS AND FULL PATHS
    //////////////////////////////////////////////////////////////*/

    /// @dev Dispute windows changed by the admin after funding do not affect the running deal.
    function test_disputeWindows_useTheDealSnapshot() public {
        bytes32 dealId = _toDisputed();
        vm.prank(admin);
        escrow.setDisputeWindows(MAX_WINDOW, MAX_WINDOW, MAX_WINDOW);

        vm.warp(escrow.getDeal(dealId).disputedAt + RULING_TIMEOUT);
        vm.prank(buyer);
        escrow.escalate(dealId);

        vm.warp(escrow.getDeal(dealId).panelAt + PANEL_TIMEOUT);
        escrow.forceSplit(dealId);
        _assertState(dealId, IRekberinEscrow.State.Resolved);
    }

    /// @dev A lost parcel: nobody attests, a party disputes, Wasit never rules, the panel never decides.
    function test_lostParcel_endsInFallbackSplitWithoutAnyRole() public {
        bytes32 dealId = _fundAndShip();
        vm.warp(block.timestamp + DELIVERY_WINDOW);
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);
        vm.warp(block.timestamp + RULING_TIMEOUT);
        vm.prank(seller);
        escrow.escalate(dealId);
        vm.warp(block.timestamp + PANEL_TIMEOUT);
        vm.prank(stranger);
        escrow.forceSplit(dealId);

        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 5000, FEE_BPS);
        assertEq(_claimable(buyer), buyerAmount);
        assertEq(_claimable(seller), sellerAmount);
        assertEq(_claimable(treasury), fee);
        _assertSolvent();
    }

    function test_invalidShipment_canEscalateAndSplit() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_INVALID);
        bytes memory sig = _signAttestation(oracleKey, a);
        escrow.submitDeliveryAttestation(a, sig);

        vm.warp(block.timestamp + RULING_TIMEOUT);
        vm.prank(buyer);
        escrow.escalate(dealId);
        vm.warp(block.timestamp + PANEL_TIMEOUT);
        escrow.forceSplit(dealId);
        _assertState(dealId, IRekberinEscrow.State.Resolved);
    }
}
