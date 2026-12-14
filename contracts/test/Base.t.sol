// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {MockIDR} from "../src/MockIDR.sol";
import {RekberinEscrow} from "../src/RekberinEscrow.sol";
import {IRekberinEscrow} from "../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../src/libraries/RekberinTypes.sol";

/// @notice Shared fixture for every escrow test: a deployed escrow and token, named actors with
///         signing keys, message builders and helpers that drive a deal into each state.
/// @dev    Parameters mirror the demo deployment of docs/01-PRD.md (windows in minutes, 1% fee).
abstract contract BaseTest is Test {
    /*//////////////////////////////////////////////////////////////
                              CONFIGURATION
    //////////////////////////////////////////////////////////////*/

    uint32 internal constant MIN_WINDOW = 60;
    uint32 internal constant MAX_WINDOW = 30 days;
    uint16 internal constant FEE_BPS = 100;
    uint32 internal constant RULING_TIMEOUT = 15 minutes;
    uint32 internal constant APPEAL_WINDOW = 5 minutes;
    uint32 internal constant PANEL_TIMEOUT = 15 minutes;

    uint32 internal constant SHIP_WINDOW = 5 minutes;
    uint32 internal constant DELIVERY_WINDOW = 10 minutes;
    uint32 internal constant INSPECTION_WINDOW = 5 minutes;

    /// @dev Rp6.500.000 in mIDR base units (two decimals).
    uint256 internal constant AMOUNT = 650_000_000;

    /// @dev A realistic start time; forge starts at 1, which hides timestamp bugs.
    uint256 internal constant START_TIME = 1_800_000_000;

    bytes32 internal constant TERMS_HASH = keccak256("terms");
    bytes32 internal constant TRACKING_HASH = keccak256("jne:DEMO-OK-0001");
    bytes32 internal constant REASON_HASH = keccak256("reason");
    bytes32 internal constant RULING_HASH = keccak256("ruling");
    bytes32 internal constant PANEL_RULING_HASH = keccak256("panel-ruling");

    /*//////////////////////////////////////////////////////////////
                                 ACTORS
    //////////////////////////////////////////////////////////////*/

    address internal admin = makeAddr("admin");
    address internal treasury = makeAddr("treasury");
    address internal panel = makeAddr("panel");
    address internal stranger = makeAddr("stranger");
    address internal relayer = makeAddr("relayer");

    address internal seller;
    uint256 internal sellerKey;
    address internal buyer;
    uint256 internal buyerKey;
    address internal oracle;
    uint256 internal oracleKey;
    address internal wasit;
    uint256 internal wasitKey;

    MockIDR internal token;
    RekberinEscrow internal escrow;

    uint256 private _dealRefNonce;

    function setUp() public virtual {
        vm.warp(START_TIME);

        (seller, sellerKey) = makeAddrAndKey("seller");
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (oracle, oracleKey) = makeAddrAndKey("oracle");
        (wasit, wasitKey) = makeAddrAndKey("wasit");

        token = new MockIDR();
        escrow = new RekberinEscrow(
            admin, treasury, MIN_WINDOW, MAX_WINDOW, FEE_BPS, RULING_TIMEOUT, APPEAL_WINDOW, PANEL_TIMEOUT
        );

        vm.startPrank(admin);
        escrow.grantRole(escrow.ORACLE_ROLE(), oracle);
        escrow.grantRole(escrow.WASIT_ROLE(), wasit);
        escrow.grantRole(escrow.PANEL_ROLE(), panel);
        escrow.setTokenAllowed(address(token), true);
        vm.stopPrank();

        deal(address(token), buyer, 100 * AMOUNT);
        vm.prank(buyer);
        token.approve(address(escrow), type(uint256).max);
    }

    /*//////////////////////////////////////////////////////////////
                            MESSAGE BUILDERS
    //////////////////////////////////////////////////////////////*/

    /// @dev An open offer (any buyer) from `seller` with a fresh dealRef and default windows.
    function _newOffer() internal returns (IRekberinEscrow.Offer memory) {
        return IRekberinEscrow.Offer({
            seller: seller,
            buyer: address(0),
            token: address(token),
            amount: AMOUNT,
            dealRef: keccak256(abi.encode("deal-ref", ++_dealRefNonce)),
            termsHash: TERMS_HASH,
            shipWindow: SHIP_WINDOW,
            deliveryWindow: DELIVERY_WINDOW,
            inspectionWindow: INSPECTION_WINDOW,
            expiry: uint64(block.timestamp + 1 days)
        });
    }

    function _attestation(bytes32 dealId, uint8 status)
        internal
        view
        returns (IRekberinEscrow.DeliveryAttestation memory)
    {
        return IRekberinEscrow.DeliveryAttestation({
            dealId: dealId,
            trackingHash: escrow.getDeal(dealId).trackingHash,
            status: status,
            observedAt: uint64(block.timestamp),
            deadline: uint64(block.timestamp + 1 hours)
        });
    }

    function _ruling(bytes32 dealId, uint16 buyerBps, bool escalate)
        internal
        view
        returns (IRekberinEscrow.Ruling memory)
    {
        return IRekberinEscrow.Ruling({
            dealId: dealId,
            buyerBps: buyerBps,
            escalate: escalate,
            rulingHash: RULING_HASH,
            deadline: uint64(block.timestamp + 1 hours)
        });
    }

    function _settlement(bytes32 dealId, uint16 buyerBps) internal view returns (IRekberinEscrow.Settlement memory) {
        return
            IRekberinEscrow.Settlement({
                dealId: dealId, buyerBps: buyerBps, deadline: uint64(block.timestamp + 1 hours)
            });
    }

    /*//////////////////////////////////////////////////////////////
                                SIGNING
    //////////////////////////////////////////////////////////////*/

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signOffer(uint256 key, IRekberinEscrow.Offer memory offer) internal view returns (bytes memory) {
        return _sign(key, escrow.hashOffer(offer));
    }

    function _signAttestation(uint256 key, IRekberinEscrow.DeliveryAttestation memory a)
        internal
        view
        returns (bytes memory)
    {
        return _sign(key, escrow.hashDeliveryAttestation(a));
    }

    function _signRuling(uint256 key, IRekberinEscrow.Ruling memory r) internal view returns (bytes memory) {
        return _sign(key, escrow.hashRuling(r));
    }

    function _signSettlement(uint256 key, IRekberinEscrow.Settlement memory s) internal view returns (bytes memory) {
        return _sign(key, escrow.hashSettlement(s));
    }

    /*//////////////////////////////////////////////////////////////
                             STATE DRIVERS
    //////////////////////////////////////////////////////////////*/

    /// @dev None -> Funded with the default offer, funded by `buyer`.
    function _fund() internal returns (bytes32 dealId) {
        IRekberinEscrow.Offer memory offer = _newOffer();
        bytes memory sig = _signOffer(sellerKey, offer);
        vm.prank(buyer);
        dealId = escrow.fund(offer, sig);
    }

    /// @dev -> Shipped. Every deal gets its own tracking hash.
    function _fundAndShip() internal returns (bytes32 dealId) {
        dealId = _fund();
        vm.prank(seller);
        escrow.markShipped(dealId, keccak256(abi.encode(TRACKING_HASH, dealId)));
    }

    /// @dev -> Delivered through an oracle attestation relayed by `relayer`.
    function _toDelivered() internal returns (bytes32 dealId) {
        dealId = _fundAndShip();
        IRekberinEscrow.DeliveryAttestation memory a = _attestation(dealId, RekberinTypes.DELIVERY_DELIVERED);
        bytes memory sig = _signAttestation(oracleKey, a);
        vm.prank(relayer);
        escrow.submitDeliveryAttestation(a, sig);
    }

    /// @dev -> Disputed: delivered, then the buyer opens a dispute inside the inspection window.
    function _toDisputed() internal returns (bytes32 dealId) {
        dealId = _toDelivered();
        vm.prank(buyer);
        escrow.openDispute(dealId, REASON_HASH);
    }

    /// @dev -> Ruled with the given buyer share.
    function _toRuled(uint16 buyerBps) internal returns (bytes32 dealId) {
        dealId = _toDisputed();
        IRekberinEscrow.Ruling memory r = _ruling(dealId, buyerBps, false);
        bytes memory sig = _signRuling(wasitKey, r);
        vm.prank(relayer);
        escrow.submitRuling(r, sig);
    }

    /// @dev -> PanelReview through an appeal by the seller against a 100% buyer ruling.
    function _toPanelReview() internal returns (bytes32 dealId) {
        dealId = _toRuled(RekberinTypes.BPS);
        vm.prank(seller);
        escrow.appeal(dealId);
    }

    /// @dev Drives a fresh deal into `state`. Supports every non-final state.
    function _toState(IRekberinEscrow.State state) internal returns (bytes32 dealId) {
        if (state == IRekberinEscrow.State.Funded) return _fund();
        if (state == IRekberinEscrow.State.Shipped) return _fundAndShip();
        if (state == IRekberinEscrow.State.Delivered) return _toDelivered();
        if (state == IRekberinEscrow.State.Disputed) return _toDisputed();
        if (state == IRekberinEscrow.State.Ruled) return _toRuled(RekberinTypes.WASIT_BPS_STEP);
        if (state == IRekberinEscrow.State.PanelReview) return _toPanelReview();
        revert("unsupported state");
    }

    /*//////////////////////////////////////////////////////////////
                               ASSERTIONS
    //////////////////////////////////////////////////////////////*/

    function _state(bytes32 dealId) internal view returns (IRekberinEscrow.State) {
        return escrow.getDeal(dealId).state;
    }

    function _assertState(bytes32 dealId, IRekberinEscrow.State expected) internal view {
        assertEq(uint8(_state(dealId)), uint8(expected), "deal state");
    }

    /// @dev INV-1 for the test token: the escrow always holds what it owes.
    function _assertSolvent() internal view {
        assertGe(
            token.balanceOf(address(escrow)),
            escrow.totalLocked(address(token)) + escrow.totalClaimable(address(token)),
            "solvency"
        );
    }
}
