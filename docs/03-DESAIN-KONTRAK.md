# 03 — Desain smart contract Rekberin

`RekberinEscrow` adalah state machine 10 status yang hanya bisa mengkredit dana ke pembeli, penjual, atau treasury. Setiap status non-final punya jalan keluar berbasis waktu yang bisa dipanggil pihak transaksi atau siapa saja, jadi tidak ada dana yang terkunci selamanya.

```mermaid
stateDiagram-v2
  [*] --> Funded: fund
  Funded --> Shipped: markShipped
  Funded --> Refunded: cancelUnshipped
  Shipped --> Delivered: attestation Delivered
  Shipped --> Disputed: attestation Invalid atau openDispute
  Delivered --> Released: finalizeAfterInspection
  Delivered --> Disputed: openDispute
  Disputed --> Ruled: submitRuling
  Disputed --> PanelReview: submitRuling escalate atau escalate
  Ruled --> PanelReview: appeal
  Ruled --> Resolved: finalizeRuling
  PanelReview --> Resolved: resolveByPanel atau forceSplit
  Released --> [*]
  Refunded --> [*]
  Resolved --> [*]
```

Dari setiap status non-final ada tiga jalan keluar tambahan yang tidak digambar: `release` oleh pembeli (→ `Released`), `refund` oleh penjual (→ `Refunded`), dan `settle` dengan tanda tangan kedua pihak (→ `Resolved`).

## Kontrak

| Kontrak | Isi |
| --- | --- |
| `RekberinEscrow` | Escrow utama: AccessControl, Pausable (hanya untuk `fund`), EIP712, ReentrancyGuard, SafeERC20, SignatureChecker. Tidak upgradeable |
| `MockIDR` | ERC-20 + permit (ERC-2612), nama "Mock Rupiah", simbol `mIDR`, 2 desimal; `faucet()` maksimal 10.000.000 mIDR per alamat per 24 jam; hanya testnet |
| `RekberinTypes` | Library konstanta, typehash EIP-712, `dealId`, dan fungsi `split`. Kode lengkap di bawah |
| `IRekberinEscrow` | Interface lengkap: status, struct, event, error, 42 fungsi. Kode lengkap di bawah, lolos kompilasi solc 0.8.39 |

## Peran

| Role | Pemegang (demo → produksi) | Hak |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | EOA deployer → Safe + timelock 48 jam | Token, fee, treasury, jendela sengketa, grant dan revoke role |
| `PAUSER_ROLE` | EOA admin → Safe | Menjeda `fund` saja |
| `ORACLE_ROLE` | Kunci worker oracle | Menandatangani `DeliveryAttestation` |
| `WASIT_ROLE` | Kunci layanan Wasit | Menandatangani `Ruling` |
| `PANEL_ROLE` | EOA panelis → Safe 2-dari-3 | `resolveByPanel` |

## Tabel transisi

| Fungsi | Pemanggil | Dari | Syarat | Ke |
| --- | --- | --- | --- | --- |
| `fund` | Pembeli (siapa saja, atau `offer.buyer`) | `None` | Tanda tangan penjual valid; offer belum kedaluwarsa; token diizinkan; jendela dalam batas; pembeli ≠ penjual; tidak dijeda | `Funded` |
| `markShipped` | Penjual | `Funded` | Sebelum `fundedAt + shipWindow`; `trackingHash` belum pernah dipakai | `Shipped` |
| `cancelUnshipped` | Pembeli | `Funded` | Setelah `fundedAt + shipWindow` | `Refunded` |
| `submitDeliveryAttestation` status 1 | Siapa saja, tanda tangan oracle | `Shipped` | `trackingHash` cocok; belum lewat `deadline` | `Delivered` |
| `submitDeliveryAttestation` status 2 | Siapa saja, tanda tangan oracle | `Shipped` | Sama seperti di atas | `Disputed` |
| `openDispute` | Pembeli | `Delivered` | Sebelum `deliveredAt + inspectionWindow` | `Disputed` |
| `openDispute` | Pembeli atau penjual | `Shipped` | Setelah `shippedAt + deliveryWindow` | `Disputed` |
| `finalizeAfterInspection` | Siapa saja | `Delivered` | Setelah `deliveredAt + inspectionWindow` | `Released` |
| `submitRuling` dengan `escalate = false` | Siapa saja, tanda tangan Wasit | `Disputed` | `buyerBps` kelipatan 2.500; belum lewat `deadline` | `Ruled` |
| `submitRuling` dengan `escalate = true` | Siapa saja, tanda tangan Wasit | `Disputed` | Belum lewat `deadline` | `PanelReview` |
| `escalate` | Pembeli atau penjual | `Disputed` | Setelah `disputedAt + rulingTimeout` | `PanelReview` |
| `appeal` | Pembeli atau penjual | `Ruled` | Sebelum `ruledAt + appealWindow` | `PanelReview` |
| `finalizeRuling` | Siapa saja | `Ruled` | Setelah `ruledAt + appealWindow` | `Resolved` |
| `resolveByPanel` | `PANEL_ROLE` | `PanelReview` | `buyerBps` ≤ 10.000 | `Resolved` |
| `forceSplit` | Siapa saja | `PanelReview` | Setelah `panelAt + panelTimeout` | `Resolved` 50:50 |
| `release` | Pembeli | Semua status non-final | Tidak ada | `Released` |
| `refund` | Penjual | Semua status non-final | Tidak ada | `Refunded` |
| `settle` | Siapa saja, tanda tangan pembeli dan penjual | Semua status non-final | Belum lewat `deadline` | `Resolved` |

