// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRekberinEscrow} from "../interfaces/IRekberinEscrow.sol";

/// @title RekberinTypes
/// @notice Constants and EIP-712 struct hashes shared by the escrow, its tests and off-chain signers.
/// @dev    Domain: name "Rekberin", version "1", chainId, verifyingContract = escrow address.
///         The type strings below are the single source of truth; packages/shared mirrors them.
library RekberinTypes {
    uint16 internal constant BPS = 10_000;
    uint16 internal constant MAX_FEE_BPS = 500; // 5%, hard cap
    uint16 internal constant WASIT_BPS_STEP = 2_500; // Wasit may only rule 0/25/50/75/100%
    uint16 internal constant FALLBACK_BUYER_BPS = 5_000; // forceSplit after panel timeout

    uint8 internal constant DELIVERY_DELIVERED = 1;
    uint8 internal constant DELIVERY_INVALID = 2;

    string internal constant EIP712_NAME = "Rekberin";
    string internal constant EIP712_VERSION = "1";

    bytes32 internal constant OFFER_TYPEHASH = keccak256(
        "Offer(address seller,address buyer,address token,uint256 amount,bytes32 dealRef,bytes32 termsHash,uint32 shipWindow,uint32 deliveryWindow,uint32 inspectionWindow,uint64 expiry)"
    );

    bytes32 internal constant DELIVERY_ATTESTATION_TYPEHASH =
        keccak256("DeliveryAttestation(bytes32 dealId,bytes32 trackingHash,uint8 status,uint64 observedAt,uint64 deadline)");

    bytes32 internal constant RULING_TYPEHASH =
        keccak256("Ruling(bytes32 dealId,uint16 buyerBps,bool escalate,bytes32 rulingHash,uint64 deadline)");

    bytes32 internal constant SETTLEMENT_TYPEHASH = keccak256("Settlement(bytes32 dealId,uint16 buyerBps,uint64 deadline)");

    /// @dev reasonHash recorded when the oracle reports an invalid shipment.
    bytes32 internal constant INVALID_SHIPMENT_REASON = keccak256("rekberin.reason.invalid_shipment");

    function dealId(address seller, bytes32 dealRef) internal pure returns (bytes32) {
        return keccak256(abi.encode(seller, dealRef));
    }

    function hash(IRekberinEscrow.Offer calldata o) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                OFFER_TYPEHASH,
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
    }

    function hash(IRekberinEscrow.DeliveryAttestation calldata a) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(DELIVERY_ATTESTATION_TYPEHASH, a.dealId, a.trackingHash, a.status, a.observedAt, a.deadline)
        );
    }

    function hash(IRekberinEscrow.Ruling calldata r) internal pure returns (bytes32) {
        return keccak256(abi.encode(RULING_TYPEHASH, r.dealId, r.buyerBps, r.escalate, r.rulingHash, r.deadline));
    }

    function hash(IRekberinEscrow.Settlement calldata s) internal pure returns (bytes32) {
        return keccak256(abi.encode(SETTLEMENT_TYPEHASH, s.dealId, s.buyerBps, s.deadline));
    }

    /// @notice Split `amount` for a buyer share in basis points. The three parts always sum to `amount`.
    /// @dev    Fee applies to the seller part only; rounding favours the seller over the fee.
    function split(uint256 amount, uint16 buyerBps, uint16 feeBps)
        internal
        pure
        returns (uint256 buyerAmount, uint256 sellerAmount, uint256 fee)
    {
        buyerAmount = (amount * buyerBps) / BPS;
        uint256 sellerGross = amount - buyerAmount;
        fee = (sellerGross * feeBps) / BPS;
        sellerAmount = sellerGross - fee;
    }
}
