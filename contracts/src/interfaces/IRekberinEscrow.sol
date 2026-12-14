// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IRekberinEscrow
/// @notice Peer-to-peer escrow ("rekber") for Rekberin.
///         Escrowed funds can only ever be credited to the deal's buyer, the deal's seller,
///         or the fee treasury, following the state machine in docs/03-DESAIN-KONTRAK.md.
/// @dev    Non-upgradeable by design (ADR-001). Pull payments (ADR-002): every settlement
///         credits balances and users call withdraw(). The oracle and Wasit act through
///         EIP-712 messages that anyone may relay (ADR-003). Sellers sign offers (ADR-004).
interface IRekberinEscrow {
    /*//////////////////////////////////////////////////////////////
                                 TYPES
    //////////////////////////////////////////////////////////////*/

    /// @notice Deal lifecycle. Released, Refunded and Resolved are final and absorbing.
    enum State {
        None, // 0: deal does not exist
        Funded, // 1: buyer funds locked, waiting for shipment
        Shipped, // 2: seller marked shipped, waiting for a delivery attestation
        Delivered, // 3: oracle attested delivery, inspection window running
        Disputed, // 4: dispute open, waiting for a Wasit ruling
        Ruled, // 5: Wasit ruled, appeal window running
        PanelReview, // 6: appealed, referred by Wasit, or Wasit timed out
        Released, // 7: final, paid to seller minus fee
        Refunded, // 8: final, refunded in full to buyer
        Resolved // 9: final, split by Wasit, panel, settlement or fallback
    }

    /// @notice Why a deal entered PanelReview.
    enum ReviewReason {
        None,
        Appeal, // a party appealed a Wasit ruling
        WasitReferral, // Wasit referred the case instead of ruling
        RulingTimeout // Wasit did not rule within rulingTimeout
    }

    /// @notice Who decided the split of a Resolved deal.
    enum Resolution {
        None,
        Wasit,
        Panel,
        Settlement,
        Fallback
    }

    /// @notice Stored deal. Field order keeps the struct at 8 storage slots.
    struct Deal {
        address buyer;
        uint64 fundedAt;
        uint16 feeBps; // snapshot of the platform fee at funding
        State state;
        address seller;
        uint64 shippedAt;
        uint16 buyerBps; // buyer share of the latest ruling (Ruled, Resolved)
        address token;
        uint64 deliveredAt;
        uint128 amount;
        uint64 disputedAt;
        uint64 ruledAt;
        uint64 panelAt;
        uint32 shipWindow; // from the signed offer
        uint32 deliveryWindow; // from the signed offer
        uint32 inspectionWindow; // from the signed offer
        uint32 rulingTimeout; // snapshot of platform config at funding
        uint32 appealWindow; // snapshot of platform config at funding
        uint32 panelTimeout; // snapshot of platform config at funding
        bytes32 termsHash; // keccak256 of the canonical terms JSON
        bytes32 trackingHash; // HMAC of courier + tracking number (computed off-chain)
        bytes32 rulingHash; // keccak256 of the canonical ruling JSON
    }

    /// @notice Offer signed by the seller (EIP-712), submitted by the buyer in fund().
    /// @dev    dealId = keccak256(abi.encode(seller, dealRef)), so one offer funds at most one deal.
    struct Offer {
        address seller;
        address buyer; // address(0) = open offer, anyone may fund
        address token;
        uint256 amount; // token base units, must fit in uint128
        bytes32 dealRef; // random 32 bytes chosen by the API
        bytes32 termsHash;
        uint32 shipWindow;
        uint32 deliveryWindow;
        uint32 inspectionWindow;
        uint64 expiry; // unix seconds
    }

    /// @notice Delivery attestation signed by an ORACLE_ROLE key.
    struct DeliveryAttestation {
        bytes32 dealId;
        bytes32 trackingHash; // must equal the deal's trackingHash
        uint8 status; // 1 = Delivered, 2 = Invalid (opens a dispute)
        uint64 observedAt; // when the courier reported the status
        uint64 deadline; // message expiry, unix seconds
    }

    /// @notice Ruling signed by a WASIT_ROLE key.
    struct Ruling {
        bytes32 dealId;
        uint16 buyerBps; // share refunded to the buyer, multiple of 2_500
        bool escalate; // true = refer to the panel instead of ruling
        bytes32 rulingHash;
        uint64 deadline;
    }

