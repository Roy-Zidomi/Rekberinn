# ADR-003: Oracle dan Wasit menandatangani pesan EIP-712, relayer yang mengirim

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Dua layanan backend memegang role yang mengubah status transaksi: oracle resi (paket sampai, atau resi tidak valid) dan Wasit (putusan sengketa, atau rujukan ke panel). Oracle berjalan di worker TypeScript, Wasit di layanan Python. Prinsip arsitektur menetapkan satu peran untuk setiap kunci privat (`ORACLE`, `WASIT`, `RELAYER`, `PANEL`, `DEPLOYER`), dan PRD mencatat bocornya kunci oracle atau Wasit sebagai risiko.

Alternatifnya, masing-masing mengirim tx sendiri dan kontrak memeriksa role `msg.sender`. Dengan cara itu kedua kunci harus memegang ETH untuk gas, dan pengelolaan nonce, simulasi, serta tx tertahan harus ditulis dua kali dalam dua bahasa.

## Keputusan

Oracle dan Wasit hanya menandatangani pesan EIP-712. Kontrak menerima pesan itu dari siapa saja dan memeriksa tanda tangannya; relayer yang mengirim tx dan membayar gas.

- Pesan: `DeliveryAttestation(dealId, trackingHash, status, observedAt, deadline)` dan `Ruling(dealId, buyerBps, escalate, rulingHash, deadline)`, dengan domain `name = "Rekberin"`, `version = "1"`, `chainId`, dan `verifyingContract`.
- `submitDeliveryAttestation(a, oracleSig)` dan `submitRuling(r, wasitSig)` boleh dipanggil siapa saja. Kontrak memulihkan penanda tangan dengan `ECDSA.recover`, lalu memeriksa `ORACLE_ROLE` atau `WASIT_ROLE`.
- Replay dicegah tanpa nonce. Pesan terikat ke satu `dealId` dan hanya berlaku di satu status (`Shipped` untuk attestation, `Disputed` untuk putusan), yang langsung berubah setelah pesan diterapkan. `deadline` menolak pesan basi, dan domain menolak pemakaian di chain atau kontrak lain.
- Penanda tangan membuat entri outbox `chain_txs` (`kind` `delivery_attestation` atau `ruling`). Relayer mensimulasikannya dengan `eth_call`, lalu mengirim dengan nonce berurutan dari satu kunci.
- Tipe pesan hanya diambil dari `packages/shared/src/eip712.ts`, cermin `RekberinTypes.sol`.
- Panel tidak memakai pola ini: `resolveByPanel` dipanggil langsung oleh pemegang `PANEL_ROLE`.

## Konsekuensi

**Lebih mudah**

- Kunci oracle dan Wasit tidak mengirim tx dan tidak perlu ETH. Gas, nonce, dan tx tertahan ditangani di satu tempat, yaitu relayer.
- Kunci relayer tidak punya hak khusus di kontrak: ia hanya bisa mengirim fungsi permissionless dan pesan yang sudah ditandatangani pemegang role.
- Siap multi-oracle: yang diperiksa adalah role penanda tangan, bukan `msg.sender`, jadi lebih dari satu kunci bisa memegang `ORACLE_ROLE` tanpa mengubah relayer.
- Tanda tangan bisa diuji terhadap kontrak lewat `hashDeliveryAttestation` dan `hashRuling`, dengan fixture `contracts/test/fixtures/eip712.json` yang dipakai Solidity, TypeScript (viem), dan Python (eth-account).

**Lebih sulit**

- Tipe EIP-712 ada di tiga bahasa dan harus identik; selisih satu field menghasilkan digest berbeda dan tanda tangan ditolak. Karena itu ada satu sumber tipe dan satu fixture bersama.
- Pesan yang sudah ditandatangani tidak bisa ditarik: selama status transaksinya belum berubah, siapa pun yang memegangnya bisa mengirimnya sampai `deadline`. Karena itu tanda tangan dibuat paling akhir: oracle menandatangani setelah kurir melaporkan paket sampai atau resi dinyatakan tidak valid, dan Wasit menandatangani setelah langkah `guardrails`.
- Semua tx keluar bergantung pada satu kunci relayer dengan nonce berurutan, jadi relayer harus menangani tx tertahan dengan bump gas.

**Risiko dan mitigasi**

- Kunci oracle atau Wasit bocor. Kewenangannya dibatasi kontrak: attestation hanya berlaku untuk transaksi `Shipped`, putusan hanya membagi dana antara pembeli dan penjual, dan role dirotasi lewat AccessControl.
- Relayer mati atau pesan tidak pernah terkirim. Transaksi tidak macet: setelah `deliveryWindow` pembeli atau penjual bisa `openDispute`, setelah `rulingTimeout` mereka bisa `escalate`, dan INV-6 menguji bahwa status final tercapai tanpa oracle, Wasit, atau panel.
- Status berubah lebih dulu sebelum pesan terkirim, misalnya pembeli memanggil `release`. Simulasi relayer revert dan entri `chain_txs` ditandai `failed` tanpa retry.

## Rujukan

- [01-PRD.md, "Risiko dan mitigasi"](../01-PRD.md#risiko-dan-mitigasi)
- [02-ARSITEKTUR.md, "Prinsip"](../02-ARSITEKTUR.md#prinsip), ["Worker: indexer, relayer, keeper"](../02-ARSITEKTUR.md#worker-indexer-relayer-keeper), dan ["Trust model"](../02-ARSITEKTUR.md#trust-model)
- [03-DESAIN-KONTRAK.md, "Pesan EIP-712"](../03-DESAIN-KONTRAK.md#pesan-eip-712), ["Tabel transisi"](../03-DESAIN-KONTRAK.md#tabel-transisi), dan ["Rencana test"](../03-DESAIN-KONTRAK.md#rencana-test)
- [ADR-005](005-postgres-antrean-dan-outbox.md) untuk outbox `chain_txs`
