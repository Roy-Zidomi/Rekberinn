// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

import {RekberinEscrow} from "../../src/RekberinEscrow.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";
import {ERC1271Wallet} from "../mocks/ERC1271Wallet.sol";

/// @notice Every way to Resolved: submitRuling + finalizeRuling (Wasit), resolveByPanel (panel),
///         forceSplit (fallback) and settle (both parties).
contract EscrowResolutionTest is BaseTest {
    /*//////////////////////////////////////////////////////////////
                              SUBMIT RULING
    //////////////////////////////////////////////////////////////*/

    function test_submitRuling_recordsEachAllowedShare() public {
        uint16[5] memory shares = [0, 2500, 5000, 7500, 10_000];
        for (uint256 i = 0; i < shares.length; i++) {
            bytes32 dealId = _toDisputed();
            IRekberinEscrow.Ruling memory r = _ruling(dealId, shares[i], false);
            bytes memory sig = _signRuling(wasitKey, r);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.RulingSubmitted(dealId, shares[i], RULING_HASH);
            vm.prank(stranger);
            escrow.submitRuling(r, sig);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Ruled));
            assertEq(d.buyerBps, shares[i]);
            assertEq(d.ruledAt, uint64(block.timestamp));
            assertEq(d.rulingHash, RULING_HASH);
        }
    }

    function test_submitRuling_escalateRefersToPanel() public {
        uint16[2] memory ignored = [1234, type(uint16).max];
        for (uint256 i = 0; i < ignored.length; i++) {
            bytes32 dealId = _toDisputed();
            IRekberinEscrow.Ruling memory r = _ruling(dealId, ignored[i], true);
            bytes memory sig = _signRuling(wasitKey, r);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.PanelReviewStarted(dealId, wasit, IRekberinEscrow.ReviewReason.WasitReferral);
            vm.prank(relayer);
            escrow.submitRuling(r, sig);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.PanelReview));
            assertEq(d.panelAt, uint64(block.timestamp));
            assertEq(d.rulingHash, RULING_HASH, "referral reasons stay auditable");
            assertEq(d.buyerBps, 0);
            assertEq(d.ruledAt, 0);
        }
    }

    function test_submitRuling_revertsOnShareOutsideTheFiveSteps() public {
        uint16[6] memory bad = [1, 2499, 2501, 9999, 10_001, 12_500];
        for (uint256 i = 0; i < bad.length; i++) {
            bytes32 dealId = _toDisputed();
            IRekberinEscrow.Ruling memory r = _ruling(dealId, bad[i], false);
            bytes memory sig = _signRuling(wasitKey, r);
            vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
            escrow.submitRuling(r, sig);
        }
    }

    function test_submitRuling_revertsOutsideDisputed() public {
        IRekberinEscrow.State[5] memory states = [
            IRekberinEscrow.State.Funded,
            IRekberinEscrow.State.Shipped,
            IRekberinEscrow.State.Delivered,
            IRekberinEscrow.State.Ruled,
            IRekberinEscrow.State.PanelReview
        ];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            IRekberinEscrow.Ruling memory r = _ruling(dealId, 5000, false);
            bytes memory sig = _signRuling(wasitKey, r);
            vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i]));
            escrow.submitRuling(r, sig);
        }
    }

    function test_submitRuling_deadlineIsInclusive() public {
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, 5000, false);
        bytes memory sig = _signRuling(wasitKey, r);

        vm.warp(uint256(r.deadline) + 1);
        vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.submitRuling(r, sig);

        vm.warp(r.deadline);
        escrow.submitRuling(r, sig);
        _assertState(dealId, IRekberinEscrow.State.Ruled);
    }

    function test_submitRuling_revertsOnBadSignatures() public {
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, 5000, false);

        uint256[3] memory keys = [oracleKey, buyerKey, sellerKey];
        for (uint256 i = 0; i < keys.length; i++) {
            bytes memory wrongSigner = _signRuling(keys[i], r);
            vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
            escrow.submitRuling(r, wrongSigner);
        }

        bytes memory sig = _signRuling(wasitKey, r);
        IRekberinEscrow.Ruling memory changed = _ruling(dealId, 7500, false);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitRuling(changed, sig);

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitRuling(r, hex"");

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitRuling(r, _highS(sig));

        RekberinEscrow other = _deployOtherEscrow();
        bytes memory otherDomain = _sign(wasitKey, other.hashRuling(r));
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitRuling(r, otherDomain);
    }

    function test_submitRuling_checksBpsBeforeDeadlineAndSignature() public {
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, 3000, false);
        vm.warp(uint256(r.deadline) + 1);
        vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
        escrow.submitRuling(r, hex"");

        r.buyerBps = 5000;
        vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.submitRuling(r, hex"");
    }

    /*//////////////////////////////////////////////////////////////
                              FINALIZE RULING
    //////////////////////////////////////////////////////////////*/

    function test_finalizeRuling_resolvesAtAppealDeadline() public {
        bytes32 dealId = _toRuled(7500);
        vm.warp(escrow.getDeal(dealId).ruledAt + APPEAL_WINDOW);
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 7500, FEE_BPS);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DealResolved(
            dealId, IRekberinEscrow.Resolution.Wasit, 7500, buyerAmount, sellerAmount, fee, RULING_HASH
        );
        vm.prank(stranger);
        escrow.finalizeRuling(dealId);

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Resolved));
        assertEq(d.buyerBps, 7500);
        assertEq(d.rulingHash, RULING_HASH);
        assertEq(_claimable(buyer), buyerAmount);
        assertEq(_claimable(seller), sellerAmount);
        assertEq(_claimable(treasury), fee);
        _assertSolvent();
    }

    /// @dev The worked example of docs/03 "Pembagian dana": Rp1.000.000, 25% to the buyer, 1% fee.
    function test_finalizeRuling_matchesDocumentedExample() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.amount = 100_000_000;
        bytes32 dealId = _fundOffer(offer);
        vm.prank(seller);
        escrow.markShipped(dealId, keccak256("example parcel"));
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        escrow.submitDeliveryAttestation(a, _signAttestation(oracleKey, a));
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);
        IRekberinEscrow.Ruling memory r = _ruling(dealId, 2500, false);
        escrow.submitRuling(r, _signRuling(wasitKey, r));
        vm.warp(block.timestamp + APPEAL_WINDOW);
        escrow.finalizeRuling(dealId);

        assertEq(_claimable(buyer), 25_000_000);
        assertEq(_claimable(treasury), 750_000);
        assertEq(_claimable(seller), 74_250_000);
    }

    function test_finalizeRuling_revertsBeforeAppealDeadline() public {
        bytes32 dealId = _toRuled(5000);
        uint64 availableAt = escrow.getDeal(dealId).ruledAt + APPEAL_WINDOW;
        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, availableAt));
        escrow.finalizeRuling(dealId);
    }

    function test_finalizeRuling_revertsOutsideRuled() public {
        IRekberinEscrow.State[2] memory states = [IRekberinEscrow.State.Disputed, IRekberinEscrow.State.PanelReview];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            vm.warp(block.timestamp + 30 days);
            vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i]));
            escrow.finalizeRuling(dealId);
        }
    }

    /*//////////////////////////////////////////////////////////////
                             RESOLVE BY PANEL
    //////////////////////////////////////////////////////////////*/

    function test_resolveByPanel_anyShareUpToFull() public {
        uint16[4] memory shares = [0, 3333, 9999, 10_000];
        for (uint256 i = 0; i < shares.length; i++) {
            bytes32 dealId = _toPanelReview();
            (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, shares[i], FEE_BPS);
            uint256 buyerBefore = _claimable(buyer);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.DealResolved(
                dealId, IRekberinEscrow.Resolution.Panel, shares[i], buyerAmount, sellerAmount, fee, PANEL_RULING_HASH
            );
            vm.prank(panel);
            escrow.resolveByPanel(dealId, shares[i], PANEL_RULING_HASH);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Resolved));
            assertEq(d.buyerBps, shares[i]);
            assertEq(d.rulingHash, PANEL_RULING_HASH);
            assertEq(_claimable(buyer) - buyerBefore, buyerAmount);
        }
        _assertSolvent();
    }

    function test_resolveByPanel_revertsAboveFullShare() public {
        bytes32 dealId = _toPanelReview();
        vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
        vm.prank(panel);
        escrow.resolveByPanel(dealId, 10_001, PANEL_RULING_HASH);
    }

    function test_resolveByPanel_revertsForNonPanel() public {
        bytes32 dealId = _toPanelReview();
        bytes32 panelRole = escrow.PANEL_ROLE();
        address[5] memory callers = [buyer, seller, stranger, wasit, admin];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, callers[i], panelRole)
            );
            vm.prank(callers[i]);
            escrow.resolveByPanel(dealId, 5000, PANEL_RULING_HASH);
        }
    }

    function test_resolveByPanel_checksStateBeforeRole() public {
        bytes32 dealId = _toDisputed();
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Disputed));
        vm.prank(stranger);
        escrow.resolveByPanel(dealId, 5000, PANEL_RULING_HASH);

        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Disputed));
        vm.prank(panel);
        escrow.resolveByPanel(dealId, 5000, PANEL_RULING_HASH);
    }

    /*//////////////////////////////////////////////////////////////
                               FORCE SPLIT
    //////////////////////////////////////////////////////////////*/

    function test_forceSplit_afterEachWayIntoPanelReview() public {
        // Odd amount: buyer and fee are floored, the seller receives the remainder.
        uint256 amount = 650_000_001;
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) =
            RekberinTypes.split(amount, RekberinTypes.FALLBACK_BUYER_BPS, FEE_BPS);
        assertEq(buyerAmount + sellerAmount + fee, amount);

        for (uint256 route = 0; route < 3; route++) {
            bytes32 dealId = _panelReviewVia(route, amount);
            vm.warp(escrow.getDeal(dealId).panelAt + PANEL_TIMEOUT);
            uint256 buyerBefore = _claimable(buyer);
            uint256 sellerBefore = _claimable(seller);
            uint256 treasuryBefore = _claimable(treasury);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.DealResolved(
                dealId, IRekberinEscrow.Resolution.Fallback, 5000, buyerAmount, sellerAmount, fee, bytes32(0)
            );
            vm.prank(stranger);
            escrow.forceSplit(dealId);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Resolved));
            assertEq(d.buyerBps, RekberinTypes.FALLBACK_BUYER_BPS);
            assertEq(d.rulingHash, bytes32(0));
            assertEq(_claimable(buyer) - buyerBefore, buyerAmount);
            assertEq(_claimable(seller) - sellerBefore, sellerAmount);
            assertEq(_claimable(treasury) - treasuryBefore, fee);
        }
        _assertSolvent();
    }

    function test_forceSplit_revertsBeforePanelTimeout() public {
        bytes32 dealId = _toPanelReview();
        uint64 availableAt = escrow.getDeal(dealId).panelAt + PANEL_TIMEOUT;
        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TooEarly.selector, availableAt));
        escrow.forceSplit(dealId);
    }

    function test_forceSplit_revertsOutsidePanelReview() public {
        IRekberinEscrow.State[2] memory states = [IRekberinEscrow.State.Disputed, IRekberinEscrow.State.Ruled];
        for (uint256 i = 0; i < states.length; i++) {
            bytes32 dealId = _toState(states[i]);
            vm.warp(block.timestamp + 30 days);
            vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, states[i]));
            escrow.forceSplit(dealId);
        }
    }

    /// @dev route 0: appeal, 1: escalate after the ruling timeout, 2: Wasit referral.
    function _panelReviewVia(uint256 route, uint256 amount) internal returns (bytes32 dealId) {
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.amount = amount;
        dealId = _fundOffer(offer);
        vm.prank(seller);
        escrow.markShipped(dealId, keccak256(abi.encode("route", route)));
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        escrow.submitDeliveryAttestation(a, _signAttestation(oracleKey, a));
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);

        if (route == 0) {
            IRekberinEscrow.Ruling memory r = _ruling(dealId, 0, false);
            escrow.submitRuling(r, _signRuling(wasitKey, r));
            vm.prank(buyer);
            escrow.appeal(dealId);
        } else if (route == 1) {
            vm.warp(block.timestamp + RULING_TIMEOUT);
            vm.prank(seller);
            escrow.escalate(dealId);
        } else {
            IRekberinEscrow.Ruling memory r = _ruling(dealId, 0, true);
            escrow.submitRuling(r, _signRuling(wasitKey, r));
        }
        _assertState(dealId, IRekberinEscrow.State.PanelReview);
    }

    /*//////////////////////////////////////////////////////////////
                                  SETTLE
    //////////////////////////////////////////////////////////////*/

    function test_settle_fromEveryActiveState() public {
        IRekberinEscrow.State[6] memory states = _activeStates();
        uint16[3] memory shares = [0, 3333, 10_000];
        for (uint256 i = 0; i < states.length; i++) {
            uint16 bps = shares[i % shares.length];
            bytes32 dealId = _toState(states[i]);
            (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, bps, FEE_BPS);
            IRekberinEscrow.Settlement memory s = _settlement(dealId, bps);
            bytes memory buyerSig = _signSettlement(buyerKey, s);
            bytes memory sellerSig = _signSettlement(sellerKey, s);

            vm.expectEmit(address(escrow));
            emit IRekberinEscrow.DealResolved(
                dealId, IRekberinEscrow.Resolution.Settlement, bps, buyerAmount, sellerAmount, fee, bytes32(0)
            );
            vm.prank(stranger);
            escrow.settle(s, buyerSig, sellerSig);

            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Resolved));
            assertEq(d.buyerBps, bps);
            assertEq(d.rulingHash, bytes32(0));
        }
        _assertSolvent();
    }

    function test_settle_fullRefundChargesNoFee() public {
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, RekberinTypes.BPS);
        escrow.settle(s, _signSettlement(buyerKey, s), _signSettlement(sellerKey, s));
        assertEq(_claimable(buyer), AMOUNT);
        assertEq(_claimable(treasury), 0);
        assertEq(_claimable(seller), 0);
    }

    function test_settle_revertsAboveFullShare() public {
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, 10_001);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);
        vm.expectRevert(IRekberinEscrow.InvalidBps.selector);
        escrow.settle(s, buyerSig, sellerSig);
    }

    function test_settle_deadlineIsInclusive() public {
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, 5000);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);

        vm.warp(uint256(s.deadline) + 1);
        vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.settle(s, buyerSig, sellerSig);

        vm.warp(s.deadline);
        escrow.settle(s, buyerSig, sellerSig);
        _assertState(dealId, IRekberinEscrow.State.Resolved);
    }

    function test_settle_revertsOnBadSignatures() public {
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, 5000);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);
        bytes memory strangerSig = _signSettlement(uint256(keccak256("stranger key")), s);

        bytes[2][5] memory pairs = [
            [bytes(""), sellerSig],
            [buyerSig, bytes("")],
            [sellerSig, buyerSig],
            [strangerSig, sellerSig],
            [buyerSig, strangerSig]
        ];
        for (uint256 i = 0; i < pairs.length; i++) {
            vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
            escrow.settle(s, pairs[i][0], pairs[i][1]);
        }

        IRekberinEscrow.Settlement memory changed = _settlement(dealId, 5001);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.settle(changed, buyerSig, sellerSig);

        // Signatures for one deal cannot settle another deal between the same parties.
        bytes32 otherDeal = _fund();
        IRekberinEscrow.Settlement memory forOther = _settlement(otherDeal, 5000);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.settle(forOther, buyerSig, sellerSig);
    }

    function test_settle_revertsOnUnknownOrFinalDeal() public {
        IRekberinEscrow.Settlement memory s = _settlement(keccak256("unknown"), 5000);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.None));
        escrow.settle(s, hex"", hex"");

        bytes32 dealId = _fund();
        s = _settlement(dealId, 5000);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);
        escrow.settle(s, buyerSig, sellerSig);

        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.InvalidState.selector, IRekberinEscrow.State.Resolved));
        escrow.settle(s, buyerSig, sellerSig);
    }

    function test_settle_acceptsErc1271Seller() public {
        ERC1271Wallet wallet = new ERC1271Wallet(seller);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.seller = address(wallet);
        bytes32 dealId = _fundOffer(offer);

        IRekberinEscrow.Settlement memory s = _settlement(dealId, 2500);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory wrongOwner = _signSettlement(oracleKey, s);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.settle(s, buyerSig, wrongOwner);

        escrow.settle(s, buyerSig, _signSettlement(sellerKey, s));
        (, uint256 sellerAmount,) = RekberinTypes.split(AMOUNT, 2500, FEE_BPS);
        assertEq(escrow.claimable(address(token), address(wallet)), sellerAmount);
    }
}
