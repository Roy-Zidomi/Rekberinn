// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {MockIDR} from "../../src/MockIDR.sol";
import {RekberinEscrow} from "../../src/RekberinEscrow.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";
import {ERC1271Wallet} from "../mocks/ERC1271Wallet.sol";
import {FeeOnTransferToken} from "../mocks/FeeOnTransferToken.sol";
import {ReentrantToken} from "../mocks/ReentrantToken.sol";

/// @notice fund(): the only way into the state machine.
contract EscrowFundTest is BaseTest {
    /*//////////////////////////////////////////////////////////////
                                 SUCCESS
    //////////////////////////////////////////////////////////////*/

    function test_fund_storesDealAndLocksFunds() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        bytes32 expectedId = keccak256(abi.encode(seller, offer.dealRef));
        uint256 buyerBefore = token.balanceOf(buyer);

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DealFunded(
            expectedId, offer.dealRef, buyer, seller, address(token), AMOUNT, TERMS_HASH, FEE_BPS
        );
        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);

        assertEq(dealId, expectedId);
        assertEq(dealId, escrow.computeDealId(seller, offer.dealRef));

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(d.buyer, buyer);
        assertEq(d.fundedAt, uint64(block.timestamp));
        assertEq(d.feeBps, FEE_BPS);
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.Funded));
        assertEq(d.seller, seller);
        assertEq(d.shippedAt, 0);
        assertEq(d.buyerBps, 0);
        assertEq(d.token, address(token));
        assertEq(d.deliveredAt, 0);
        assertEq(d.amount, AMOUNT);
        assertEq(d.disputedAt, 0);
        assertEq(d.ruledAt, 0);
        assertEq(d.panelAt, 0);
        assertEq(d.shipWindow, SHIP_WINDOW);
        assertEq(d.deliveryWindow, DELIVERY_WINDOW);
        assertEq(d.inspectionWindow, INSPECTION_WINDOW);
        assertEq(d.rulingTimeout, RULING_TIMEOUT);
        assertEq(d.appealWindow, APPEAL_WINDOW);
        assertEq(d.panelTimeout, PANEL_TIMEOUT);
        assertEq(d.termsHash, TERMS_HASH);
        assertEq(d.trackingHash, bytes32(0));
        assertEq(d.rulingHash, bytes32(0));

        assertEq(token.balanceOf(buyer), buyerBefore - AMOUNT);
        assertEq(token.balanceOf(address(escrow)), AMOUNT);
        assertEq(escrow.totalLocked(address(token)), AMOUNT);
        assertEq(escrow.totalClaimable(address(token)), 0);
        _assertSolvent();
    }

    function test_fund_privateOfferByNamedBuyer() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.buyer = buyer;
        bytes32 dealId = _fundOffer(offer);
        assertEq(escrow.getDeal(dealId).buyer, buyer);
    }

    /// @dev An open offer can be funded by anyone, who then becomes the buyer.
    function test_fund_openOfferByAnyBuyer() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        deal(address(token), stranger, AMOUNT);
        vm.startPrank(stranger);
        token.approve(address(escrow), AMOUNT);
        bytes32 dealId = escrow.fund(offer, sig);
        vm.stopPrank();
        assertEq(escrow.getDeal(dealId).buyer, stranger);
    }

    function test_fund_acceptsWindowBoundsAndMaxAmount() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.shipWindow = MIN_WINDOW;
        offer.deliveryWindow = MAX_WINDOW;
        offer.inspectionWindow = MIN_WINDOW;
        offer.amount = type(uint128).max;
        deal(address(token), buyer, type(uint128).max);
        bytes32 dealId = _fundOffer(offer);
        assertEq(escrow.getDeal(dealId).amount, type(uint128).max);
        assertEq(escrow.totalLocked(address(token)), type(uint128).max);
    }

    function test_fund_acceptsAtExactExpiry() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.warp(offer.expiry);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    function test_fund_revertsWhenDealAlreadyExists() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.prank(buyer);
        escrow.fund(offer, sig);

        vm.expectRevert(IRekberinEscrow.DealAlreadyExists.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);

        // Also for another buyer: one offer funds at most one deal.
        deal(address(token), stranger, AMOUNT);
        vm.prank(stranger);
        token.approve(address(escrow), AMOUNT);
        vm.expectRevert(IRekberinEscrow.DealAlreadyExists.selector);
        vm.prank(stranger);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsAfterExpiry() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.warp(uint256(offer.expiry) + 1);
        vm.expectRevert(IRekberinEscrow.OfferExpired.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsWhenPrivateOfferFundedBySomeoneElse() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.buyer = makeAddr("namedBuyer");
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.expectRevert(IRekberinEscrow.OfferNotForCaller.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsOnSelfDeal() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.expectRevert(IRekberinEscrow.SelfDeal.selector);
        vm.prank(seller);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsForTokenNotAllowed() public {
        MockIDR other = new MockIDR();
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.token = address(other);
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TokenNotAllowed.selector, address(other)));
        vm.prank(buyer);
        escrow.fund(offer, sig);

        // A token that is disallowed again cannot fund new deals.
        vm.prank(admin);
        escrow.setTokenAllowed(address(token), false);
        IRekberinEscrow.Offer memory offer2 = _newOffer();
        bytes memory sig2 = _signOffer(sellerKey, offer2);
        vm.expectRevert(abi.encodeWithSelector(IRekberinEscrow.TokenNotAllowed.selector, address(token)));
        vm.prank(buyer);
        escrow.fund(offer2, sig2);
    }

    function test_fund_revertsOnInvalidAmount() public {
        uint256[2] memory amounts = [uint256(0), uint256(type(uint128).max) + 1];
        for (uint256 i = 0; i < amounts.length; i++) {
            IRekberinEscrow.Offer memory offer = _newOffer();
            offer.amount = amounts[i];
            bytes memory sig = _signOffer(sellerKey, offer);
            vm.expectRevert(IRekberinEscrow.InvalidAmount.selector);
            vm.prank(buyer);
            escrow.fund(offer, sig);
        }
    }

    function test_fund_revertsOnWindowOutOfBounds() public {
        uint32[2] memory bad = [MIN_WINDOW - 1, MAX_WINDOW + 1];
        for (uint256 which = 0; which < 3; which++) {
            for (uint256 i = 0; i < bad.length; i++) {
                IRekberinEscrow.Offer memory offer = _newOffer();
                if (which == 0) offer.shipWindow = bad[i];
                else if (which == 1) offer.deliveryWindow = bad[i];
                else offer.inspectionWindow = bad[i];
                bytes memory sig = _signOffer(sellerKey, offer);
                vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
                vm.prank(buyer);
                escrow.fund(offer, sig);
            }
        }
    }

    function test_fund_revertsOnSignatureByAnotherKey() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(buyerKey, offer);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsWhenOfferChangedAfterSigning() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        offer.amount = AMOUNT - 1;
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);

        offer.amount = AMOUNT;
        offer.termsHash = keccak256("other terms");
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsOnMalformedSignature() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, hex"1234");

        bytes memory sig = _signOffer(sellerKey, offer);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, _highS(sig));
    }

    function test_fund_revertsOnSignatureForAnotherDeployment() public {
        RekberinEscrow other = _deployOtherEscrow();
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _sign(sellerKey, other.hashOffer(offer));
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    function test_fund_revertsWithoutAllowanceOrBalance() public {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.prank(buyer);
        token.approve(address(escrow), AMOUNT - 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector, address(escrow), AMOUNT - 1, AMOUNT
            )
        );
        vm.prank(buyer);
        escrow.fund(offer, sig);

        address poor = makeAddr("poor");
        vm.prank(poor);
        token.approve(address(escrow), AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, poor, 0, AMOUNT));
        vm.prank(poor);
        escrow.fund(offer, sig);
    }

    /// @dev Walks the checks in order: each step fixes one violation and exposes the next error.
    function test_fund_checksInDocumentedOrder() public {
        IRekberinEscrow.Offer memory funded = _newOffer();
        _fundOffer(funded);

        IRekberinEscrow.Offer memory o = funded;
        o.expiry = uint64(block.timestamp - 1);
        o.buyer = stranger;
        o.token = address(0xdead);
        o.amount = 0;
        o.shipWindow = 0;
        bytes memory badSig = hex"00";

        _expectFundRevert(o, badSig, seller, abi.encodeWithSelector(IRekberinEscrow.DealAlreadyExists.selector));
        o.dealRef = keccak256("fresh ref");
        _expectFundRevert(o, badSig, seller, abi.encodeWithSelector(IRekberinEscrow.OfferExpired.selector));
        o.expiry = uint64(block.timestamp + 1 days);
        _expectFundRevert(o, badSig, seller, abi.encodeWithSelector(IRekberinEscrow.OfferNotForCaller.selector));
        o.buyer = address(0);
        _expectFundRevert(o, badSig, seller, abi.encodeWithSelector(IRekberinEscrow.SelfDeal.selector));
        _expectFundRevert(
            o, badSig, buyer, abi.encodeWithSelector(IRekberinEscrow.TokenNotAllowed.selector, address(0xdead))
        );
        o.token = address(token);
        _expectFundRevert(o, badSig, buyer, abi.encodeWithSelector(IRekberinEscrow.InvalidAmount.selector));
        o.amount = AMOUNT;
        _expectFundRevert(o, badSig, buyer, abi.encodeWithSelector(IRekberinEscrow.InvalidWindow.selector));
        o.shipWindow = SHIP_WINDOW;
        _expectFundRevert(o, badSig, buyer, abi.encodeWithSelector(IRekberinEscrow.InvalidSignature.selector));

        bytes memory sig = _signOffer(sellerKey, o);
        vm.prank(buyer);
        escrow.fund(o, sig);
    }

    /*//////////////////////////////////////////////////////////////
                              TOKEN QUIRKS
    //////////////////////////////////////////////////////////////*/

    function test_fund_rejectsFeeOnTransferToken() public {
        FeeOnTransferToken fot = new FeeOnTransferToken();
        vm.prank(admin);
        escrow.setTokenAllowed(address(fot), true);
        fot.mint(buyer, AMOUNT);
        vm.prank(buyer);
        fot.approve(address(escrow), AMOUNT);

        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.token = address(fot);
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.expectRevert(IRekberinEscrow.TransferAmountMismatch.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    function test_fund_cannotBeReentered() public {
        ReentrantToken rt = new ReentrantToken();
        vm.prank(admin);
        escrow.setTokenAllowed(address(rt), true);
        rt.mint(buyer, 2 * AMOUNT);
        vm.prank(buyer);
        rt.approve(address(escrow), type(uint256).max);

        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.token = address(rt);
        bytes memory sig = _signOffer(sellerKey, offer);

        rt.arm(address(escrow), abi.encodeCall(escrow.withdraw, (address(rt))));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);

        rt.disarm();
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    /*//////////////////////////////////////////////////////////////
                         SMART ACCOUNTS (ERC-1271)
    //////////////////////////////////////////////////////////////*/

    function test_fund_acceptsErc1271Seller() public {
        ERC1271Wallet wallet = new ERC1271Wallet(seller);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.seller = address(wallet);
        bytes32 dealId = _fundOffer(offer);
        assertEq(escrow.getDeal(dealId).seller, address(wallet));
        assertEq(dealId, keccak256(abi.encode(address(wallet), offer.dealRef)));
    }

    function test_fund_rejectsErc1271SellerSignedByAnotherKey() public {
        ERC1271Wallet wallet = new ERC1271Wallet(seller);
        IRekberinEscrow.Offer memory offer = _newOffer();
        offer.seller = address(wallet);
        bytes memory sig = _signOffer(oracleKey, offer);
        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);
    }

    /*//////////////////////////////////////////////////////////////
                                SNAPSHOTS
    //////////////////////////////////////////////////////////////*/

    /// @dev Fee and dispute windows are copied at funding; later admin changes do not apply.
    function test_fund_snapshotsFeeAndDisputeWindows() public {
        bytes32 dealId = _fund();

        vm.startPrank(admin);
        escrow.setFeeBps(RekberinTypes.MAX_FEE_BPS);
        escrow.setDisputeWindows(1 hours, 2 hours, 3 hours);
        vm.stopPrank();

        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        assertEq(d.feeBps, FEE_BPS);
        assertEq(d.rulingTimeout, RULING_TIMEOUT);
        assertEq(d.appealWindow, APPEAL_WINDOW);
        assertEq(d.panelTimeout, PANEL_TIMEOUT);

        vm.prank(buyer);
        escrow.release(dealId);
        (, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        assertEq(_claimable(seller), sellerAmount);
        assertEq(_claimable(treasury), fee);

        // A deal funded after the change uses the new values.
        bytes32 newDeal = _fund();
        d = escrow.getDeal(newDeal);
        assertEq(d.feeBps, RekberinTypes.MAX_FEE_BPS);
        assertEq(d.rulingTimeout, 1 hours);
        assertEq(d.appealWindow, 2 hours);
        assertEq(d.panelTimeout, 3 hours);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _expectFundRevert(IRekberinEscrow.Offer memory offer, bytes memory sig, address caller, bytes memory err)
        internal
    {
        vm.expectRevert(err);
        vm.prank(caller);
        escrow.fund(offer, sig);
    }
}