    /// @notice Amicable settlement ("jalan damai") signed by both buyer and seller.
    struct Settlement {
        bytes32 dealId;
        uint16 buyerBps; // 0..10_000
        uint64 deadline;
    }

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event DealFunded(
        bytes32 indexed dealId,
        bytes32 indexed dealRef,
        address indexed buyer,
        address seller,
        address token,
        uint256 amount,
        bytes32 termsHash,
        uint16 feeBps
    );
    event DealShipped(bytes32 indexed dealId, bytes32 trackingHash);
    event DeliveryAttested(bytes32 indexed dealId, uint8 status, uint64 observedAt);
    event DisputeOpened(bytes32 indexed dealId, address indexed openedBy, bytes32 reasonHash);
    event RulingSubmitted(bytes32 indexed dealId, uint16 buyerBps, bytes32 rulingHash);
    event PanelReviewStarted(bytes32 indexed dealId, address indexed by, ReviewReason reason);
    event DealReleased(bytes32 indexed dealId, uint256 sellerAmount, uint256 fee);
    event DealRefunded(bytes32 indexed dealId, uint256 buyerAmount);
    event DealResolved(
        bytes32 indexed dealId,
        Resolution indexed via,
        uint16 buyerBps,
        uint256 buyerAmount,
        uint256 sellerAmount,
        uint256 fee,
        bytes32 rulingHash
    );
    event Withdrawn(address indexed token, address indexed account, uint256 amount);
    event TokenAllowed(address indexed token, bool allowed);
    event FeeUpdated(uint16 feeBps);
    event TreasuryUpdated(address treasury);
    event DisputeWindowsUpdated(uint32 rulingTimeout, uint32 appealWindow, uint32 panelTimeout);

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    error InvalidState(State current);
    error NotBuyer();
    error NotSeller();
    error NotParty();
    error TooEarly(uint64 availableAt);
    error TooLate(uint64 deadline);
    error OfferExpired();
    error OfferNotForCaller();
    error SelfDeal();
    error DealAlreadyExists();
    error InvalidSignature();
    error SignatureExpired();
    error TokenNotAllowed(address token);
    error InvalidAmount();
    error InvalidWindow();
    error InvalidBps();
    error InvalidFee();
    error InvalidDeliveryStatus();
    error TrackingAlreadyUsed();
    error TrackingMismatch();
    error TransferAmountMismatch();
    error NothingToWithdraw();
    error ZeroAddress();

    /*//////////////////////////////////////////////////////////////
                              BUYER ACTIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Lock `offer.amount` of `offer.token` from msg.sender into a new deal.
    /// @dev    Requires: seller signature valid (EOA or ERC-1271), offer not expired,
    ///         offer.buyer is zero or msg.sender, msg.sender != seller, token allowed,
    ///         windows within [minWindow, maxWindow], not paused, received amount == amount.
    ///         None -> Funded. Snapshots feeBps and the dispute windows.
    function fund(Offer calldata offer, bytes calldata sellerSig) external returns (bytes32 dealId);

    /// @notice Buyer pays the seller in full (minus fee). Any non-final state -> Released.
    function release(bytes32 dealId) external;

    /// @notice Buyer cancels when the seller did not ship in time.
    ///         Funded and block.timestamp >= fundedAt + shipWindow -> Refunded.
    function cancelUnshipped(bytes32 dealId) external;

    /*//////////////////////////////////////////////////////////////
                             SELLER ACTIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Funded and block.timestamp < fundedAt + shipWindow -> Shipped.
    ///         Reverts with TrackingAlreadyUsed if any deal used this trackingHash before.
    function markShipped(bytes32 dealId, bytes32 trackingHash) external;

    /// @notice Seller refunds the buyer in full, no fee. Any non-final state -> Refunded.
    function refund(bytes32 dealId) external;

    /*//////////////////////////////////////////////////////////////
                          DISPUTES (BOTH PARTIES)
    //////////////////////////////////////////////////////////////*/

    /// @notice Open a dispute.
    ///         Buyer:  Delivered and block.timestamp < deliveredAt + inspectionWindow.
    ///         Either: Shipped and block.timestamp >= shippedAt + deliveryWindow.
    ///         -> Disputed.
    function openDispute(bytes32 dealId, bytes32 reasonHash) external;

    /// @notice Appeal a Wasit ruling. Ruled and block.timestamp < ruledAt + appealWindow -> PanelReview.
    function appeal(bytes32 dealId) external;

    /// @notice Escalate when Wasit is silent.
    ///         Disputed and block.timestamp >= disputedAt + rulingTimeout -> PanelReview.
    function escalate(bytes32 dealId) external;

