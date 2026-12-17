// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice Fuzz: every time window opens or closes on the exact second, "after" meaning
///         block.timestamp >= limit and "before" meaning block.timestamp < limit. For each pair of
///         conflicting actions, exactly one is valid at any moment (docs/03 "Tabel transisi").
contract TimeWindowFuzzTest is BaseTest {
    /*//////////////////////////////////////////////////////////////
                        PAIRS: EXACTLY ONE IS VALID
    //////////////////////////////////////////////////////////////*/

    /// @dev Funded: markShipped before fundedAt + shipWindow, cancelUnshipped from then on.
    function testFuzz_funded_shipOrCancelExactlyOne(uint256 window, uint256 seed) public {
        window = _bound(window, MIN_WINDOW, MAX_WINDOW);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.shipWindow = uint32(window);
        bytes32 dealId = _fundOffer(offer);
        uint64 limit = uint64(block.timestamp + window);
        vm.warp(block.timestamp + _elapsed(window, seed));

        uint256 snapshot = vm.snapshotState();
        (bool shipped, bytes memory shipError) =
            _callAs(seller, abi.encodeCall(IRekberinEscrow.markShipped, (dealId, TRACKING_HASH)));
        vm.revertToState(snapshot);
        (bool cancelled, bytes memory cancelError) =
            _callAs(buyer, abi.encodeCall(IRekberinEscrow.cancelUnshipped, (dealId)));

        _assertExactlyOne(shipped, cancelled, limit);
        if (!shipped) assertEq(shipError, abi.encodeWithSelector(IRekberinEscrow.TooLate.selector, limit));
        if (!cancelled) assertEq(cancelError, abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, limit));
    }

    /// @dev Delivered: the buyer disputes before deliveredAt + inspectionWindow, anyone finalizes from then on.
    function testFuzz_delivered_disputeOrFinalizeExactlyOne(uint256 window, uint256 seed) public {
        window = _bound(window, MIN_WINDOW, MAX_WINDOW);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.inspectionWindow = uint32(window);
        bytes32 dealId = _fundOffer(offer);
        _shipAndDeliver(dealId);
        uint64 limit = uint64(block.timestamp + window);
        vm.warp(block.timestamp + _elapsed(window, seed));

        uint256 snapshot = vm.snapshotState();
        (bool disputed, bytes memory disputeError) =
            _callAs(buyer, abi.encodeCall(IRekberinEscrow.openDispute, (dealId, REASON_HASH)));
        vm.revertToState(snapshot);
        (bool finalized, bytes memory finalizeError) =
            _callAs(stranger, abi.encodeCall(IRekberinEscrow.finalizeAfterInspection, (dealId)));

        _assertExactlyOne(disputed, finalized, limit);
        if (!disputed) assertEq(disputeError, abi.encodeWithSelector(IRekberinEscrow.TooLate.selector, limit));
        if (!finalized) assertEq(finalizeError, abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, limit));
    }

    /// @dev Ruled: a party appeals before ruledAt + appealWindow, anyone finalizes from then on.
    function testFuzz_ruled_appealOrFinalizeExactlyOne(uint256 window, uint256 seed, bool bySeller) public {
        window = _bound(window, MIN_WINDOW, MAX_WINDOW);
        vm.prank(admin);
        escrow.setDisputeWindows(RULING_TIMEOUT, uint32(window), PANEL_TIMEOUT);
        bytes32 dealId = _toRuled(RekberinTypes.WASIT_BPS_STEP);
        uint64 limit = uint64(block.timestamp + window);
        vm.warp(block.timestamp + _elapsed(window, seed));

        uint256 snapshot = vm.snapshotState();
        (bool appealed, bytes memory appealError) =
            _callAs(bySeller ? seller : buyer, abi.encodeCall(IRekberinEscrow.appeal, (dealId)));
        vm.revertToState(snapshot);
        (bool finalized, bytes memory finalizeError) =
            _callAs(stranger, abi.encodeCall(IRekberinEscrow.finalizeRuling, (dealId)));

        _assertExactlyOne(appealed, finalized, limit);
        if (!appealed) assertEq(appealError, abi.encodeWithSelector(IRekberinEscrow.TooLate.selector, limit));
        if (!finalized) assertEq(finalizeError, abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, limit));
    }

    /*//////////////////////////////////////////////////////////////
                    ONE-SIDED LIMITS: OPEN FROM THE LIMIT
    //////////////////////////////////////////////////////////////*/

    /// @dev Shipped: either party may dispute a parcel that has not arrived from shippedAt + deliveryWindow.
    function testFuzz_shipped_disputeOpensAtDeliveryDeadline(uint256 window, uint256 seed, bool bySeller) public {
        window = _bound(window, MIN_WINDOW, MAX_WINDOW);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.deliveryWindow = uint32(window);
        bytes32 dealId = _fundOffer(offer);
        vm.prank(seller);
        escrow.markShipped(dealId, TRACKING_HASH);
        uint64 limit = uint64(block.timestamp + window);
        vm.warp(block.timestamp + _elapsed(window, seed));

        (bool ok, bytes memory err) =
            _callAs(bySeller ? seller : buyer, abi.encodeCall(IRekberinEscrow.openDispute, (dealId, REASON_HASH)));

        _assertOpensAt(ok, err, limit);
    }

    /// @dev Disputed: either party may escalate from disputedAt + rulingTimeout.
    function testFuzz_disputed_escalateOpensAtRulingTimeout(uint256 window, uint256 seed, bool bySeller) public {
        window = _bound(window, MIN_WINDOW, MAX_WINDOW);
        vm.prank(admin);
        escrow.setDisputeWindows(uint32(window), APPEAL_WINDOW, PANEL_TIMEOUT);
        bytes32 dealId = _toDisputed();
        uint64 limit = uint64(block.timestamp + window);
        vm.warp(block.timestamp + _elapsed(window, seed));

        (bool ok, bytes memory err) =
            _callAs(bySeller ? seller : buyer, abi.encodeCall(IRekberinEscrow.escalate, (dealId)));

        _assertOpensAt(ok, err, limit);
    }

    /// @dev PanelReview: anyone may force the 50:50 split from panelAt + panelTimeout.
    function testFuzz_panelReview_forceSplitOpensAtPanelTimeout(uint256 window, uint256 seed) public {
        window = _bound(window, MIN_WINDOW, MAX_WINDOW);
        vm.prank(admin);
        escrow.setDisputeWindows(RULING_TIMEOUT, APPEAL_WINDOW, uint32(window));
        bytes32 dealId = _toPanelReview();
        uint64 limit = uint64(block.timestamp + window);
        vm.warp(block.timestamp + _elapsed(window, seed));

        (bool ok, bytes memory err) = _callAs(stranger, abi.encodeCall(IRekberinEscrow.forceSplit, (dealId)));

        _assertOpensAt(ok, err, limit);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Seconds to wait: within two seconds of the limit for half the runs, anywhere up to twice
    ///      the window for the rest, so both sides and the exact second are always exercised.
    function _elapsed(uint256 window, uint256 seed) internal pure returns (uint256) {
        if (seed % 2 == 0) return window - 2 + (seed >> 1) % 5;
        return _bound(seed >> 1, 0, window * 2);
    }

    function _callAs(address caller, bytes memory data) internal returns (bool ok, bytes memory returnData) {
        vm.prank(caller);
        (ok, returnData) = address(escrow).call(data);
    }

    function _shipAndDeliver(bytes32 dealId) internal {
        vm.prank(seller);
        escrow.markShipped(dealId, TRACKING_HASH);
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        escrow.submitDeliveryAttestation(a, _signAttestation(oracleKey, a));
    }

    /// @dev `beforeOk` is the action allowed before the limit, `afterOk` the one allowed from it on.
    function _assertExactlyOne(bool beforeOk, bool afterOk, uint64 limit) internal view {
        assertTrue(beforeOk != afterOk, "exactly one action of the pair is valid");
        assertEq(beforeOk, block.timestamp < limit, "the limit second belongs to the later action");
    }

    function _assertOpensAt(bool ok, bytes memory err, uint64 limit) internal view {
        assertEq(ok, block.timestamp >= limit, "opens on the limit second");
        if (!ok) assertEq(err, abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, limit));
    }
}