"Setelah" berarti `block.timestamp >= batas`, "sebelum" berarti `block.timestamp < batas`. Setiap batas hanya membuka satu sisi, jadi tidak ada detik di mana dua aksi yang bertentangan sama-sama sah.

## Struktur data

```solidity
struct Deal {                 // 8 slot storage (dicek lewat storageLayout solc)
    address buyer;  uint64 fundedAt;  uint16 feeBps;  State state;          // slot 0
    address seller; uint64 shippedAt; uint16 buyerBps;                      // slot 1
    address token;  uint64 deliveredAt;                                     // slot 2
    uint128 amount; uint64 disputedAt; uint64 ruledAt;                      // slot 3
    uint64 panelAt; uint32 shipWindow; uint32 deliveryWindow; uint32 inspectionWindow;
    uint32 rulingTimeout; uint32 appealWindow; uint32 panelTimeout;         // slot 4
    bytes32 termsHash; bytes32 trackingHash; bytes32 rulingHash;            // slot 5-7
}
```

Jendela kirim, pengiriman, dan inspeksi berasal dari offer yang ditandatangani penjual. Fee dan tiga jendela sengketa disalin dari konfigurasi platform saat `fund`. Semua jendela divalidasi terhadap `minWindow` dan `maxWindow`, yang immutable dari constructor.

## Pesan EIP-712

Domain: `name = "Rekberin"`, `version = "1"`, `chainId`, `verifyingContract` = alamat escrow.

```text
Offer(address seller,address buyer,address token,uint256 amount,bytes32 dealRef,bytes32 termsHash,uint32 shipWindow,uint32 deliveryWindow,uint32 inspectionWindow,uint64 expiry)
DeliveryAttestation(bytes32 dealId,bytes32 trackingHash,uint8 status,uint64 observedAt,uint64 deadline)
Ruling(bytes32 dealId,uint16 buyerBps,bool escalate,bytes32 rulingHash,uint64 deadline)
Settlement(bytes32 dealId,uint16 buyerBps,uint64 deadline)
```

- Tanda tangan penjual dan pembeli diverifikasi dengan `SignatureChecker` (EOA dan ERC-1271), sehingga smart account di fase 8 langsung didukung. Tanda tangan oracle dan Wasit memakai `ECDSA.recover`, lalu role penanda tangannya dicek.
- Replay dicegah tanpa nonce: setiap pesan terikat ke satu `dealId` dan hanya berlaku di satu status, yang langsung berubah setelah pesan diterapkan. `deadline` menolak pesan basi, dan domain menolak pemakaian di chain atau kontrak lain.
- `dealId = keccak256(abi.encode(seller, dealRef))`, sehingga satu offer hanya bisa mendanai satu transaksi.
- `Offer.buyer = address(0)` berarti tautan terbuka; isi alamat pembeli untuk transaksi privat.
- Oracle yang melaporkan resi tidak valid membuka sengketa dengan `reasonHash = INVALID_SHIPMENT_REASON`.

## Pembagian dana