    /// @notice Amicable split signed by both parties. Any non-final state -> Resolved.
    function settle(Settlement calldata s, bytes calldata buyerSig, bytes calldata sellerSig) external;

    /*//////////////////////////////////////////////////////////////
                    SIGNED MESSAGES (ANYONE MAY RELAY)
    //////////////////////////////////////////////////////////////*/

    /// @notice Apply an oracle attestation. Shipped only; trackingHash must match.
    ///         status 1 -> Delivered. status 2 -> Disputed (reason INVALID_SHIPMENT_REASON).
    function submitDeliveryAttestation(DeliveryAttestation calldata a, bytes calldata oracleSig) external;

    /// @notice Apply a Wasit ruling. Disputed only.
    ///         escalate == false: buyerBps % 2_500 == 0 required -> Ruled.
    ///         escalate == true:  -> PanelReview (reason WasitReferral).
    function submitRuling(Ruling calldata r, bytes calldata wasitSig) external;

    /*//////////////////////////////////////////////////////////////
                                 PANEL
    //////////////////////////////////////////////////////////////*/

    /// @notice Final decision by PANEL_ROLE. PanelReview -> Resolved. buyerBps in 0..10_000.
    function resolveByPanel(bytes32 dealId, uint16 buyerBps, bytes32 rulingHash) external;

    /*//////////////////////////////////////////////////////////////
                    PERMISSIONLESS TIMEOUTS (KEEPER)
    //////////////////////////////////////////////////////////////*/

    /// @notice Delivered and block.timestamp >= deliveredAt + inspectionWindow -> Released.
    function finalizeAfterInspection(bytes32 dealId) external;

    /// @notice Ruled and block.timestamp >= ruledAt + appealWindow -> Resolved (via Wasit).
    function finalizeRuling(bytes32 dealId) external;

    /// @notice PanelReview and block.timestamp >= panelAt + panelTimeout -> Resolved 50:50 (via Fallback).
    function forceSplit(bytes32 dealId) external;

    /*//////////////////////////////////////////////////////////////
                                 FUNDS
    //////////////////////////////////////////////////////////////*/

    /// @notice Transfer msg.sender's whole claimable balance of `token`.
    function withdraw(address token) external returns (uint256 amount);

    /*//////////////////////////////////////////////////////////////
                         ADMIN (DEFAULT_ADMIN_ROLE)
    //////////////////////////////////////////////////////////////*/

    function setTokenAllowed(address token, bool allowed) external;

    /// @notice Applies to deals funded after the call only. Reverts above MAX_FEE_BPS.
    function setFeeBps(uint16 newFeeBps) external;

    function setTreasury(address newTreasury) external;

    /// @notice Applies to deals funded after the call only. Each value within [minWindow, maxWindow].
    function setDisputeWindows(uint32 rulingTimeout, uint32 appealWindow, uint32 panelTimeout) external;

    /// @notice PAUSER_ROLE. Pausing blocks fund() only; every existing deal keeps all its exits.
    function pause() external;

    function unpause() external;

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    function getDeal(bytes32 dealId) external view returns (Deal memory);

    function computeDealId(address seller, bytes32 dealRef) external pure returns (bytes32);

    function claimable(address token, address account) external view returns (uint256);

    /// @notice Sum of amounts held by non-final deals, per token.
    function totalLocked(address token) external view returns (uint256);

    /// @notice Sum of credited but not yet withdrawn balances, per token.
    function totalClaimable(address token) external view returns (uint256);

    function tokenAllowed(address token) external view returns (bool);

    function trackingUsed(bytes32 trackingHash) external view returns (bool);

    function feeBps() external view returns (uint16);

    function treasury() external view returns (address);

    function minWindow() external view returns (uint32);

    function maxWindow() external view returns (uint32);

    function disputeWindows() external view returns (uint32 rulingTimeout, uint32 appealWindow, uint32 panelTimeout);

    /// @notice EIP-712 digests, exposed so off-chain signers can be tested against the contract.
    function hashOffer(Offer calldata offer) external view returns (bytes32);

    function hashDeliveryAttestation(DeliveryAttestation calldata a) external view returns (bytes32);

    function hashRuling(Ruling calldata r) external view returns (bytes32);

    function hashSettlement(Settlement calldata s) external view returns (bytes32);

    function ORACLE_ROLE() external view returns (bytes32);

    function WASIT_ROLE() external view returns (bytes32);

    function PANEL_ROLE() external view returns (bytes32);

    function PAUSER_ROLE() external view returns (bytes32);
}
