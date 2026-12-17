# ADR-012: Temuan Slither yang diterima

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Gate G1 mensyaratkan `slither .` tanpa temuan high atau medium, dan setiap false positive dijelaskan di ADR ([05-PROMPT-CLAUDE-CODE.md, Fase 1](../05-PROMPT-CLAUDE-CODE.md#fase-1--smart-contract-minggu-14)). Slither 0.11.6 dijalankan di `contracts/` dengan `contracts/slither.config.json`: kompilasi lewat Foundry, folder `lib/`, `test/`, dan `script/` disaring, dependensi OpenZeppelin tidak dianalisis.

Nomor ADR-011 sengaja dilewati karena sudah dipesan untuk penyedia login tanpa wallet di Fase 8.

## Keputusan

Dua temuan medium adalah false positive dan dibungkam tepat di barisnya dengan komentar `slither-disable`, sehingga temuan baru di tempat lain tetap terlihat. Temuan low dan informational dibiarkan tampil karena disengaja oleh spesifikasi. CI menjalankan Slither dengan `--fail-medium`.

| Detector | Dampak | Lokasi | Alasan diterima |
| --- | --- | --- | --- |
| `incorrect-equality` | Medium | `RekberinEscrow.fund`, perbandingan selisih saldo dengan `offer.amount` | Perbandingan ketat itu sendiri adalah aturan "`fund` membandingkan saldo sebelum dan sesudah transfer, sehingga token fee-on-transfer ditolak dengan `TransferAmountMismatch`" ([03-DESAIN-KONTRAK.md, "Aturan implementasi"](../03-DESAIN-KONTRAK.md#aturan-implementasi)). Detector ini memperingatkan kesetaraan pada saldo yang bisa digeser penyerang dengan mengirim token. Di sini kedua pembacaan `balanceOf` terjadi di tx yang sama, mengapit satu `transferFrom`, dan fungsi itu `nonReentrant`. Satu-satunya pihak yang bisa mengubah saldo di antaranya adalah kontrak token itu sendiri, dan token yang berperilaku begitu memang harus ditolak. Selisih yang lebih besar juga ditolak |
| `unused-return` | Medium | `RekberinEscrow._recoverRoleSigner`, `ECDSA.tryRecoverCalldata` | Fungsi itu mengembalikan `(signer, err, errArg)`. `err` diperiksa; `errArg` hanya detail kesalahan (panjang tanda tangan atau nilai `s`) yang dipakai OpenZeppelin untuk pesan error-nya sendiri. Kontrak sengaja menolak setiap kegagalan dengan satu error, `InvalidSignature`, seperti tanda tangan yang valid tetapi penanda tangannya tidak punya role |
| `timestamp` | Low | 13 perbandingan di `RekberinEscrow` dan `MockIDR.faucet` | Semua batas waktu di spesifikasi berbasis `block.timestamp`. Jendela terkecil 60 detik, jauh di atas pergeseran timestamp sequencer L2 ([03-DESAIN-KONTRAK.md, "Aturan implementasi"](../03-DESAIN-KONTRAK.md#aturan-implementasi)). Lint `block-timestamp` milik `forge lint` dimatikan di `foundry.toml` dengan alasan yang sama |
| `naming-convention` | Informational | Getter role di `IRekberinEscrow` | Interface disalin verbatim dari spesifikasi; nama konstanta huruf besar adalah konvensi OpenZeppelin untuk role |
| `unindexed-event-address` | Informational | `IRekberinEscrow.TreasuryUpdated(address)` | Event disalin verbatim dari spesifikasi. Perubahan treasury jarang dan hanya oleh admin; indexer membaca semua event dari alamat escrow, jadi topik tambahan tidak dibutuhkan |

## Konsekuensi

**Lebih mudah**

- `slither . --fail-medium` bisa menjadi gerbang CI yang keras: temuan medium baru langsung menggagalkan build.
- Alasan setiap pengecualian tercatat di satu tempat dan dirujuk dari kode.

**Lebih sulit**

- Komentar `slither-disable` harus ikut dipindah bila baris yang dibungkam berubah. Komentar yang tertinggal tidak membungkam baris lain, karena `disable-next-line` dan pasangan `disable-start`/`disable-end` hanya berlaku untuk baris yang diapit.

**Risiko dan mitigasi**

- Pengecualian bisa menyembunyikan bug sungguhan di baris yang sama. Mitigasi: kedua baris punya test yang membuktikan perilakunya, yaitu `TransferAmountMismatch` dengan token fee-on-transfer dan `InvalidSignature` untuk tanda tangan rusak, penanda tangan tanpa role, dan role yang dicabut.

## Rujukan

- [03-DESAIN-KONTRAK.md, "Aturan implementasi"](../03-DESAIN-KONTRAK.md#aturan-implementasi) dan ["Rencana test"](../03-DESAIN-KONTRAK.md#rencana-test)
- [05-PROMPT-CLAUDE-CODE.md, "Fase 1"](../05-PROMPT-CLAUDE-CODE.md#fase-1--smart-contract-minggu-14)
- [ADR-003](003-tanda-tangan-eip712-dan-relayer.md): tanda tangan oracle dan Wasit