```text
buyer  = floor(amount × buyerBps / 10000)
fee    = floor((amount − buyer) × feeBps / 10000)
seller = amount − buyer − fee
```

Ketiga bagian selalu berjumlah `amount`. `release` memakai `buyerBps` 0, `refund` memakai 10.000 sehingga fee otomatis nol. Contoh: transaksi Rp1.000.000, putusan 25% untuk pembeli, fee 1% → pembeli Rp250.000, fee Rp7.500, penjual Rp742.500. Semua bagian dikredit ke `claimable[token][akun]`; `totalLocked` turun dan `totalClaimable` naik sebesar `amount`.

## Aturan implementasi

- Checks-effects-interactions, dan `nonReentrant` pada `fund` dan `withdraw`, satu-satunya fungsi yang memanggil token.
- `SafeERC20`; `fund` membandingkan saldo sebelum dan sesudah transfer, sehingga token fee-on-transfer ditolak dengan `TransferAmountMismatch`.
- Setiap fungsi memeriksa status di baris pertama; status final tidak punya transisi keluar.
- Admin tidak punya fungsi untuk memindahkan dana, dan `pause` hanya memblok `fund`.
- `amount` harus > 0 dan ≤ `type(uint128).max`; pembeli tidak boleh sama dengan penjual.
- Jendela terkecil 60 detik (demo), jauh di atas pergeseran timestamp sequencer L2.
- Error kustom dan event persis seperti di interface; jangan menambah fungsi publik tanpa memperbarui dokumen ini.

## Invariant wajib (Foundry, ≥ 10.000 run)

| ID | Invariant |
| --- | --- |
| INV-1 | Solvency: `balanceOf(escrow) >= totalLocked + totalClaimable` untuk setiap token |
| INV-2 | Konservasi: di setiap transaksi final, bagian pembeli + penjual + fee = `amount` |
| INV-3 | Status final tidak pernah berubah |
| INV-4 | Fee ≤ 5% dari bagian penjual |
| INV-5 | Kredit hanya mengalir ke pembeli, penjual, atau treasury transaksi itu |
| INV-6 | Liveness: dari status non-final mana pun, memajukan waktu lalu memanggil fungsi timeout atau aksi pihak selalu mencapai status final, tanpa oracle, Wasit, atau panel |
| INV-7 | Satu `trackingHash` dipakai paling banyak oleh satu transaksi |

## Rencana test

- Unit test per fungsi: jalur sukses, setiap error kustom, dan event yang dipancarkan.
- Fuzz: `split` selalu tepat, jendela waktu tepat di batas, dan tanda tangan dengan `deadline` acak.
- Invariant: handler yang memanggil semua fungsi publik secara acak dengan aktor pembeli, penjual, oracle, Wasit, panel, dan orang asing, sambil memajukan waktu. Profil `default` 256 run untuk lokal, profil `ci` 10.000 run.
- Uji tanda tangan lintas bahasa: digest dari `hashOffer` dan kawan-kawannya dibandingkan dengan hasil viem (TypeScript) dan eth-account (Python) memakai fixture JSON yang sama (`contracts/test/fixtures/eip712.json`).
- Slither di CI, dan `forge coverage` ≥ 95% baris.

## Deployment

- `script/Deploy.s.sol` men-deploy `MockIDR` (hanya testnet) dan `RekberinEscrow(admin, treasury, minWindow, maxWindow, feeBps, rulingTimeout, appealWindow, panelTimeout)`, memberi `ORACLE_ROLE`, `WASIT_ROLE`, `PANEL_ROLE` ke alamat dari env, lalu `setTokenAllowed(mIDR, true)`.
- Alamat hasil deploy ditulis ke `contracts/deployments/{chainId}.json`, dan ABI diekspor ke `packages/shared`.
- Demo memakai `minWindow = 60` detik dan `maxWindow = 30` hari; produksi memakai `minWindow = 3600`. Kontrak diverifikasi di [sepolia.basescan.org](https://sepolia.basescan.org).

## Kode: `contracts/src/interfaces/IRekberinEscrow.sol`

Salin apa adanya ke path di atas. Implementasi `RekberinEscrow` wajib `is IRekberinEscrow`.

```solidity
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
```

## Kode: `contracts/src/libraries/RekberinTypes.sol`

```solidity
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
```
