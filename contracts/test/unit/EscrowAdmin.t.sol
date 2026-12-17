// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

import {RekberinEscrow} from "../../src/RekberinEscrow.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";
import {BaseTest} from "../Base.t.sol";

/// @notice Constructor, admin functions, roles, pause and view functions.
contract EscrowAdminTest is BaseTest {
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    /*//////////////////////////////////////////////////////////////
                               CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    function _deploy(uint32 minW, uint32 maxW, uint16 fee, uint32 rt, uint32 aw, uint32 pt)
        internal
        returns (RekberinEscrow)
    {
        return new RekberinEscrow(admin, treasury, minW, maxW, fee, rt, aw, pt);
    }

    function test_constructor_storesConfigAndEmits() public {
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectEmit(predicted);
        emit IRekberinEscrow.TreasuryUpdated(treasury);
        vm.expectEmit(predicted);
        emit IRekberinEscrow.FeeUpdated(FEE_BPS);
        vm.expectEmit(predicted);
        emit IRekberinEscrow.DisputeWindowsUpdated(RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT);
        RekberinEscrow e = _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT);

        assertEq(address(e), predicted);
        assertEq(e.minWindow(), MIN_WINDOW);
        assertEq(e.maxWindow(), MAX_WINDOW);
        assertEq(e.feeBps(), FEE_BPS);
        assertEq(e.treasury(), treasury);
        (uint32 rt, uint32 aw, uint32 pt) = e.disputeWindows();
        assertEq(rt, RULING_TIMEOUT);
        assertEq(aw, APPEAL_WINDOW);
        assertEq(pt, PANEL_TIMEOUT);
    }

    function test_constructor_grantsOnlyAdminRoles() public {
        RekberinEscrow e = _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT);
        assertTrue(e.hasRole(e.DEFAULT_ADMIN_ROLE(), admin));
        assertTrue(e.hasRole(e.PAUSER_ROLE(), admin));
        assertFalse(e.hasRole(e.ORACLE_ROLE(), admin));
        assertFalse(e.hasRole(e.WASIT_ROLE(), admin));
        assertFalse(e.hasRole(e.PANEL_ROLE(), admin));
        assertFalse(e.hasRole(e.DEFAULT_ADMIN_ROLE(), address(this)));
        assertFalse(e.paused());
    }

    function test_constructor_revertsOnZeroAddresses() public {
        vm.expectRevert(IRekberinEscrow.ZeroAddress.selector);
        new RekberinEscrow(
            address(0), treasury, MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT
        );
        vm.expectRevert(IRekberinEscrow.ZeroAddress.selector);
        new RekberinEscrow(
            admin, address(0), MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT
        );
    }

    function test_constructor_revertsOnInvalidWindowBounds() public {
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(59, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT);
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(121, 120, FEE_BPS, 120, 120, 120);
    }

    function test_constructor_revertsOnDisputeWindowOutOfBounds() public {
        uint32 lo = MIN_WINDOW - 1;
        uint32 hi = MAX_WINDOW + 1;
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, lo, APPEAL_WINDOW, PANEL_TIMEOUT);
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, hi, APPEAL_WINDOW, PANEL_TIMEOUT);
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, lo, PANEL_TIMEOUT);
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, hi, PANEL_TIMEOUT);
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, lo);
        vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, hi);
    }

    function test_constructor_revertsOnFeeAboveCap() public {
        vm.expectRevert(IRekberinEscrow.InvalidFee.selector);
        _deploy(MIN_WINDOW, MAX_WINDOW, RekberinTypes.MAX_FEE_BPS + 1, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT);
    }

    function test_constructor_acceptsBoundaries() public {
        RekberinEscrow e = _deploy(60, 60, RekberinTypes.MAX_FEE_BPS, 60, 60, 60);
        assertEq(e.minWindow(), 60);
        assertEq(e.maxWindow(), 60);
        assertEq(e.feeBps(), RekberinTypes.MAX_FEE_BPS);

        e = _deploy(MIN_WINDOW, MAX_WINDOW, 0, MAX_WINDOW, MIN_WINDOW, MAX_WINDOW);
        (uint32 rt, uint32 aw, uint32 pt) = e.disputeWindows();
        assertEq(rt, MAX_WINDOW);
        assertEq(aw, MIN_WINDOW);
        assertEq(pt, MAX_WINDOW);
    }

    /*//////////////////////////////////////////////////////////////
                             TOKEN ALLOWLIST
    //////////////////////////////////////////////////////////////*/

    function test_setTokenAllowed_allowsAndDisallows() public {
        address other = makeAddr("otherToken");
        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.TokenAllowed(other, true);
        vm.prank(admin);
        escrow.setTokenAllowed(other, true);
        assertTrue(escrow.tokenAllowed(other));

        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.TokenAllowed(other, false);
        vm.prank(admin);
        escrow.setTokenAllowed(other, false);
        assertFalse(escrow.tokenAllowed(other));
    }

    function test_setTokenAllowed_revertsOnZeroAddress() public {
        vm.expectRevert(IRekberinEscrow.ZeroAddress.selector);
        vm.prank(admin);
        escrow.setTokenAllowed(address(0), true);
    }

    function test_setTokenAllowed_revertsForNonAdmin() public {
        _expectUnauthorized(stranger, escrow.DEFAULT_ADMIN_ROLE());
        vm.prank(stranger);
        escrow.setTokenAllowed(address(token), false);
    }

    /*//////////////////////////////////////////////////////////////
                                   FEE
    //////////////////////////////////////////////////////////////*/

    function test_setFeeBps_updatesFee() public {
        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.FeeUpdated(RekberinTypes.MAX_FEE_BPS);
        vm.prank(admin);
        escrow.setFeeBps(RekberinTypes.MAX_FEE_BPS);
        assertEq(escrow.feeBps(), RekberinTypes.MAX_FEE_BPS);

        vm.prank(admin);
        escrow.setFeeBps(0);
        assertEq(escrow.feeBps(), 0);
    }

    function test_setFeeBps_revertsAboveCap() public {
        vm.expectRevert(IRekberinEscrow.InvalidFee.selector);
        vm.prank(admin);
        escrow.setFeeBps(RekberinTypes.MAX_FEE_BPS + 1);
    }

    function test_setFeeBps_revertsForNonAdmin() public {
        _expectUnauthorized(seller, escrow.DEFAULT_ADMIN_ROLE());
        vm.prank(seller);
        escrow.setFeeBps(0);
    }

    /*//////////////////////////////////////////////////////////////
                                TREASURY
    //////////////////////////////////////////////////////////////*/

    function test_setTreasury_updatesTreasury() public {
        address newTreasury = makeAddr("newTreasury");
        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.TreasuryUpdated(newTreasury);
        vm.prank(admin);
        escrow.setTreasury(newTreasury);
        assertEq(escrow.treasury(), newTreasury);
    }

    function test_setTreasury_revertsOnZeroAddress() public {
        vm.expectRevert(IRekberinEscrow.ZeroAddress.selector);
        vm.prank(admin);
        escrow.setTreasury(address(0));
    }

    function test_setTreasury_revertsForNonAdmin() public {
        _expectUnauthorized(treasury, escrow.DEFAULT_ADMIN_ROLE());
        vm.prank(treasury);
        escrow.setTreasury(treasury);
    }

    /// @dev The treasury is read when a deal settles, not snapshotted at funding.
    function test_setTreasury_appliesToDealsSettledAfterwards() public {
        bytes32 dealId = _fund();
        address newTreasury = makeAddr("newTreasury");
        vm.prank(admin);
        escrow.setTreasury(newTreasury);

        vm.prank(buyer);
        escrow.release(dealId);

        (,, uint256 fee) = RekberinTypes.split(AMOUNT, 0, FEE_BPS);
        assertEq(escrow.claimable(address(token), newTreasury), fee);
        assertEq(escrow.claimable(address(token), treasury), 0);
    }

    /*//////////////////////////////////////////////////////////////
                             DISPUTE WINDOWS
    //////////////////////////////////////////////////////////////*/

    function test_setDisputeWindows_updatesWindows() public {
        vm.expectEmit(address(escrow));
        emit IRekberinEscrow.DisputeWindowsUpdated(1 hours, 2 hours, 3 hours);
        vm.prank(admin);
        escrow.setDisputeWindows(1 hours, 2 hours, 3 hours);
        (uint32 rt, uint32 aw, uint32 pt) = escrow.disputeWindows();
        assertEq(rt, 1 hours);
        assertEq(aw, 2 hours);
        assertEq(pt, 3 hours);

        vm.prank(admin);
        escrow.setDisputeWindows(MIN_WINDOW, MAX_WINDOW, MIN_WINDOW);
        (rt, aw, pt) = escrow.disputeWindows();
        assertEq(rt, MIN_WINDOW);
        assertEq(aw, MAX_WINDOW);
        assertEq(pt, MIN_WINDOW);
    }

    function test_setDisputeWindows_revertsOutOfBounds() public {
        uint32 lo = MIN_WINDOW - 1;
        uint32 hi = MAX_WINDOW + 1;
        uint32 ok = 1 hours;
        uint32[3][6] memory cases = [[lo, ok, ok], [hi, ok, ok], [ok, lo, ok], [ok, hi, ok], [ok, ok, lo], [ok, ok, hi]];
        for (uint256 i = 0; i < cases.length; i++) {
            vm.expectRevert(IRekberinEscrow.InvalidWindow.selector);
            vm.prank(admin);
            escrow.setDisputeWindows(cases[i][0], cases[i][1], cases[i][2]);
        }
    }

    function test_setDisputeWindows_revertsForNonAdmin() public {
        _expectUnauthorized(panel, escrow.DEFAULT_ADMIN_ROLE());
        vm.prank(panel);
        escrow.setDisputeWindows(1 hours, 1 hours, 1 hours);
    }

    /*//////////////////////////////////////////////////////////////
                                  PAUSE
    //////////////////////////////////////////////////////////////*/

    function test_pause_blocksFundAndUnpauseRestoresIt() public {
        vm.expectEmit(address(escrow));
        emit Pausable.Paused(admin);
        vm.prank(admin);
        escrow.pause();
        assertTrue(escrow.paused());

        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(buyer);
        escrow.fund(offer, sig);

        vm.expectEmit(address(escrow));
        emit Pausable.Unpaused(admin);
        vm.prank(admin);
        escrow.unpause();
        assertFalse(escrow.paused());

        vm.prank(buyer);
        bytes32 dealId = escrow.fund(offer, sig);
        _assertState(dealId, IRekberinEscrow.State.Funded);
    }

    /// @dev Pausing only blocks new deals: every running deal can still move and be paid out.
    function test_pause_doesNotBlockRunningDeals() public {
        bytes32 releasable = _fund();
        bytes32 shippable = _fund();
        bytes32 refundable = _toState(IRekberinEscrow.State.Shipped);
        bytes32 disputable = _toState(IRekberinEscrow.State.Delivered);
        bytes32 finalizable = _toState(IRekberinEscrow.State.Delivered);

        vm.prank(admin);
        escrow.pause();

        vm.prank(buyer);
        escrow.release(releasable);
        vm.prank(seller);
        escrow.markShipped(shippable, keccak256("paused-tracking"));
        vm.prank(seller);
        escrow.refund(refundable);
        vm.prank(buyer);
        escrow.openDispute(disputable, REASON_HASH);
        vm.warp(block.timestamp + INSPECTION_WINDOW);
        escrow.finalizeAfterInspection(finalizable);

        vm.prank(seller);
        escrow.withdraw(address(token));
        vm.prank(buyer);
        escrow.withdraw(address(token));

        _assertState(releasable, IRekberinEscrow.State.Released);
        _assertState(shippable, IRekberinEscrow.State.Shipped);
        _assertState(refundable, IRekberinEscrow.State.Refunded);
        _assertState(disputable, IRekberinEscrow.State.Disputed);
        _assertState(finalizable, IRekberinEscrow.State.Released);
        _assertSolvent();
    }

    function test_pause_revertsForNonPauser() public {
        _expectUnauthorized(stranger, escrow.PAUSER_ROLE());
        vm.prank(stranger);
        escrow.pause();

        vm.prank(admin);
        escrow.pause();
        _expectUnauthorized(stranger, escrow.PAUSER_ROLE());
        vm.prank(stranger);
        escrow.unpause();
    }

    function test_pause_revertsWhenAlreadyInThatState() public {
        vm.expectRevert(Pausable.ExpectedPause.selector);
        vm.prank(admin);
        escrow.unpause();

        vm.prank(admin);
        escrow.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(admin);
        escrow.pause();
    }

    function test_pause_requiresPauserRoleNotAdminRole() public {
        bytes32 pauserRole = escrow.PAUSER_ROLE();
        vm.prank(admin);
        escrow.revokeRole(pauserRole, admin);

        _expectUnauthorized(admin, pauserRole);
        vm.prank(admin);
        escrow.pause();

        address pauser = makeAddr("pauser");
        vm.prank(admin);
        escrow.grantRole(pauserRole, pauser);
        vm.prank(pauser);
        escrow.pause();
        assertTrue(escrow.paused());
    }

    /*//////////////////////////////////////////////////////////////
                                  ROLES
    //////////////////////////////////////////////////////////////*/

    function test_roles_constantsMatchTheirNames() public view {
        assertEq(escrow.ORACLE_ROLE(), keccak256("ORACLE_ROLE"));
        assertEq(escrow.WASIT_ROLE(), keccak256("WASIT_ROLE"));
        assertEq(escrow.PANEL_ROLE(), keccak256("PANEL_ROLE"));
        assertEq(escrow.PAUSER_ROLE(), keccak256("PAUSER_ROLE"));
        assertEq(escrow.DEFAULT_ADMIN_ROLE(), bytes32(0));
    }

    function test_roles_onlyAdminGrantsAndRevokes() public {
        bytes32 oracleRole = escrow.ORACLE_ROLE();
        _expectUnauthorized(stranger, escrow.DEFAULT_ADMIN_ROLE());
        vm.prank(stranger);
        escrow.grantRole(oracleRole, stranger);

        _expectUnauthorized(oracle, escrow.DEFAULT_ADMIN_ROLE());
        vm.prank(oracle);
        escrow.revokeRole(oracleRole, oracle);

        vm.prank(admin);
        escrow.revokeRole(oracleRole, oracle);
        assertFalse(escrow.hasRole(oracleRole, oracle));
    }

    function test_roles_revokedOracleIsRejected() public {
        bytes32 dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _signAttestation(oracleKey, a);
        bytes32 oracleRole = escrow.ORACLE_ROLE();
        vm.prank(admin);
        escrow.revokeRole(oracleRole, oracle);

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitDeliveryAttestation(a, sig);
    }

    function test_roles_revokedWasitIsRejected() public {
        bytes32 dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, 5000, false);
        bytes memory sig = _signRuling(wasitKey, r);
        bytes32 wasitRole = escrow.WASIT_ROLE();
        vm.prank(admin);
        escrow.revokeRole(wasitRole, wasit);

        vm.expectRevert(IRekberinEscrow.InvalidSignature.selector);
        escrow.submitRuling(r, sig);
    }

    /*//////////////////////////////////////////////////////////////
                                  VIEWS
    //////////////////////////////////////////////////////////////*/

    function test_getDeal_unknownDealIsEmpty() public view {
        IRekberinEscrow.Deal memory d = escrow.getDeal(keccak256("unknown"));
        assertEq(uint8(d.state), uint8(IRekberinEscrow.State.None));
        assertEq(d.buyer, address(0));
        assertEq(d.seller, address(0));
        assertEq(d.amount, 0);
        assertEq(d.fundedAt, 0);
    }

    function test_computeDealId_matchesAbiEncode() public view {
        bytes32 ref = keccak256("ref");
        assertEq(escrow.computeDealId(seller, ref), keccak256(abi.encode(seller, ref)));
        assertEq(escrow.computeDealId(seller, ref), RekberinTypes.dealId(seller, ref));
        assertTrue(escrow.computeDealId(buyer, ref) != escrow.computeDealId(seller, ref));
    }

    function test_hashes_matchEip712ComputedByHand() public {
        IRekberinEscrow.Offer memory o = _newOffer();
        o.buyer = buyer;
        bytes32 offerStruct = keccak256(
            abi.encode(
                keccak256(
                    "Offer(address seller,address buyer,address token,uint256 amount,bytes32 dealRef,bytes32 termsHash,uint32 shipWindow,uint32 deliveryWindow,uint32 inspectionWindow,uint64 expiry)"
                ),
                o.seller,
                o.buyer,
                o.token,
                o.amount,
                o.dealRef,
                o.termsHash,
                o.shipWindow,
                o.deliveryWindow,
                o.inspectionWindow,
                o.expiry
            )
        );
        assertEq(escrow.hashOffer(o), _digest(offerStruct));

        IRekberinEscrow.DeliveryAttestation memory a = IRekberinEscrow.DeliveryAttestation({
            dealId: keccak256("deal"),
            trackingHash: TRACKING_HASH,
            status: 2,
            observedAt: 1_800_000_100,
            deadline: 1_800_003_600
        });
        bytes32 attestationStruct = keccak256(
            abi.encode(
                keccak256(
                    "DeliveryAttestation(bytes32 dealId,bytes32 trackingHash,uint8 status,uint64 observedAt,uint64 deadline)"
                ),
                a.dealId,
                a.trackingHash,
                a.status,
                a.observedAt,
                a.deadline
            )
        );
        assertEq(escrow.hashDeliveryAttestation(a), _digest(attestationStruct));

        IRekberinEscrow.Ruling memory r = IRekberinEscrow.Ruling({
            dealId: keccak256("deal"), buyerBps: 7500, escalate: true, rulingHash: RULING_HASH, deadline: 1_800_003_600
        });
        bytes32 rulingStruct = keccak256(
            abi.encode(
                keccak256("Ruling(bytes32 dealId,uint16 buyerBps,bool escalate,bytes32 rulingHash,uint64 deadline)"),
                r.dealId,
                r.buyerBps,
                r.escalate,
                r.rulingHash,
                r.deadline
            )
        );
        assertEq(escrow.hashRuling(r), _digest(rulingStruct));

        IRekberinEscrow.Settlement memory s =
            IRekberinEscrow.Settlement({dealId: keccak256("deal"), buyerBps: 3333, deadline: 1_800_003_600});
        bytes32 settlementStruct = keccak256(
            abi.encode(
                keccak256("Settlement(bytes32 dealId,uint16 buyerBps,uint64 deadline)"),
                s.dealId,
                s.buyerBps,
                s.deadline
            )
        );
        assertEq(escrow.hashSettlement(s), _digest(settlementStruct));
    }

    function test_hashes_dependOnChainAndContract() public {
        IRekberinEscrow.Settlement memory s =
            IRekberinEscrow.Settlement({dealId: keccak256("deal"), buyerBps: 5000, deadline: 1_800_003_600});
        bytes32 local = escrow.hashSettlement(s);

        RekberinEscrow other = _deployOtherEscrow();
        assertTrue(other.hashSettlement(s) != local, "other contract");

        vm.chainId(84532);
        assertTrue(escrow.hashSettlement(s) != local, "other chain");
        assertEq(escrow.hashSettlement(s), _digest(keccak256(abi.encode(RekberinTypes.SETTLEMENT_TYPEHASH, s))));
    }

    function test_eip712Domain_reportsRekberinDomain() public view {
        (
            bytes1 fields,
            string memory name,
            string memory version,
            uint256 chainId,
            address verifyingContract,
            bytes32 salt,
            uint256[] memory extensions
        ) = escrow.eip712Domain();
        assertEq(fields, hex"0f");
        assertEq(name, "Rekberin");
        assertEq(version, "1");
        assertEq(chainId, block.chainid);
        assertEq(verifyingContract, address(escrow));
        assertEq(salt, bytes32(0));
        assertEq(extensions.length, 0);
    }

    function test_supportsInterface_accessControl() public view {
        assertTrue(escrow.supportsInterface(type(IAccessControl).interfaceId));
        assertFalse(escrow.supportsInterface(0xffffffff));
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _digest(bytes32 structHash) internal view returns (bytes32) {
        bytes32 domainSeparator = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Rekberin"), keccak256("1"), block.chainid, address(escrow))
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    function _expectUnauthorized(address account, bytes32 role) internal {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, account, role));
    }
}
