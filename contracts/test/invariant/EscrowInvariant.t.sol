// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/console.sol";

import {MockIDR} from "../../src/MockIDR.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {BaseTest} from "../Base.t.sol";
import {EscrowHandler} from "./EscrowHandler.sol";

/// @notice INV-1 to INV-7 of docs/03 "Invariant wajib" under random multi-actor call sequences with
///         time moving forward. Profile `default` runs 256 sequences, profile `ci` 10,000
///         (FOUNDRY_PROFILE=ci forge test). Set INVARIANT_SUMMARY=true to log what each sequence did.
contract EscrowInvariantTest is BaseTest {
    EscrowHandler internal handler;
    MockIDR internal tokenB;
    address internal treasuryB = makeAddr("treasury-b");

    function setUp() public override {
        super.setUp();
        tokenB = new MockIDR();
        vm.prank(admin);
        escrow.setTokenAllowed(address(tokenB), true);

        handler = new EscrowHandler(
            EscrowHandler.Config({
                escrow: escrow,
                tokenA: token,
                tokenB: tokenB,
                admin: admin,
                panel: panel,
                stranger: stranger,
                treasuryA: treasury,
                treasuryB: treasuryB,
                oracleKey: oracleKey,
                wasitKey: wasitKey
            })
        );

        bytes4[] memory selectors = new bytes4[](6);
        selectors[0] = EscrowHandler.fund.selector;
        selectors[1] = EscrowHandler.advance.selector;
        selectors[2] = EscrowHandler.exit.selector;
        selectors[3] = EscrowHandler.withdraw.selector;
        selectors[4] = EscrowHandler.warp.selector;
        selectors[5] = EscrowHandler.adminAction.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /*//////////////////////////////////////////////////////////////
                         CHECKED AFTER EVERY CALL
    //////////////////////////////////////////////////////////////*/

    /// @dev INV-1 for each token, plus exact bookkeeping: the balance is what is locked, what is
    ///      claimable and what was sent to the escrow outside fund().
    function invariant_INV1_solvency() public view {
        _assertTokenSolvent(token);
        _assertTokenSolvent(tokenB);
    }

    /// @dev INV-2, INV-3, INV-4, INV-5 and INV-7 as checked by the handler at the moment of each call.
    function invariant_noViolationAtCallTime() public view {
        uint256 count = handler.violationCount();
        assertEq(count, 0, count == 0 ? "" : handler.violations(0));
    }

    /// @dev INV-3: a recorded final state never changes. INV-7: each tracking hash belongs to one deal.
    function invariant_INV3_INV7_perDeal() public view {
        uint256 count = handler.dealCount();
        for (uint256 i = 0; i < count; i++) {
            bytes32 dealId = handler.dealIds(i);
            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);

            IRekberinEscrow.State recorded = handler.recordedFinalState(dealId);
            if (recorded != IRekberinEscrow.State.None) {
                assertEq(uint8(d.state), uint8(recorded), "INV-3: a final state changed");
            } else {
                assertFalse(_isFinal(d.state), "a deal became final outside the handler's view");
            }

            if (d.trackingHash != bytes32(0)) {
                assertEq(handler.trackingOwner(d.trackingHash), dealId, "INV-7: tracking hash shared by two deals");
                assertTrue(escrow.trackingUsed(d.trackingHash), "used tracking hash not recorded");
            }
        }
    }

    /// @dev INV-5 globally: all claimable funds belong to accounts that took part in some deal.
    function invariant_INV5_creditsOnlyToDealAccounts() public view {
        address[] memory accounts = handler.creditAccounts();
        MockIDR[2] memory tokens = [token, tokenB];
        for (uint256 t = 0; t < tokens.length; t++) {
            uint256 sum;
            for (uint256 i = 0; i < accounts.length; i++) {
                sum += escrow.claimable(address(tokens[t]), accounts[i]);
            }
            assertEq(escrow.totalClaimable(address(tokens[t])), sum, "INV-5: credit outside the deal accounts");
        }
    }

    /*//////////////////////////////////////////////////////////////
                           AT THE END OF A RUN
    //////////////////////////////////////////////////////////////*/

    /// @dev INV-6: from wherever the sequence left them, every deal reaches a final state with time and
    ///      the parties' own actions alone (no oracle, Wasit or panel), even while fund() is paused.
    ///      Then everyone withdraws, and the escrow keeps only what was sent to it outside fund().
    function afterInvariant() public {
        vm.warp(handler.currentTime());
        uint256 count = handler.dealCount();
        for (uint256 i = 0; i < count; i++) {
            _driveToFinal(handler.dealIds(i));
        }
        assertEq(escrow.totalLocked(address(token)), 0, "INV-6: funds left locked");
        assertEq(escrow.totalLocked(address(tokenB)), 0, "INV-6: funds left locked");

        _withdrawEverything(token);
        _withdrawEverything(tokenB);
        _logSummary();
    }

    function _driveToFinal(bytes32 dealId) internal {
        for (uint256 step = 0; step < 4; step++) {
            IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
            if (_isFinal(d.state)) return;

            if (d.state == IRekberinEscrow.State.Funded) {
                _warpTo(d.fundedAt + d.shipWindow);
                vm.prank(d.buyer);
                escrow.cancelUnshipped(dealId);
            } else if (d.state == IRekberinEscrow.State.Shipped) {
                _warpTo(d.shippedAt + d.deliveryWindow);
                vm.prank(d.buyer);
                escrow.openDispute(dealId, REASON_HASH);
            } else if (d.state == IRekberinEscrow.State.Delivered) {
                _warpTo(d.deliveredAt + d.inspectionWindow);
                vm.prank(stranger);
                escrow.finalizeAfterInspection(dealId);
            } else if (d.state == IRekberinEscrow.State.Disputed) {
                _warpTo(d.disputedAt + d.rulingTimeout);
                vm.prank(d.seller);
                escrow.escalate(dealId);
            } else if (d.state == IRekberinEscrow.State.Ruled) {
                _warpTo(d.ruledAt + d.appealWindow);
                vm.prank(stranger);
                escrow.finalizeRuling(dealId);
            } else {
                _warpTo(d.panelAt + d.panelTimeout);
                vm.prank(stranger);
                escrow.forceSplit(dealId);
            }
        }
        assertTrue(_isFinal(_state(dealId)), "INV-6: deal did not reach a final state");
    }

    function _withdrawEverything(MockIDR t) internal {
        address[] memory accounts = handler.creditAccounts();
        for (uint256 i = 0; i < accounts.length; i++) {
            if (escrow.claimable(address(t), accounts[i]) == 0) continue;
            vm.prank(accounts[i]);
            escrow.withdraw(address(t));
        }
        assertEq(escrow.totalClaimable(address(t)), 0, "credits left after everyone withdrew");
        assertEq(t.balanceOf(address(escrow)), handler.ghostDonated(address(t)), "escrow kept deal funds");
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _assertTokenSolvent(MockIDR t) internal view {
        uint256 balance = t.balanceOf(address(escrow));
        uint256 locked = escrow.totalLocked(address(t));
        uint256 owed = escrow.totalClaimable(address(t));
        assertGe(balance, locked + owed, "INV-1: escrow holds less than it owes");
        assertEq(balance, locked + owed + handler.ghostDonated(address(t)), "escrow balance bookkeeping");
        assertEq(locked, handler.ghostLocked(address(t)), "totalLocked differs from the active deals");
    }

    function _isFinal(IRekberinEscrow.State state) internal pure returns (bool) {
        return state == IRekberinEscrow.State.Released || state == IRekberinEscrow.State.Refunded
            || state == IRekberinEscrow.State.Resolved;
    }

    function _warpTo(uint256 timestamp) internal {
        if (timestamp > block.timestamp) vm.warp(timestamp);
    }

    function _logSummary() internal view {
        if (!vm.envOr("INVARIANT_SUMMARY", false)) return;
        string[16] memory actions = [
            "fund",
            "markShipped",
            "cancelUnshipped",
            "attest",
            "openDispute",
            "finalizeAfterInspection",
            "submitRuling",
            "escalate",
            "appeal",
            "finalizeRuling",
            "resolveByPanel",
            "forceSplit",
            "release",
            "refund",
            "settle",
            "withdraw"
        ];
        for (uint256 i = 0; i < actions.length; i++) {
            console.log(actions[i], handler.successes(actions[i]));
        }
    }
}
