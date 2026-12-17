// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {IRekberinEscrow} from "./interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "./libraries/RekberinTypes.sol";

/// @title RekberinEscrow
/// @notice Peer-to-peer escrow ("rekber") implementing the state machine of docs/03-DESAIN-KONTRAK.md.
/// @dev    Not upgradeable (ADR-001). Every settlement credits pull-payment balances (ADR-002), and
///         those credits only ever go to the deal's buyer, the deal's seller or the fee treasury.
///         No admin function can move escrowed funds, and pausing blocks fund() only.
contract RekberinEscrow is IRekberinEscrow, AccessControl, Pausable, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                CONSTANTS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    bytes32 public constant override ORACLE_ROLE = keccak256("ORACLE_ROLE");

    /// @inheritdoc IRekberinEscrow
    bytes32 public constant override WASIT_ROLE = keccak256("WASIT_ROLE");

    /// @inheritdoc IRekberinEscrow
    bytes32 public constant override PANEL_ROLE = keccak256("PANEL_ROLE");

    /// @inheritdoc IRekberinEscrow
    bytes32 public constant override PAUSER_ROLE = keccak256("PAUSER_ROLE");

    /// @dev No deployment may allow windows shorter than this, which keeps every window far above
    ///      the timestamp drift of an L2 sequencer.
    uint32 private constant MIN_WINDOW_FLOOR = 60;

    /// @inheritdoc IRekberinEscrow
    uint32 public immutable override minWindow;

    /// @inheritdoc IRekberinEscrow
    uint32 public immutable override maxWindow;

    /*//////////////////////////////////////////////////////////////
                                 STORAGE
    //////////////////////////////////////////////////////////////*/

    // Platform configuration. The first four values share one slot and are read together by fund().

    /// @inheritdoc IRekberinEscrow
    uint16 public override feeBps;
    uint32 private _rulingTimeout;
    uint32 private _appealWindow;
    uint32 private _panelTimeout;

    /// @inheritdoc IRekberinEscrow
    address public override treasury;

    mapping(bytes32 dealId => Deal deal) private _deals;

    /// @inheritdoc IRekberinEscrow
    mapping(address token => mapping(address account => uint256 amount)) public override claimable;

    /// @inheritdoc IRekberinEscrow
    mapping(address token => uint256 amount) public override totalLocked;

    /// @inheritdoc IRekberinEscrow
    mapping(address token => uint256 amount) public override totalClaimable;

    /// @inheritdoc IRekberinEscrow
    mapping(address token => bool allowed) public override tokenAllowed;

    /// @inheritdoc IRekberinEscrow
    mapping(bytes32 trackingHash => bool used) public override trackingUsed;

    /*//////////////////////////////////////////////////////////////
                               CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    /// @param admin          Receives DEFAULT_ADMIN_ROLE and PAUSER_ROLE.
    /// @param treasury_      Account credited with platform fees.
    /// @param minWindow_     Lower bound of every time window, in seconds (at least 60).
    /// @param maxWindow_     Upper bound of every time window, in seconds.
    /// @param feeBps_        Platform fee on the seller part, at most RekberinTypes.MAX_FEE_BPS.
    /// @param rulingTimeout_ Time Wasit has to rule before a party may escalate.
    /// @param appealWindow_  Time the parties have to appeal a Wasit ruling.
    /// @param panelTimeout_  Time the panel has to decide before anyone may force a 50:50 split.
    constructor(
        address admin,
        address treasury_,
        uint32 minWindow_,
        uint32 maxWindow_,
        uint16 feeBps_,
        uint32 rulingTimeout_,
        uint32 appealWindow_,
        uint32 panelTimeout_
    ) EIP712(RekberinTypes.EIP712_NAME, RekberinTypes.EIP712_VERSION) {
        if (admin == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (minWindow_ < MIN_WINDOW_FLOOR || minWindow_ > maxWindow_) revert InvalidWindow();
        if (feeBps_ > RekberinTypes.MAX_FEE_BPS) revert InvalidFee();
        if (
            !_within(rulingTimeout_, minWindow_, maxWindow_) || !_within(appealWindow_, minWindow_, maxWindow_)
                || !_within(panelTimeout_, minWindow_, maxWindow_)
        ) revert InvalidWindow();

        minWindow = minWindow_;
        maxWindow = maxWindow_;
        treasury = treasury_;
        feeBps = feeBps_;
        _rulingTimeout = rulingTimeout_;
        _appealWindow = appealWindow_;
        _panelTimeout = panelTimeout_;

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);

        emit TreasuryUpdated(treasury_);
        emit FeeUpdated(feeBps_);
        emit DisputeWindowsUpdated(rulingTimeout_, appealWindow_, panelTimeout_);
    }

    /*//////////////////////////////////////////////////////////////
                              BUYER ACTIONS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function fund(Offer calldata offer, bytes calldata sellerSig)
        external
        override
        nonReentrant
        whenNotPaused
        returns (bytes32 dealId)
    {
        dealId = RekberinTypes.dealId(offer.seller, offer.dealRef);
        Deal storage d = _deals[dealId];
        if (d.state != State.None) revert DealAlreadyExists();
        if (block.timestamp > offer.expiry) revert OfferExpired();
        if (offer.buyer != address(0) && offer.buyer != msg.sender) revert OfferNotForCaller();
        if (offer.seller == msg.sender) revert SelfDeal();
        if (!tokenAllowed[offer.token]) revert TokenNotAllowed(offer.token);
        if (offer.amount == 0 || offer.amount > type(uint128).max) revert InvalidAmount();
        if (
            !_within(offer.shipWindow, minWindow, maxWindow) || !_within(offer.deliveryWindow, minWindow, maxWindow)
                || !_within(offer.inspectionWindow, minWindow, maxWindow)
        ) revert InvalidWindow();
        if (!SignatureChecker.isValidSignatureNowCalldata(
                offer.seller, _hashTypedDataV4(RekberinTypes.hash(offer)), sellerSig
            )) revert InvalidSignature();

        uint16 currentFeeBps = feeBps;

        d.buyer = msg.sender;
        d.fundedAt = _now();
        d.feeBps = currentFeeBps;
        d.state = State.Funded;
        d.seller = offer.seller;
        d.token = offer.token;
        // casting to 'uint128' is safe because the amount was checked against type(uint128).max above
        // forge-lint: disable-next-line(unsafe-typecast)
        d.amount = uint128(offer.amount);
        d.shipWindow = offer.shipWindow;
        d.deliveryWindow = offer.deliveryWindow;
        d.inspectionWindow = offer.inspectionWindow;
        d.rulingTimeout = _rulingTimeout;
        d.appealWindow = _appealWindow;
        d.panelTimeout = _panelTimeout;
        d.termsHash = offer.termsHash;

        totalLocked[offer.token] += offer.amount;

        emit DealFunded(
            dealId, offer.dealRef, msg.sender, offer.seller, offer.token, offer.amount, offer.termsHash, currentFeeBps
        );

        // Interaction last. The escrow must receive exactly the offered amount: any difference means
        // a fee-on-transfer or rebasing token, which would break solvency. Slither's strict-equality
        // warning is a false positive here (ADR-012).
        IERC20 token = IERC20(offer.token);
        uint256 balanceBefore = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), offer.amount);
        // slither-disable-start incorrect-equality
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (token.balanceOf(address(this)) - balanceBefore != offer.amount) revert TransferAmountMismatch();
        // slither-disable-end incorrect-equality
    }

    /// @inheritdoc IRekberinEscrow
    function release(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireActive(d.state);
        if (msg.sender != d.buyer) revert NotBuyer();

        _release(dealId, d);
    }

    /// @inheritdoc IRekberinEscrow
    function cancelUnshipped(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.Funded);
        if (msg.sender != d.buyer) revert NotBuyer();
        uint64 availableAt = d.fundedAt + d.shipWindow;
        if (block.timestamp < availableAt) revert TooEarly(availableAt);

        _refund(dealId, d);
    }

    /*//////////////////////////////////////////////////////////////
                             SELLER ACTIONS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function markShipped(bytes32 dealId, bytes32 trackingHash) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.Funded);
        if (msg.sender != d.seller) revert NotSeller();
        uint64 deadline = d.fundedAt + d.shipWindow;
        if (block.timestamp >= deadline) revert TooLate(deadline);
        if (trackingUsed[trackingHash]) revert TrackingAlreadyUsed();

        trackingUsed[trackingHash] = true;
        d.trackingHash = trackingHash;
        d.shippedAt = _now();
        d.state = State.Shipped;

        emit DealShipped(dealId, trackingHash);
    }

    /// @inheritdoc IRekberinEscrow
    function refund(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireActive(d.state);
        if (msg.sender != d.seller) revert NotSeller();

        _refund(dealId, d);
    }

    /*//////////////////////////////////////////////////////////////
                          DISPUTES (BOTH PARTIES)
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function openDispute(bytes32 dealId, bytes32 reasonHash) external override {
        Deal storage d = _deals[dealId];
        State state = d.state;
        if (state == State.Delivered) {
            if (msg.sender != d.buyer) revert NotBuyer();
            uint64 deadline = d.deliveredAt + d.inspectionWindow;
            if (block.timestamp >= deadline) revert TooLate(deadline);
        } else if (state == State.Shipped) {
            _requireParty(d);
            uint64 availableAt = d.shippedAt + d.deliveryWindow;
            if (block.timestamp < availableAt) revert TooEarly(availableAt);
        } else {
            revert InvalidState(state);
        }

        _openDispute(dealId, d, msg.sender, reasonHash);
    }

    /// @inheritdoc IRekberinEscrow
    function appeal(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.Ruled);
        _requireParty(d);
        uint64 deadline = d.ruledAt + d.appealWindow;
        if (block.timestamp >= deadline) revert TooLate(deadline);

        _startPanelReview(dealId, d, msg.sender, ReviewReason.Appeal);
    }

    /// @inheritdoc IRekberinEscrow
    function escalate(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.Disputed);
        _requireParty(d);
        uint64 availableAt = d.disputedAt + d.rulingTimeout;
        if (block.timestamp < availableAt) revert TooEarly(availableAt);

        _startPanelReview(dealId, d, msg.sender, ReviewReason.RulingTimeout);
    }

    /// @inheritdoc IRekberinEscrow
    function settle(Settlement calldata s, bytes calldata buyerSig, bytes calldata sellerSig) external override {
        Deal storage d = _deals[s.dealId];
        _requireActive(d.state);
        if (s.buyerBps > RekberinTypes.BPS) revert InvalidBps();
        if (block.timestamp > s.deadline) revert SignatureExpired();
        bytes32 digest = _hashTypedDataV4(RekberinTypes.hash(s));
        if (
            !SignatureChecker.isValidSignatureNowCalldata(d.buyer, digest, buyerSig)
                || !SignatureChecker.isValidSignatureNowCalldata(d.seller, digest, sellerSig)
        ) revert InvalidSignature();

        _resolve(s.dealId, d, Resolution.Settlement, s.buyerBps, bytes32(0));
    }

    /*//////////////////////////////////////////////////////////////
                    SIGNED MESSAGES (ANYONE MAY RELAY)
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function submitDeliveryAttestation(DeliveryAttestation calldata a, bytes calldata oracleSig) external override {
        Deal storage d = _deals[a.dealId];
        _requireState(d.state, State.Shipped);
        if (a.status != RekberinTypes.DELIVERY_DELIVERED && a.status != RekberinTypes.DELIVERY_INVALID) {
            revert InvalidDeliveryStatus();
        }
        if (a.trackingHash != d.trackingHash) revert TrackingMismatch();
        if (block.timestamp > a.deadline) revert SignatureExpired();
        address oracle = _recoverRoleSigner(ORACLE_ROLE, RekberinTypes.hash(a), oracleSig);

        emit DeliveryAttested(a.dealId, a.status, a.observedAt);

        if (a.status == RekberinTypes.DELIVERY_DELIVERED) {
            d.deliveredAt = _now();
            d.state = State.Delivered;
        } else {
            _openDispute(a.dealId, d, oracle, RekberinTypes.INVALID_SHIPMENT_REASON);
        }
    }

    /// @inheritdoc IRekberinEscrow
    function submitRuling(Ruling calldata r, bytes calldata wasitSig) external override {
        Deal storage d = _deals[r.dealId];
        _requireState(d.state, State.Disputed);
        if (!r.escalate && (r.buyerBps > RekberinTypes.BPS || r.buyerBps % RekberinTypes.WASIT_BPS_STEP != 0)) {
            revert InvalidBps();
        }
        if (block.timestamp > r.deadline) revert SignatureExpired();
        address wasit = _recoverRoleSigner(WASIT_ROLE, RekberinTypes.hash(r), wasitSig);

        // The hash of the ruling document is recorded for referrals too, so the reasons are auditable.
        d.rulingHash = r.rulingHash;

        if (r.escalate) {
            _startPanelReview(r.dealId, d, wasit, ReviewReason.WasitReferral);
        } else {
            d.buyerBps = r.buyerBps;
            d.ruledAt = _now();
            d.state = State.Ruled;

            emit RulingSubmitted(r.dealId, r.buyerBps, r.rulingHash);
        }
    }

    /*//////////////////////////////////////////////////////////////
                                 PANEL
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function resolveByPanel(bytes32 dealId, uint16 buyerBps, bytes32 rulingHash) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.PanelReview);
        _checkRole(PANEL_ROLE);
        if (buyerBps > RekberinTypes.BPS) revert InvalidBps();

        _resolve(dealId, d, Resolution.Panel, buyerBps, rulingHash);
    }

    /*//////////////////////////////////////////////////////////////
                    PERMISSIONLESS TIMEOUTS (KEEPER)
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function finalizeAfterInspection(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.Delivered);
        uint64 availableAt = d.deliveredAt + d.inspectionWindow;
        if (block.timestamp < availableAt) revert TooEarly(availableAt);

        _release(dealId, d);
    }

    /// @inheritdoc IRekberinEscrow
    function finalizeRuling(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.Ruled);
        uint64 availableAt = d.ruledAt + d.appealWindow;
        if (block.timestamp < availableAt) revert TooEarly(availableAt);

        _resolve(dealId, d, Resolution.Wasit, d.buyerBps, d.rulingHash);
    }

    /// @inheritdoc IRekberinEscrow
    function forceSplit(bytes32 dealId) external override {
        Deal storage d = _deals[dealId];
        _requireState(d.state, State.PanelReview);
        uint64 availableAt = d.panelAt + d.panelTimeout;
        if (block.timestamp < availableAt) revert TooEarly(availableAt);

        _resolve(dealId, d, Resolution.Fallback, RekberinTypes.FALLBACK_BUYER_BPS, bytes32(0));
    }

    /*//////////////////////////////////////////////////////////////
                                 FUNDS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function withdraw(address token) external override nonReentrant returns (uint256 amount) {
        amount = claimable[token][msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        claimable[token][msg.sender] = 0;
        totalClaimable[token] -= amount;

        emit Withdrawn(token, msg.sender, amount);

        IERC20(token).safeTransfer(msg.sender, amount);
    }

    /*//////////////////////////////////////////////////////////////
                         ADMIN (DEFAULT_ADMIN_ROLE)
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function setTokenAllowed(address token, bool allowed) external override onlyRole(DEFAULT_ADMIN_ROLE) {
        if (token == address(0)) revert ZeroAddress();
        tokenAllowed[token] = allowed;

        emit TokenAllowed(token, allowed);
    }

    /// @inheritdoc IRekberinEscrow
    function setFeeBps(uint16 newFeeBps) external override onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newFeeBps > RekberinTypes.MAX_FEE_BPS) revert InvalidFee();
        feeBps = newFeeBps;

        emit FeeUpdated(newFeeBps);
    }

    /// @inheritdoc IRekberinEscrow
    function setTreasury(address newTreasury) external override onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newTreasury == address(0)) revert ZeroAddress();
        treasury = newTreasury;

        emit TreasuryUpdated(newTreasury);
    }

    /// @inheritdoc IRekberinEscrow
    function setDisputeWindows(uint32 rulingTimeout_, uint32 appealWindow_, uint32 panelTimeout_)
        external
        override
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (
            !_within(rulingTimeout_, minWindow, maxWindow) || !_within(appealWindow_, minWindow, maxWindow)
                || !_within(panelTimeout_, minWindow, maxWindow)
        ) revert InvalidWindow();
        _rulingTimeout = rulingTimeout_;
        _appealWindow = appealWindow_;
        _panelTimeout = panelTimeout_;

        emit DisputeWindowsUpdated(rulingTimeout_, appealWindow_, panelTimeout_);
    }

    /// @inheritdoc IRekberinEscrow
    function pause() external override onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @inheritdoc IRekberinEscrow
    function unpause() external override onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IRekberinEscrow
    function getDeal(bytes32 dealId) external view override returns (Deal memory) {
        return _deals[dealId];
    }

    /// @inheritdoc IRekberinEscrow
    function computeDealId(address seller, bytes32 dealRef) external pure override returns (bytes32) {
        return RekberinTypes.dealId(seller, dealRef);
    }

    /// @inheritdoc IRekberinEscrow
    function disputeWindows()
        external
        view
        override
        returns (uint32 rulingTimeout, uint32 appealWindow, uint32 panelTimeout)
    {
        return (_rulingTimeout, _appealWindow, _panelTimeout);
    }

    /// @inheritdoc IRekberinEscrow
    function hashOffer(Offer calldata offer) external view override returns (bytes32) {
        return _hashTypedDataV4(RekberinTypes.hash(offer));
    }

    /// @inheritdoc IRekberinEscrow
    function hashDeliveryAttestation(DeliveryAttestation calldata a) external view override returns (bytes32) {
        return _hashTypedDataV4(RekberinTypes.hash(a));
    }

    /// @inheritdoc IRekberinEscrow
    function hashRuling(Ruling calldata r) external view override returns (bytes32) {
        return _hashTypedDataV4(RekberinTypes.hash(r));
    }

    /// @inheritdoc IRekberinEscrow
    function hashSettlement(Settlement calldata s) external view override returns (bytes32) {
        return _hashTypedDataV4(RekberinTypes.hash(s));
    }

    /*//////////////////////////////////////////////////////////////
                               INTERNALS
    //////////////////////////////////////////////////////////////*/

    /// @dev Disputed <- Shipped or Delivered.
    function _openDispute(bytes32 dealId, Deal storage d, address openedBy, bytes32 reasonHash) private {
        d.disputedAt = _now();
        d.state = State.Disputed;

        emit DisputeOpened(dealId, openedBy, reasonHash);
    }

    /// @dev PanelReview <- Disputed or Ruled.
    function _startPanelReview(bytes32 dealId, Deal storage d, address by, ReviewReason reason) private {
        d.panelAt = _now();
        d.state = State.PanelReview;

        emit PanelReviewStarted(dealId, by, reason);
    }

    /// @dev Final: the seller is paid in full minus the fee snapshot taken at funding.
    function _release(bytes32 dealId, Deal storage d) private {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(d.amount, 0, d.feeBps);
        d.state = State.Released;
        d.buyerBps = 0;
        _credit(d, buyerAmount, sellerAmount, fee);

        emit DealReleased(dealId, sellerAmount, fee);
    }

    /// @dev Final: the buyer is refunded in full, so the fee is zero.
    function _refund(bytes32 dealId, Deal storage d) private {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) =
            RekberinTypes.split(d.amount, RekberinTypes.BPS, d.feeBps);
        d.state = State.Refunded;
        d.buyerBps = RekberinTypes.BPS;
        _credit(d, buyerAmount, sellerAmount, fee);

        emit DealRefunded(dealId, buyerAmount);
    }

    /// @dev Final: the amount is split by `buyerBps`. `rulingHash` is zero for settlements and the fallback.
    function _resolve(bytes32 dealId, Deal storage d, Resolution via, uint16 buyerBps, bytes32 rulingHash) private {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(d.amount, buyerBps, d.feeBps);
        d.state = State.Resolved;
        d.buyerBps = buyerBps;
        d.rulingHash = rulingHash;
        _credit(d, buyerAmount, sellerAmount, fee);

        emit DealResolved(dealId, via, buyerBps, buyerAmount, sellerAmount, fee, rulingHash);
    }

    /// @dev Moves a deal's amount from "locked" to "claimable". The three parts always sum to the
    ///      deal amount (RekberinTypes.split), and the only recipients are the buyer, the seller
    ///      and the treasury.
    function _credit(Deal storage d, uint256 buyerAmount, uint256 sellerAmount, uint256 fee) private {
        address token = d.token;
        uint256 amount = d.amount;

        totalLocked[token] -= amount;
        totalClaimable[token] += amount;

        if (buyerAmount != 0) claimable[token][d.buyer] += buyerAmount;
        if (sellerAmount != 0) claimable[token][d.seller] += sellerAmount;
        if (fee != 0) claimable[token][treasury] += fee;
    }

    /// @dev Recovers the signer of an oracle or Wasit message and requires it to hold `role`.
    function _recoverRoleSigner(bytes32 role, bytes32 structHash, bytes calldata signature)
        private
        view
        returns (address signer)
    {
        ECDSA.RecoverError err;
        // The third value only details the error for OpenZeppelin's own messages; every failure
        // becomes InvalidSignature (ADR-012).
        // slither-disable-next-line unused-return
        (signer, err,) = ECDSA.tryRecoverCalldata(_hashTypedDataV4(structHash), signature);
        if (err != ECDSA.RecoverError.NoError || !hasRole(role, signer)) revert InvalidSignature();
    }

    function _requireState(State current, State expected) private pure {
        if (current != expected) revert InvalidState(current);
    }

    /// @dev Active means funded and not final: Funded through PanelReview.
    function _requireActive(State current) private pure {
        if (current == State.None || current >= State.Released) revert InvalidState(current);
    }

    function _requireParty(Deal storage d) private view {
        if (msg.sender != d.buyer && msg.sender != d.seller) revert NotParty();
    }

    function _within(uint32 value, uint32 min, uint32 max) private pure returns (bool) {
        return value >= min && value <= max;
    }

    /// @dev Current block time as stored in a deal.
    function _now() private view returns (uint64) {
        // casting to 'uint64' is safe because a unix timestamp in seconds fits for 584 billion years
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp);
    }
}
