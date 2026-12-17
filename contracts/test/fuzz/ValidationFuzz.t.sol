// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice Fuzz: inputs are accepted exactly when they are inside the documented bounds.
contract ValidationFuzzTest is BaseTest {
    function testFuzz_fund_windowsWithinBounds(uint256 shipSeed, uint256 deliverySeed, uint256 inspectionSeed) public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.shipWindow = _windowCase(shipSeed);
        offer.deliveryWindow = _windowCase(deliverySeed);
        offer.inspectionWindow = _windowCase(inspectionSeed);
        bool valid = _inBounds(offer.shipWindow) && _inBounds(offer.deliveryWindow) && _inBounds(offer.inspectionWindow);
        bytes memory sig = _signOffer(sellerKey, offer);

        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);

        if (valid) {
            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(d.shipWindow, offer.shipWindow);
            assertEq(d.deliveryWindow, offer.deliveryWindow);
            assertEq(d.inspectionWindow, offer.inspectionWindow);
        }
    }

    function testFuzz_setDisputeWindows_withinBounds(uint256 rulingSeed, uint256 appealSeed, uint256 panelSeed) public {
        uint32 rulingTimeout = _windowCase(rulingSeed);
        uint32 appealWindow = _windowCase(appealSeed);
        uint32 panelTimeout = _windowCase(panelSeed);
        bool valid = _inBounds(rulingTimeout) && _inBounds(appealWindow) && _inBounds(panelTimeout);

        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        vm.prank(admin);
        escrow.setDisputeWindows(rulingTimeout, appealWindow, panelTimeout);

        (uint32 r, uint32 a, uint32 p) = escrow.disputeWindows();
        if (valid) {
            assertEq(r, rulingTimeout);
            assertEq(a, appealWindow);
            assertEq(p, panelTimeout);
        } else {
            assertEq(r, RULING_TIMEOUT);
            assertEq(a, APPEAL_WINDOW);
            assertEq(p, PANEL_TIMEOUT);
        }
    }

    function testFuzz_fund_amountMustFitUint128(uint256 amount, bool small) public {
        if (small) amount = _bound(amount, 0, type(uint128).max);
        bool valid = amount != 0 && amount <= type(uint128).max;
        if (valid) deal(address(token), buyer, amount);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.amount = amount;
        bytes memory sig = _signOffer(sellerKey, offer);

        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidAmount.selector);
        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);

        if (valid) {
            assertEq(escrow.getDeal(dealId).amount, amount);
            assertEq(escrow.totalLocked(address(token)), amount);
            assertEq(token.balanceOf(address(escrow)), amount);
        }
    }

    function testFuzz_setFeeBps_atMostFivePercent(uint16 newFeeBps) public {
        bool valid = newFeeBps <= RekberinTypes.MAX_FEE_BPS;
        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidFee.selector);
        vm.prank(admin);
        escrow.setFeeBps(newFeeBps);
        assertEq(escrow.feeBps(), valid ? newFeeBps : FEE_BPS);
    }

    function testFuzz_submitRuling_bpsMustBeAStep(uint256 seed) public {
        // A third of the runs pick one of the five allowed shares; the rest any uint16.
        uint16 buyerBps = seed % 3 == 0
            ? uint16(((seed >> 2) % 5) * RekberinTypes.WASIT_BPS_STEP)
            : uint16(_bound(seed >> 2, 0, type(uint16).max));
        bool valid = buyerBps <= RekberinTypes.BPS && buyerBps % RekberinTypes.WASIT_BPS_STEP == 0;
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, buyerBps, false);
        bytes memory sig = _signRuling(wasitKey, r);

        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
        escrow.submitRuling(r, sig);
        _assertState(dealId, valid ? IRekberinEscrow.State.Ruled : IRekberinEscrow.State.Disputed);
    }

    function testFuzz_resolveByPanel_bpsAtMostFull(uint16 buyerBps) public {
        bool valid = buyerBps <= RekberinTypes.BPS;
        bytes32 dealId = _toPanelReview();

        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
        vm.prank(panel);
        escrow.resolveByPanel(dealId, buyerBps, PANEL_RULING_HASH);
        _assertState(dealId, valid ? IRekberinEscrow.State.Resolved : IRekberinEscrow.State.PanelReview);
    }

    function testFuzz_settle_bpsAtMostFull(uint16 buyerBps) public {
        bool valid = buyerBps <= RekberinTypes.BPS;
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, buyerBps);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);

        if (!valid) vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
        escrow.settle(s, buyerSig, sellerSig);
        _assertState(dealId, valid ? IRekberinEscrow.State.Resolved : IRekberinEscrow.State.Funded);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _inBounds(uint32 window) internal pure returns (bool) {
        return window >= MIN_WINDOW && window <= MAX_WINDOW;
    }

    /// @dev A window near the lower edge, near the upper edge, anywhere in uint32, or inside the bounds.
    function _windowCase(uint256 seed) internal pure returns (uint32) {
        uint256 rest = seed >> 2;
        uint256 pick = seed % 4;
        uint256 value;
        if (pick == 0) value = _bound(rest, 0, uint256(MIN_WINDOW) + 1);
        else if (pick == 1) value = _bound(rest, uint256(MAX_WINDOW) - 1, uint256(MAX_WINDOW) + MIN_WINDOW);
        else if (pick == 2) value = _bound(rest, 0, type(uint32).max);
        else value = _bound(rest, MIN_WINDOW, MAX_WINDOW);
        return uint32(value);
    }
}
