// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice Fuzz: signed messages with random deadlines are valid up to and including the deadline
///         second, and only signatures by the right key (or role holder) are accepted.
contract SignatureFuzzTest is BaseTest {
    /*//////////////////////////////////////////////////////////////
                           RANDOM DEADLINES
    //////////////////////////////////////////////////////////////*/

    function testFuzz_offer_validThroughExpiry(uint256 lifetime, uint256 seed) public {
        lifetime = _bound(lifetime, 0, 365 days);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.expiry = uint64(block.timestamp + lifetime);
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.warp(block.timestamp + _wait(lifetime, seed));

        bool valid = block.timestamp <= offer.expiry;
        if (!valid) vm.expectRevert(IRekberinEscrow.OfferExpired.selector);
        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);
        if (valid) _assertState(dealId, IRekberinEscrow.State.Funded);
    }

    function testFuzz_attestation_validThroughDeadline(uint256 lifetime, uint256 seed, bool delivered) public {
        lifetime = _bound(lifetime, 0, 365 days);
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a =
            _attestation(dealId, delivered ? RekberinTypes.DELIVERY_DELIVERED : RekberinTypes.DELIVERY_INVALID);
        a.deadline = uint64(block.timestamp + lifetime);
        bytes memory sig = _signAttestation(oracleKey, a);
        vm.warp(block.timestamp + _wait(lifetime, seed));

        bool valid = block.timestamp <= a.deadline;
        if (!valid) vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.submitDeliveryAttestation(a, sig);
        if (valid) {
            _assertState(dealId, delivered ? IRekberinEscrow.State.Delivered : IRekberinEscrow.State.Disputed);
        }
    }

    function testFuzz_ruling_validThroughDeadline(uint256 lifetime, uint256 seed, bool escalate) public {
        lifetime = _bound(lifetime, 0, 365 days);
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, RekberinTypes.FALLBACK_BUYER_BPS, escalate);
        r.deadline = uint64(block.timestamp + lifetime);
        bytes memory sig = _signRuling(wasitKey, r);
        vm.warp(block.timestamp + _wait(lifetime, seed));

        bool valid = block.timestamp <= r.deadline;
        if (!valid) vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.submitRuling(r, sig);
        if (valid) _assertState(dealId, escalate ? IRekberinEscrow.State.PanelReview : IRekberinEscrow.State.Ruled);
    }

    function testFuzz_settlement_validThroughDeadline(uint256 lifetime, uint256 seed, uint256 buyerBps) public {
        lifetime = _bound(lifetime, 0, 365 days);
        buyerBps = _bound(buyerBps, 0, RekberinTypes.BPS);
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, uint16(buyerBps));
        s.deadline = uint64(block.timestamp + lifetime);
        bytes memory buyerSig = _signSettlement(buyerKey, s);
        bytes memory sellerSig = _signSettlement(sellerKey, s);
        vm.warp(block.timestamp + _wait(lifetime, seed));

        bool valid = block.timestamp <= s.deadline;
        if (!valid) vm.expectRevert(IRekberinEscrow.SignatureExpired.selector);
        escrow.settle(s, buyerSig, sellerSig);
        if (valid) _assertState(dealId, IRekberinEscrow.State.Resolved);
    }

    /*//////////////////////////////////////////////////////////////
                              RANDOM SIGNERS
    //////////////////////////////////////////////////////////////*/

    function testFuzz_offer_bindsToTheSigningSeller(uint256 key, uint256 otherKey) public {
        key = _bound(key, 1, SECP256K1_N - 1);
        otherKey = _bound(otherKey, 1, SECP256K1_N - 1);
        vm.assume(key != otherKey);
        address randomSeller = vm.addr(key);
        vm.assume(randomSeller != buyer && randomSeller.code.length == 0);

        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.seller = randomSeller;

        bytes memory wrongSig = _signOffer(otherKey, offer);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, wrongSig);

        bytes memory sig = _signOffer(key, offer);
        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);
        assertEq(dealId, RekberinTypes.dealId(randomSeller, offer.dealRef));
        assertEq(escrow.getDeal(dealId).seller, randomSeller);
    }

    function testFuzz_attestation_acceptedOnlyFromOracleRole(uint256 key) public {
        key = _bound(key, 1, SECP256K1_N - 1);
        vm.assume(key != oracleKey);
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _signAttestation(key, a);

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(a, sig);

        bytes32 oracleRole = escrow.ORACLE_ROLE();
        vm.prank(admin);
        escrow.grantRole(oracleRole, vm.addr(key));
        escrow.submitDeliveryAttestation(a, sig);
        _assertState(dealId, IRekberinEscrow.State.Delivered);
    }

    function testFuzz_ruling_acceptedOnlyFromWasitRole(uint256 key) public {
        key = _bound(key, 1, SECP256K1_N - 1);
        vm.assume(key != wasitKey);
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, RekberinTypes.BPS, false);
        bytes memory sig = _signRuling(key, r);

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitRuling(r, sig);

        bytes32 wasitRole = escrow.WASIT_ROLE();
        vm.prank(admin);
        escrow.grantRole(wasitRole, vm.addr(key));
        escrow.submitRuling(r, sig);
        _assertState(dealId, IRekberinEscrow.State.Ruled);
    }

    function testFuzz_settlement_needsBothParties(uint256 key, bool replaceBuyer) public {
        key = _bound(key, 1, SECP256K1_N - 1);
        vm.assume(key != buyerKey && key != sellerKey);
        bytes32 dealId = _fund();
        IRekberinEscrow.Settlement memory s = _settlement(dealId, RekberinTypes.FALLBACK_BUYER_BPS);

        bytes memory buyerSig = _signSettlement(replaceBuyer ? key : buyerKey, s);
        bytes memory sellerSig = _signSettlement(replaceBuyer ? sellerKey : key, s);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.settle(s, buyerSig, sellerSig);
    }

    function testFuzz_garbageSignaturesAreRejected(bytes calldata garbage) public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(a, garbage);

        IRekberinEscrow.Offer memory offer = _newOffer();
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, garbage);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Seconds to wait after signing: within two seconds of the deadline for half the runs.
    function _wait(uint256 lifetime, uint256 seed) internal pure returns (uint256) {
        if (seed % 2 == 0) {
            uint256 nudged = lifetime + (seed >> 1) % 5;
            return nudged < 2 ? 0 : nudged - 2;
        }
        return _bound(seed >> 1, 0, lifetime * 2 + 2);
    }
}
