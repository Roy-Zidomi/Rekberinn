// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";

/// @notice Exposes the internal library functions to the tests.
contract RekberinTypesHarness {
    function split(uint256 amount, uint16 buyerBps, uint16 feeBps)
        external
        pure
        returns (uint256 buyerAmount, uint256 sellerAmount, uint256 fee)
    {
        return RekberinTypes.split(amount, buyerBps, feeBps);
    }

    function dealId(address seller, bytes32 dealRef) external pure returns (bytes32) {
        return RekberinTypes.dealId(seller, dealRef);
    }
}

contract RekberinTypesTest is Test {
    RekberinTypesHarness internal types;

    function setUp() public {
        types = new RekberinTypesHarness();
    }

    /// @dev The worked example of docs/03-DESAIN-KONTRAK.md: Rp1.000.000, 25% to the buyer, 1% fee.
    function test_Split_DocumentedExample() public view {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = types.split(100_000_000, 2_500, 100);

        assertEq(buyerAmount, 25_000_000, "buyer gets Rp250.000");
        assertEq(fee, 750_000, "fee is Rp7.500");
        assertEq(sellerAmount, 74_250_000, "seller gets Rp742.500");
    }

    function test_Split_ReleasePaysSellerMinusFee() public view {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = types.split(100_000_000, 0, 100);

        assertEq(buyerAmount, 0);
        assertEq(fee, 1_000_000);
        assertEq(sellerAmount, 99_000_000);
    }

    function test_Split_RefundHasNoFee() public view {
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = types.split(100_000_000, 10_000, 500);

        assertEq(buyerAmount, 100_000_000);
        assertEq(fee, 0);
        assertEq(sellerAmount, 0);
    }

    function test_Split_RoundingFavoursSellerOverFee() public view {
        // 99 units, 1% fee: floor(99 * 100 / 10000) = 0, so the seller keeps the dust.
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = types.split(99, 0, 100);

        assertEq(buyerAmount, 0);
        assertEq(fee, 0);
        assertEq(sellerAmount, 99);
    }

    function testFuzz_Split_PartsAlwaysSumToAmount(uint128 amount, uint16 buyerBps, uint16 feeBps) public view {
        buyerBps = uint16(bound(buyerBps, 0, RekberinTypes.BPS));
        feeBps = uint16(bound(feeBps, 0, RekberinTypes.MAX_FEE_BPS));

        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = types.split(amount, buyerBps, feeBps);

        assertEq(buyerAmount + sellerAmount + fee, amount, "conservation");
        assertLe(buyerAmount, amount, "buyer part is bounded by the amount");
        // INV-4: the fee never exceeds 5% of the seller part (the part left after the buyer share).
        assertLe(fee * RekberinTypes.BPS, (amount - buyerAmount) * RekberinTypes.MAX_FEE_BPS, "fee cap");
    }

    function test_DealId_MatchesAbiEncode() public view {
        address seller = address(0xA11CE);
        bytes32 dealRef = keccak256("deal-ref");

        assertEq(types.dealId(seller, dealRef), keccak256(abi.encode(seller, dealRef)));
    }

    function test_Constants() public pure {
        assertEq(RekberinTypes.BPS, 10_000);
        assertEq(RekberinTypes.MAX_FEE_BPS, 500);
        assertEq(RekberinTypes.WASIT_BPS_STEP, 2_500);
        assertEq(RekberinTypes.FALLBACK_BUYER_BPS, 5_000);
        assertEq(RekberinTypes.INVALID_SHIPMENT_REASON, keccak256("rekberin.reason.invalid_shipment"));
    }
}
