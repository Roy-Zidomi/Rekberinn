// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";

import {MockIDR} from "../../src/MockIDR.sol";
import {RekberinEscrow} from "../../src/RekberinEscrow.sol";
import {IRekberinEscrow} from "../../src/interfaces/IRekberinEscrow.sol";
import {RekberinTypes} from "../../src/libraries/RekberinTypes.sol";

/// @notice Invariant handler. Calls every public escrow function with random, mostly well-formed
///         arguments as buyers, sellers, the oracle, Wasit, the panel, the admin and strangers,
///         while time moves forward.
///
///         advance() moves one deal up to three steps along the transitions open in its state (docs/03
///         "Tabel transisi"), preferring the deal furthest along, so that sequences reach Ruled and
///         PanelReview. A timeout step first waits until one second before, exactly at, or one second
///         after its limit, so both sides of every edge are also hit here. One pick in eight targets
///         any deal, final ones included, to keep probing INV-3.
/// @dev    Checks that need the moment of a call (INV-2, INV-3, INV-4, INV-5, INV-7) are recorded as
///         violations instead of asserted: a failing assertion inside a handler is only a revert,
///         which the invariant runner ignores (fail_on_revert = false).
contract EscrowHandler is CommonBase, StdCheats, StdUtils {
    struct Config {
        RekberinEscrow escrow;
        MockIDR tokenA;
        MockIDR tokenB;
        address admin;
        address panel;
        address stranger;
        address treasuryA;
        address treasuryB;
        uint256 oracleKey;
        uint256 wasitKey;
    }

    /// @dev A deal and the credits of everyone it may pay, read just before a call.
    struct Before {
        IRekberinEscrow.Deal deal;
        address treasury;
        uint256 buyerCredit;
        uint256 sellerCredit;
        uint256 treasuryCredit;
        uint256 totalClaimable;
    }

    /// @dev Buyers and sellers come from one pool, so an account is a buyer in one deal and a seller
    ///      in another: credits must still reach the right deal's parties only.
    uint256 public constant PARTY_COUNT = 4;

    uint256 internal constant MIN_WINDOW = 60;
    /// @dev Below the escrow's 30-day maximum, so that windows also expire between steps.
    uint256 internal constant MAX_WINDOW = 6 hours;
    uint256 internal constant MAX_AMOUNT = 1e24;
    uint256 internal constant ENDLESS_BALANCE = 1e30;
    /// @dev A small pool of tracking numbers, so deals keep trying to reuse one (INV-7).
    uint256 internal constant TRACKING_POOL = 32;
    /// @dev Bit mask of the six non-final states (Funded = 1 ... PanelReview = 6).
    uint256 internal constant ACTIVE = 0x7e;

    RekberinEscrow public immutable escrow;
    MockIDR public immutable tokenA;
    MockIDR public immutable tokenB;
    address public immutable admin;
    address public immutable panel;
    address public immutable stranger;
    address public immutable treasuryA;
    address public immutable treasuryB;
    uint256 internal immutable oracleKey;
    uint256 internal immutable wasitKey;

    address[PARTY_COUNT] public parties;
    mapping(address party => uint256 key) internal keyOf;

    bytes32[] public dealIds;
    mapping(bytes32 dealId => IRekberinEscrow.State state) public recordedFinalState;
    mapping(bytes32 trackingHash => bytes32 dealId) public trackingOwner;
    mapping(address token => uint256 amount) public ghostLocked;
    mapping(address token => uint256 amount) public ghostDonated;
    string[] public violations;

    /// @dev The handler's clock. Every action starts here, and it only moves forward.
    uint256 public currentTime;

    /// @dev Campaign summary: successful calls per escrow function and arrivals in each state.
    mapping(string action => uint256 count) public successes;
    uint256[10] public arrivals;

    uint256 internal dealRefNonce;

    constructor(Config memory c) {
        escrow = c.escrow;
        tokenA = c.tokenA;
        tokenB = c.tokenB;
        admin = c.admin;
        panel = c.panel;
        stranger = c.stranger;
        treasuryA = c.treasuryA;
        treasuryB = c.treasuryB;
        oracleKey = c.oracleKey;
        wasitKey = c.wasitKey;
        currentTime = block.timestamp;

        for (uint256 i = 0; i < PARTY_COUNT; i++) {
            (address party, uint256 key) = makeAddrAndKey(string.concat("party-", vm.toString(i)));
            parties[i] = party;
            keyOf[party] = key;
            _endow(c.tokenA, party, address(c.escrow));
            _endow(c.tokenB, party, address(c.escrow));
        }
    }

    modifier atCurrentTime() {
        vm.warp(currentTime);
        _;
    }

    /*//////////////////////////////////////////////////////////////
                                ACTIONS
    //////////////////////////////////////////////////////////////*/

    function fund(uint256 buyerSeed, uint256 sellerSeed, uint256 amountSeed, uint256 windowSeed, uint256 flags)
        external
        atCurrentTime
    {
        address buyer = _party(buyerSeed);
        address seller = _party(sellerSeed);
        if (seller == buyer) seller = _party(sellerSeed % PARTY_COUNT + 1);
        uint256 nonce = ++dealRefNonce;

        IRekberinEscrow.Offer memory offer = IRekberinEscrow.Offer({
            seller: seller,
            buyer: flags % 2 == 0 ? address(0) : buyer,
            token: address((flags >> 1) % 2 == 0 ? tokenA : tokenB),
            amount: _bound(amountSeed, 1, MAX_AMOUNT),
            dealRef: keccak256(abi.encode("invariant-deal", nonce)),
            termsHash: keccak256(abi.encode("invariant-terms", nonce)),
            shipWindow: _window(windowSeed),
            deliveryWindow: _window(windowSeed >> 64),
            inspectionWindow: _window(windowSeed >> 128),
            expiry: uint64(block.timestamp + 1 hours)
        });
        bytes memory sig = _sign(keyOf[seller], escrow.hashOffer(offer));

        vm.prank(buyer);
        try escrow.fund(offer, sig) returns (bytes32 dealId) {
            if (dealId != RekberinTypes.dealId(seller, offer.dealRef)) _violation("fund returned another deal id");
            dealIds.push(dealId);
            ghostLocked[offer.token] += offer.amount;
            successes["fund"]++;
            arrivals[uint8(IRekberinEscrow.State.Funded)]++;
        } catch {}
    }

    /// @dev Moves one deal forward by one to three steps.
    function advance(uint256 dealSeed, uint256 choiceSeed, uint256 callerSeed) external atCurrentTime {
        (bool found, bytes32 dealId) = _pickToAdvance(dealSeed);
        if (!found) return;
        uint256 steps = 1 + choiceSeed % 3;
        for (uint256 i = 0; i < steps; i++) {
            _step(dealId, uint256(keccak256(abi.encode(choiceSeed, i))), callerSeed >> (i * 8));
        }
    }

    /// @dev The ways the parties end a deal early: release, refund, settlement, or cancelling a deal
    ///      the seller did not ship in time.
    function exit(uint256 dealSeed, uint256 choiceSeed, uint256 callerSeed) external atCurrentTime {
        (bool found, bytes32 dealId) = _pick(dealSeed, ACTIVE);
        if (!found) return;
        Before memory b = _before(dealId);
        uint256 choice = choiceSeed % 4;
        if (choice == 0) _release(dealId, b, callerSeed);
        else if (choice == 1) _refund(dealId, b, callerSeed);
        else if (choice == 2) _settle(dealId, b, choiceSeed >> 8, callerSeed);
        else _cancelUnshipped(dealId, b, choiceSeed >> 8, callerSeed, false);
    }

    function withdraw(uint256 accountSeed, bool useTokenB) external atCurrentTime {
        address account = _account(accountSeed);
        MockIDR token = useTokenB ? tokenB : tokenA;
        uint256 owed = escrow.claimable(address(token), account);
        uint256 balanceBefore = token.balanceOf(account);

        vm.prank(account);
        try escrow.withdraw(address(token)) returns (uint256 paid) {
            if (paid != owed || token.balanceOf(account) != balanceBefore + owed) {
                _violation("withdraw paid a different amount");
            }
            if (escrow.claimable(address(token), account) != 0) _violation("withdraw left a credit behind");
            successes["withdraw"]++;
        } catch {
            if (owed != 0) _violation("withdraw failed while funds were owed");
        }
    }

    /// @dev Half the jumps stay under ten minutes, so short windows such as the five-minute appeal
    ///      window can still be met; the other half go up to four hours, so long ones expire.
    function warp(uint256 secondsSeed) external {
        uint256 maxJump = secondsSeed % 2 == 0 ? 10 minutes : 4 hours;
        currentTime += _bound(secondsSeed >> 1, 1, maxJump);
        vm.warp(currentTime);
    }

    /// @dev Admin changes never touch escrowed funds; a plain transfer to the escrow only adds to it.
    function adminAction(uint256 actionSeed, uint256 valueSeed) external atCurrentTime {
        uint256 action = actionSeed % 5;
        if (action == 0) {
            bool paused = escrow.paused();
            vm.prank(admin);
            if (paused) escrow.unpause();
            else escrow.pause();
        } else if (action == 1) {
            vm.prank(admin);
            escrow.setFeeBps(uint16(_bound(valueSeed, 0, RekberinTypes.MAX_FEE_BPS)));
        } else if (action == 2) {
            vm.prank(admin);
            escrow.setDisputeWindows(_window(valueSeed), _window(valueSeed >> 64), _window(valueSeed >> 128));
        } else if (action == 3) {
            address next = escrow.treasury() == treasuryA ? treasuryB : treasuryA;
            vm.prank(admin);
            escrow.setTreasury(next);
        } else {
            _donate(valueSeed);
        }
    }

    /*//////////////////////////////////////////////////////////////
                                 STEPS
    //////////////////////////////////////////////////////////////*/

    /// @dev One transition of the current state, chosen at random among those docs/03 allows there.
    function _step(bytes32 dealId, uint256 seed, uint256 callerSeed) private {
        Before memory b = _before(dealId);
        IRekberinEscrow.State state = b.deal.state;
        uint256 roll = seed % 100;
        seed >>= 8;

        if (state == IRekberinEscrow.State.Funded) {
            if (roll < 85) _markShipped(dealId, b, seed, callerSeed);
            else _cancelUnshipped(dealId, b, seed, callerSeed, true);
        } else if (state == IRekberinEscrow.State.Shipped) {
            if (roll < 55) _attest(dealId, b, RekberinTypes.DELIVERY_DELIVERED, callerSeed);
            else if (roll < 70) _attest(dealId, b, RekberinTypes.DELIVERY_INVALID, callerSeed);
            else _openDispute(dealId, b, seed, callerSeed);
        } else if (state == IRekberinEscrow.State.Delivered) {
            if (roll < 60) _openDispute(dealId, b, seed, callerSeed);
            else _finalizeAfterInspection(dealId, b, seed, callerSeed);
        } else if (state == IRekberinEscrow.State.Disputed) {
            if (roll < 60) _submitRuling(dealId, b, seed, callerSeed);
            else _escalate(dealId, b, seed, callerSeed);
        } else if (state == IRekberinEscrow.State.Ruled) {
            if (roll < 50) _appeal(dealId, b, seed, callerSeed);
            else _finalizeRuling(dealId, b, seed, callerSeed);
        } else if (state == IRekberinEscrow.State.PanelReview) {
            if (roll < 50) _resolveByPanel(dealId, b, seed, callerSeed);
            else _forceSplit(dealId, b, seed, callerSeed);
        } else {
            _probeFinal(dealId, b, seed, callerSeed);
        }
    }

    function _markShipped(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        bytes32 trackingHash = keccak256(abi.encode("invariant-tracking", seed % TRACKING_POOL));
        bytes32 previousOwner = trackingOwner[trackingHash];
        vm.prank(_usually(callerSeed, b.deal.seller));
        try escrow.markShipped(dealId, trackingHash) {
            if (previousOwner != bytes32(0)) _violation("INV-7: a tracking hash was accepted twice");
            trackingOwner[trackingHash] = dealId;
            _after(dealId, b, "markShipped");
        } catch {}
    }

    function _cancelUnshipped(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed, bool wait) private {
        if (wait) _waitFor(b.deal.fundedAt + b.deal.shipWindow, seed);
        vm.prank(_usually(callerSeed, b.deal.buyer));
        try escrow.cancelUnshipped(dealId) {
            _after(dealId, b, "cancelUnshipped");
        } catch {}
    }

    function _attest(bytes32 dealId, Before memory b, uint8 status, uint256 relayerSeed) private {
        IRekberinEscrow.DeliveryAttestation memory a = IRekberinEscrow.DeliveryAttestation({
            dealId: dealId,
            trackingHash: b.deal.trackingHash,
            status: status,
            observedAt: uint64(block.timestamp),
            deadline: uint64(block.timestamp + 1 hours)
        });
        bytes memory sig = _sign(oracleKey, escrow.hashDeliveryAttestation(a));
        vm.prank(_anyone(relayerSeed));
        try escrow.submitDeliveryAttestation(a, sig) {
            _after(dealId, b, "attest");
        } catch {}
    }

    /// @dev From Shipped the dispute is about a parcel that has not arrived: wait for the delivery
    ///      deadline, then either party may open it. From Delivered only the buyer may, during inspection.
    function _openDispute(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        address party = b.deal.buyer;
        if (b.deal.state == IRekberinEscrow.State.Shipped) {
            _waitFor(b.deal.shippedAt + b.deal.deliveryWindow, seed);
            if ((seed >> 8) % 2 == 1) party = b.deal.seller;
        }
        bytes32 reasonHash = keccak256(abi.encode("invariant-reason", seed));
        vm.prank(_usually(callerSeed, party));
        try escrow.openDispute(dealId, reasonHash) {
            _after(dealId, b, "openDispute");
        } catch {}
    }

    function _finalizeAfterInspection(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        _waitFor(b.deal.deliveredAt + b.deal.inspectionWindow, seed);
        vm.prank(_anyone(callerSeed));
        try escrow.finalizeAfterInspection(dealId) {
            _after(dealId, b, "finalizeAfterInspection");
        } catch {}
    }

    function _submitRuling(bytes32 dealId, Before memory b, uint256 seed, uint256 relayerSeed) private {
        IRekberinEscrow.Ruling memory r = IRekberinEscrow.Ruling({
            dealId: dealId,
            buyerBps: uint16(seed % 5) * RekberinTypes.WASIT_BPS_STEP,
            // One ruling in five refers the case to the panel.
            escalate: (seed >> 8) % 5 == 0,
            rulingHash: keccak256(abi.encode("invariant-ruling", seed)),
            deadline: uint64(block.timestamp + 1 hours)
        });
        bytes memory sig = _sign(wasitKey, escrow.hashRuling(r));
        vm.prank(_anyone(relayerSeed));
        try escrow.submitRuling(r, sig) {
            _after(dealId, b, "submitRuling");
        } catch {}
    }

    function _escalate(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        _waitFor(b.deal.disputedAt + b.deal.rulingTimeout, seed);
        vm.prank(_usually(callerSeed, (seed >> 8) % 2 == 0 ? b.deal.buyer : b.deal.seller));
        try escrow.escalate(dealId) {
            _after(dealId, b, "escalate");
        } catch {}
    }

    function _appeal(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        vm.prank(_usually(callerSeed, seed % 2 == 0 ? b.deal.buyer : b.deal.seller));
        try escrow.appeal(dealId) {
            _after(dealId, b, "appeal");
        } catch {}
    }

    function _finalizeRuling(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        _waitFor(b.deal.ruledAt + b.deal.appealWindow, seed);
        vm.prank(_anyone(callerSeed));
        try escrow.finalizeRuling(dealId) {
            _after(dealId, b, "finalizeRuling");
        } catch {}
    }

    function _resolveByPanel(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        uint16 buyerBps = uint16(_bound(seed, 0, RekberinTypes.BPS));
        bytes32 rulingHash = keccak256(abi.encode("invariant-panel", seed));
        vm.prank(_usually(callerSeed, panel));
        try escrow.resolveByPanel(dealId, buyerBps, rulingHash) {
            _after(dealId, b, "resolveByPanel");
        } catch {}
    }

    function _forceSplit(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        _waitFor(b.deal.panelAt + b.deal.panelTimeout, seed);
        vm.prank(_anyone(callerSeed));
        try escrow.forceSplit(dealId) {
            _after(dealId, b, "forceSplit");
        } catch {}
    }

    function _release(bytes32 dealId, Before memory b, uint256 callerSeed) private {
        vm.prank(_usually(callerSeed, b.deal.buyer));
        try escrow.release(dealId) {
            _after(dealId, b, "release");
        } catch {}
    }

    function _refund(bytes32 dealId, Before memory b, uint256 callerSeed) private {
        vm.prank(_usually(callerSeed, b.deal.seller));
        try escrow.refund(dealId) {
            _after(dealId, b, "refund");
        } catch {}
    }

    function _settle(bytes32 dealId, Before memory b, uint256 bpsSeed, uint256 relayerSeed) private {
        IRekberinEscrow.Settlement memory s = IRekberinEscrow.Settlement({
            dealId: dealId,
            buyerBps: uint16(_bound(bpsSeed, 0, RekberinTypes.BPS)),
            deadline: uint64(block.timestamp + 1 hours)
        });
        bytes32 digest = escrow.hashSettlement(s);
        bytes memory buyerSig = _sign(keyOf[b.deal.buyer], digest);
        bytes memory sellerSig = _sign(keyOf[b.deal.seller], digest);
        vm.prank(_anyone(relayerSeed));
        try escrow.settle(s, buyerSig, sellerSig) {
            _after(dealId, b, "settle");
        } catch {}
    }

    /// @dev A deal that is already final must reject everything; _after reports a call that succeeds.
    function _probeFinal(bytes32 dealId, Before memory b, uint256 seed, uint256 callerSeed) private {
        uint256 choice = seed % 4;
        if (choice == 0) _release(dealId, b, callerSeed);
        else if (choice == 1) _refund(dealId, b, callerSeed);
        else if (choice == 2) _settle(dealId, b, seed >> 8, callerSeed);
        else _forceSplit(dealId, b, seed >> 8, callerSeed);
    }

    /*//////////////////////////////////////////////////////////////
                              GHOST CHECKS
    //////////////////////////////////////////////////////////////*/

    function _before(bytes32 dealId) private view returns (Before memory b) {
        b.deal = escrow.getDeal(dealId);
        b.treasury = escrow.treasury();
        b.buyerCredit = escrow.claimable(b.deal.token, b.deal.buyer);
        b.sellerCredit = escrow.claimable(b.deal.token, b.deal.seller);
        b.treasuryCredit = escrow.claimable(b.deal.token, b.treasury);
        b.totalClaimable = escrow.totalClaimable(b.deal.token);
    }

    /// @dev Runs after every successful call on a deal.
    function _after(bytes32 dealId, Before memory b, string memory action) private {
        successes[action]++;
        IRekberinEscrow.Deal memory d = escrow.getDeal(dealId);
        arrivals[uint8(d.state)]++;

        if (_isFinal(b.deal.state)) _violation("INV-3: a final deal accepted a call");
        if (_isFinal(d.state)) _checkPayout(dealId, b, d);
        else if (escrow.totalClaimable(d.token) != b.totalClaimable) _violation("credit while the deal is active");
    }

    /// @dev INV-2, INV-4 and INV-5 at the moment a deal becomes final.
    function _checkPayout(bytes32 dealId, Before memory b, IRekberinEscrow.Deal memory d) private {
        recordedFinalState[dealId] = d.state;
        if (ghostLocked[d.token] < d.amount) _violation("more unlocked than was locked");
        else ghostLocked[d.token] -= d.amount;

        uint256 toBuyer = _gain(escrow.claimable(d.token, d.buyer), b.buyerCredit);
        uint256 toSeller = _gain(escrow.claimable(d.token, d.seller), b.sellerCredit);
        uint256 toTreasury = _gain(escrow.claimable(d.token, b.treasury), b.treasuryCredit);

        if (toBuyer + toSeller + toTreasury != d.amount) _violation("INV-2: the parts do not add up to the amount");
        if (_gain(escrow.totalClaimable(d.token), b.totalClaimable) != d.amount) {
            _violation("INV-5: credit reached an account outside the deal");
        }
        if (toTreasury * RekberinTypes.BPS > (toSeller + toTreasury) * RekberinTypes.MAX_FEE_BPS) {
            _violation("INV-4: fee above 5% of the seller part");
        }
        (uint256 buyerAmount, uint256 sellerAmount, uint256 fee) = RekberinTypes.split(d.amount, d.buyerBps, d.feeBps);
        if (toBuyer != buyerAmount || toSeller != sellerAmount || toTreasury != fee) {
            _violation("credits differ from the documented split");
        }
    }

    function _gain(uint256 afterValue, uint256 beforeValue) private returns (uint256) {
        if (afterValue < beforeValue) {
            _violation("a credit shrank outside withdraw");
            return 0;
        }
        return afterValue - beforeValue;
    }

    function _violation(string memory reason) private {
        violations.push(reason);
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    function dealCount() external view returns (uint256) {
        return dealIds.length;
    }

    function violationCount() external view returns (uint256) {
        return violations.length;
    }

    /// @dev Every account that can ever hold a credit: the parties and both treasuries.
    function creditAccounts() external view returns (address[] memory list) {
        list = new address[](PARTY_COUNT + 2);
        for (uint256 i = 0; i < PARTY_COUNT; i++) {
            list[i] = parties[i];
        }
        list[PARTY_COUNT] = treasuryA;
        list[PARTY_COUNT + 1] = treasuryB;
    }

    /*//////////////////////////////////////////////////////////////
                                HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Any deal one time in eight; otherwise the active deal furthest along half the time, so
    ///      some deals get deep, and a random active deal the rest of the time.
    function _pickToAdvance(uint256 seed) private view returns (bool found, bytes32 dealId) {
        if ((seed >> 64) % 2 == 1) return _pick(seed, ACTIVE);
        uint256 count = dealIds.length;
        if (count == 0) return (false, bytes32(0));
        if ((seed >> 128) % 8 == 0) return (true, dealIds[seed % count]);

        uint8 deepest;
        for (uint256 i = 0; i < count; i++) {
            uint8 state = uint8(escrow.getDeal(dealIds[i]).state);
            if (state > deepest && (ACTIVE >> state) & 1 == 1) {
                deepest = state;
                dealId = dealIds[i];
            }
        }
        return deepest == 0 ? (true, dealIds[seed % count]) : (true, dealId);
    }

    /// @dev A deal whose state is in `stateMask`, searched from a random start; any deal one time in eight.
    function _pick(uint256 seed, uint256 stateMask) private view returns (bool found, bytes32 dealId) {
        uint256 count = dealIds.length;
        if (count == 0) return (false, bytes32(0));
        uint256 start = seed % count;
        if ((seed >> 128) % 8 == 0) return (true, dealIds[start]);
        for (uint256 i = 0; i < count; i++) {
            bytes32 candidate = dealIds[(start + i) % count];
            if ((stateMask >> uint8(escrow.getDeal(candidate).state)) & 1 == 1) return (true, candidate);
        }
        return (true, dealIds[start]);
    }

    /// @dev Moves the clock to one second before, exactly at, or one second after `limit`; never back.
    function _waitFor(uint256 limit, uint256 seed) private {
        uint256 target = limit - 1 + seed % 3;
        if (target > currentTime) {
            currentTime = target;
            vm.warp(target);
        }
    }

    function _party(uint256 seed) private view returns (address) {
        return parties[seed % PARTY_COUNT];
    }

    function _anyone(uint256 seed) private view returns (address) {
        uint256 i = seed % (PARTY_COUNT + 2);
        if (i < PARTY_COUNT) return parties[i];
        return i == PARTY_COUNT ? stranger : panel;
    }

    /// @dev The expected caller four times in five; anyone otherwise, to exercise the access checks.
    function _usually(uint256 seed, address expected) private view returns (address) {
        return seed % 5 == 0 ? _anyone(seed >> 3) : expected;
    }

    function _account(uint256 seed) private view returns (address) {
        uint256 i = seed % (PARTY_COUNT + 2);
        if (i < PARTY_COUNT) return parties[i];
        return i == PARTY_COUNT ? treasuryA : treasuryB;
    }

    function _window(uint256 seed) private pure returns (uint32) {
        return uint32(_bound(seed, MIN_WINDOW, MAX_WINDOW));
    }

    function _sign(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _isFinal(IRekberinEscrow.State state) private pure returns (bool) {
        return state == IRekberinEscrow.State.Released || state == IRekberinEscrow.State.Refunded
            || state == IRekberinEscrow.State.Resolved;
    }

    function _endow(MockIDR token, address party, address spender) private {
        deal(address(token), party, ENDLESS_BALANCE);
        vm.prank(party);
        token.approve(spender, type(uint256).max);
    }

    function _donate(uint256 valueSeed) private {
        MockIDR token = valueSeed % 2 == 0 ? tokenA : tokenB;
        uint256 amount = _bound(valueSeed >> 1, 1, MAX_AMOUNT);
        deal(address(token), stranger, amount);
        vm.prank(stranger);
        bool sent = token.transfer(address(escrow), amount);
        if (sent) ghostDonated[address(token)] += amount;
    }
}
