// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice Fuzz: the split of docs/03 "Pembagian dana" is exact for any amount, share and fee, and every
///         payout path credits exactly that split.
contract SplitFuzzTest is BaseTest {
    function testFuzz_split_matchesFormula(uint256 amount, uint256 buyerBps, uint256 feeBps) public pure {
        amount = _bound(amount, 0, type(uint128).max);
        buyerBps = _bound(buyerBps, 0, RekberinTypes.BPS);
        feeBps = _bound(feeBps, 0, RekberinTypes.MAX_FEE_BPS);

        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) =
            RekberinTypes.split(amount, uint16(buyerBps), uint16(feeBps));

        assertEq(buyerAmount, amount * buyerBps / RekberinTypes.BPS, "buyer part is floored");
        assertEq(fee, (amount - buyerAmount) * feeBps / RekberinTypes.BPS, "fee is floored");
        assertEq(buyerAmount + sellerAmount + fee, amount, "INV-2: parts add up");
        assertLe(fee * RekberinTypes.BPS, (amount - buyerAmount) * RekberinTypes.MAX_FEE_BPS, "INV-4: fee cap");
    }

    function testFuzz_settle_creditsTheSplit(uint256 amount, uint256 buyerBps, uint256 feeBps) public {
        amount = _bound(amount, 1, type(uint128).max);
        buyerBps = _bound(buyerBps, 0, RekberinTypes.BPS);
        feeBps = _setFee(feeBps);

        bytes32 dealId = _fundAmount(amount);
        IRekberinEscrow.Settlement memory s = _settlement(dealId, uint16(buyerBps));
        escrow.settle(s, _signSettlement(buyerKey, s), _signSettlement(sellerKey, s));

        _assertCreditedSplit(amount, uint16(buyerBps), uint16(feeBps));
        _withdrawEverything();
    }

    function testFuzz_releaseAndRefund_creditTheSplit(uint256 amount, uint256 feeBps, bool viaRefund) public {
        amount = _bound(amount, 1, type(uint128).max);
        feeBps = _setFee(feeBps);

        bytes32 dealId = _fundAmount(amount);
        if (viaRefund) {
            vm.prank(seller);
            escrow.refund(dealId);
            _assertCreditedSplit(amount, RekberinTypes.BPS, uint16(feeBps));
        } else {
            vm.prank(buyer);
            escrow.release(dealId);
            _assertCreditedSplit(amount, 0, uint16(feeBps));
        }
        _withdrawEverything();
    }

    function testFuzz_panel_creditsTheSplit(uint256 amount, uint256 buyerBps, uint256 feeBps) public {
        amount = _bound(amount, 1, type(uint128).max);
        buyerBps = _bound(buyerBps, 0, RekberinTypes.BPS);
        feeBps = _setFee(feeBps);

        bytes32 dealId = _fundAmount(amount);
        _referToPanel(dealId);
        vm.prank(panel);
        escrow.resolveByPanel(dealId, uint16(buyerBps), PANEL_RULING_HASH);

        _assertCreditedSplit(amount, uint16(buyerBps), uint16(feeBps));
        _withdrawEverything();
    }

    function testFuzz_forceSplit_creditsHalf(uint256 amount, uint256 feeBps) public {
        amount = _bound(amount, 1, type(uint128).max);
        feeBps = _setFee(feeBps);

        bytes32 dealId = _fundAmount(amount);
        _referToPanel(dealId);
        vm.warp(block.timestamp + PANEL_TIMEOUT);
        escrow.forceSplit(dealId);

        _assertCreditedSplit(amount, RekberinTypes.FALLBACK_BUYER_BPS, uint16(feeBps));
        _withdrawEverything();
    }

    function testFuzz_wasitRuling_creditsTheSplit(uint256 amount, uint256 step, uint256 feeBps) public {
        amount = _bound(amount, 1, type(uint128).max);
        uint16 buyerBps = uint16(_bound(step, 0, 4) * RekberinTypes.WASIT_BPS_STEP);
        feeBps = _setFee(feeBps);

        bytes32 dealId = _fundAmount(amount);
        _shipAndDispute(dealId);
        IRekberinEscrow.Ruling memory r = _ruling(dealId, buyerBps, false);
        escrow.submitRuling(r, _signRuling(wasitKey, r));
        vm.warp(block.timestamp + APPEAL_WINDOW);
        escrow.finalizeRuling(dealId);

        _assertCreditedSplit(amount, buyerBps, uint16(feeBps));
        _withdrawEverything();
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _setFee(uint256 feeBps) internal returns (uint256) {
        feeBps = _bound(feeBps, 0, RekberinTypes.MAX_FEE_BPS);
        vm.prank(admin);
        escrow.setFeeBps(uint16(feeBps));
        return feeBps;
    }

    function _fundAmount(uint256 amount) internal returns (bytes32 dealId) {
        deal(address(token), buyer, amount);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.amount = amount;
        dealId = _fundOffer(offer);
    }

    function _shipAndDispute(bytes32 dealId) internal {
        vm.prank(seller);
        escrow.markShipped(dealId, TRACKING_HASH);
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        escrow.submitDeliveryAttestation(a, _signAttestation(oracleKey, a));
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);
    }

    function _referToPanel(bytes32 dealId) internal {
        _shipAndDispute(dealId);
        IRekberinEscrow.Ruling memory r = _ruling(dealId, 0, true);
        escrow.submitRuling(r, _signRuling(wasitKey, r));
    }

    /// @dev The only deal of the test was settled: everything it held is now claimable, split per the formula.
    function _assertCreditedSplit(uint256 amount, uint16 buyerBps, uint16 feeBps) internal view {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(amount, buyerBps, feeBps);
        assertEq(_claimable(buyer), buyerAmount, "buyer credit");
        assertEq(_claimable(seller), sellerAmount, "seller credit");
        assertEq(_claimable(treasury), fee, "treasury credit");
        assertEq(escrow.totalLocked(address(token)), 0, "nothing stays locked");
        assertEq(escrow.totalClaimable(address(token)), amount, "everything is claimable");
        assertEq(token.balanceOf(address(escrow)), amount, "escrow holds the amount");
    }

    function _withdrawEverything() internal {
        address[3] memory accounts = [buyer, seller, treasury];
        for (uint256 i = 0; i < accounts.length; i++) {
            uint256 owed = _claimable(accounts[i]);
            if (owed == 0) continue;
            uint256 balanceBefore = token.balanceOf(accounts[i]);
            vm.prank(accounts[i]);
            assertEq(escrow.withdraw(address(token)), owed);
            assertEq(token.balanceOf(accounts[i]) - balanceBefore, owed);
        }
        assertEq(escrow.totalClaimable(address(token)), 0, "nothing left to claim");
        assertEq(token.balanceOf(address(escrow)), 0, "escrow is empty");
    }
}
