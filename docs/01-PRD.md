# 01 — PRD Rekberin

> Rekber (escrow) berbasis smart contract dengan AI **Wasit** untuk sengketa. Versi 1.0 · 14 Desember 2026

MVP harus membuktikan bahwa jual-beli antarpribadi bisa aman tanpa mempercayai admin rekber: dana hanya bergerak sesuai aturan kontrak, dan sengketa diputus dalam hitungan menit dengan alasan yang bisa diaudit. MVP dibangun solo dalam 16 minggu di testnet Base Sepolia dengan token IDR tiruan (mIDR), tanpa uang sungguhan.

## Masalah

Penipuan belanja adalah modus scam yang paling banyak dilaporkan di Indonesia. IASC OJK menerima 780.706 laporan penipuan transaksi keuangan dari 22 November 2024 sampai 30 November 2026 ([Bisnis.com, 8 Des 2026](https://finansial.bisnis.com/read/20261208/55/2027979/ojk-blokir-792397-rekening-terindikasi-scam-amankan-rp95098-miliar-dana-korban)). Pada data yang dirilis Januari 2026, penipuan transaksi belanja berada di urutan pertama dengan 73.743 laporan ([Bisnis.com, 22 Jan 2026](https://finansial.bisnis.com/read/20260122/563/1946474/ojk-ungkap-wilayah-ini-sering-jadi-korban-scam-ada-303114-kasus)), dan kerugian korban mencapai Rp9,1 triliun sampai 14 Januari 2026 ([detikFinance](https://finance.detik.com/moneter/d-8334182/terbongkar-rp-9-triliun-uang-warga-ri-dirampok-pelaku-scam)).

Transaksi di luar marketplace (Instagram, grup Facebook, WhatsApp, forum) masih bergantung pada rekber manual, yang punya empat kelemahan:

- Dana dipegang admin yang harus dipercaya penuh.
- Identitas admin rekber mudah dipalsukan.
- Sengketa diputus lambat dan subjektif.
- Tidak ada jejak audit yang bisa diperiksa kedua pihak.

## Tujuan dan batasan

1. Dana escrow hanya bisa bergerak ke pembeli, penjual, atau treasury fee, sesuai aturan kontrak.
2. Sengketa diputus Wasit dengan alasan tertulis yang hash-nya tercatat on-chain, dan bisa dibanding ke manusia.
3. Tidak ada dana yang bisa terkunci selamanya: setiap status punya jalur keluar berbasis waktu.
4. Kualitas engineering bisa diperiksa: test, CI, observability, dan catatan keputusan desain (ADR).

Di luar scope MVP: uang sungguhan dan mainnet, katalog atau pencarian produk, KYC penuh, aplikasi mobile native, multi-chain, dan chat internal.

## Persona

| Persona | Konteks | Kebutuhan utama |
| --- | --- | --- |
| Rina, penjual (24) | Jual HP bekas lewat Instagram; calon pembeli ragu transfer duluan | Terlihat tepercaya, dana cair cepat setelah barang sampai |
| Dimas, pembeli (21) | Beli barang preloved dari orang asing di grup Facebook | Uang kembali kalau barang tidak dikirim atau tidak sesuai |
| Panelis banding | Moderator internal yang memutus banding | Ringkasan, bukti, dan putusan Wasit dalam satu layar |
| Admin platform | Mengelola token, fee, panelis, dan kesehatan sistem | Kontrol operasional tanpa akses ke dana escrow |

## User stories MVP (P0)

| ID | Sebagai | Kebutuhan | Kriteria penerimaan |
| --- | --- | --- | --- |
| US-01 | Penjual | Membuat tautan rekber: judul, deskripsi, foto, harga, jendela waktu | Link `/d/{kode}` terbit; `termsHash` dihitung dari JSON kanonik; terms terkunci setelah dibayar |
| US-02 | Pembeli | Membayar lewat tautan dengan wallet | Dana terkunci di kontrak; status "Dana diamankan" tampil ≤ 30 detik setelah tx terkonfirmasi |
| US-03 | Penjual | Mengisi kurir dan nomor resi | Status "Dikirim"; resi disimpan terenkripsi, hanya hash-nya on-chain |
| US-04 | Sistem (oracle) | Mendeteksi paket sampai dari API resi | Attestation EIP-712 terkirim; status "Diterima"; jendela inspeksi mulai |
| US-05 | Pembeli | Mengonfirmasi barang sesuai | Dana masuk saldo penjual, dikurangi fee |
| US-06 | Sistem (keeper) | Mencairkan dana otomatis | Jendela inspeksi habis tanpa sengketa → dana cair tanpa aksi pengguna |
| US-07 | Pembeli | Membatalkan kalau barang tidak dikirim | Lewat jendela kirim → refund penuh tanpa fee |
| US-08 | Penjual | Mengembalikan dana secara sukarela | Refund penuh kapan saja sebelum status final |
| US-09 | Pembeli atau penjual | Membuka sengketa dan mengunggah bukti | Foto, video ≤ 50 MB, dan screenshot tersimpan dengan hash SHA-256; EXIF dihapus; jendela bukti 24 jam |
| US-10 | Wasit (AI) | Memutus sengketa | Putusan memuat porsi refund 0–100%, temuan, alasan, dan tingkat keyakinan; hash-nya on-chain; p90 ≤ 10 menit setelah jendela bukti tutup |
| US-11 | Pembeli atau penjual | Mengajukan banding | Hanya dalam jendela banding; panel memutus final; pembagian 50:50 bila panel melewati batas waktu |
| US-12 | Pengguna | Menarik saldo | Saldo yang bisa ditarik pindah ke wallet dalam satu tx |

## User stories P1

| ID | Sebagai | Kebutuhan | Kriteria penerimaan |
| --- | --- | --- | --- |
| US-13 | Pembeli dan penjual | Jalan damai: membagi dana tanpa Wasit | Dua tanda tangan EIP-712 → dana dibagi sesuai kesepakatan |
| US-14 | Pembeli | Melihat skor risiko sebelum membayar | Skor 0–100, level, dan 3 alasan teratas |
| US-15 | Pengguna | Menerima notifikasi status | In-app dan email untuk setiap perubahan status |
| US-16 | Pengguna baru | Login dengan email atau Google tanpa wallet | Smart account dibuat otomatis; gas disponsori (fase 8) |
| US-17 | Panelis | Meninjau banding dalam satu layar | Ringkasan, bukti, putusan Wasit, dan form putusan final |

Setelah MVP (P2): chat internal terverifikasi, on-ramp rupiah lewat payment gateway, stablecoin rupiah teregulasi, panel juri ber-stake, dan aplikasi mobile.

## Parameter waktu dan biaya

| Parameter | Produksi | Mode demo | Ditegakkan oleh |
| --- | --- | --- | --- |
| Jendela kirim (`shipWindow`) | 3 hari | 5 menit | Kontrak |
| Jendela pengiriman (`deliveryWindow`) | 14 hari | 10 menit | Kontrak |
| Jendela inspeksi (`inspectionWindow`) | 2 hari | 5 menit | Kontrak |
| Jendela bukti | 24 jam | 3 menit | Backend |
| Batas waktu Wasit (`rulingTimeout`) | 3 hari | 15 menit | Kontrak |
| Jendela banding (`appealWindow`) | 2 hari | 5 menit | Kontrak |
| Batas waktu panel (`panelTimeout`) | 7 hari | 15 menit | Kontrak |
| Fee platform | 1% dari bagian penjual, maks. 5% di kode | Sama | Kontrak |
| Nominal per transaksi | Rp10.000–Rp50.000.000 | Sama | Backend |
| Masa berlaku offer (tautan) | 7 hari | 1 jam | Kontrak (`expiry`) dan backend |
| Foto listing | Maksimal 10 foto JPEG, PNG, atau WebP, masing-masing ≤ 10 MB | Sama | Backend |
| Rujuk ke panel | Keyakinan < 0,70 atau nilai > Rp5.000.000 | Sama | Wasit |

Batas minimum dan maksimum tiap jendela ditetapkan saat deploy (immutable), jadi deployment demo bisa memakai hitungan menit. Penjual boleh memilih sendiri jendela kirim, pengiriman, dan inspeksi dalam batas itu (demo 1 menit sampai 30 hari, produksi 1 jam sampai 30 hari); nilai di tabel adalah bawaannya. Masa berlaku offer dihitung sejak draft dibuat dan menjadi `Offer.expiry`. Fee dan jendela waktu disalin ke data transaksi saat dana disetor, sehingga perubahan konfigurasi tidak memengaruhi transaksi yang sedang berjalan.

## Kebutuhan non-fungsional

| Aspek | Target |
| --- | --- |
| Keamanan dana | Tidak ada fungsi admin yang bisa memindahkan dana escrow; kontrak tidak upgradeable |
| Verifikasi kontrak | Coverage baris ≥ 95%; invariant test ≥ 10.000 run lulus; Slither tanpa temuan high atau medium terbuka |
| Latensi | API baca p95 < 300 ms; status on-chain tersinkron ≤ 30 detik setelah konfirmasi |
| Wasit | Putusan p90 ≤ 10 menit setelah jendela bukti tutup; biaya ≤ US$0,50 per sengketa |
| Privasi | Mengikuti UU No. 27 Tahun 2022 (PDP): resi dan kontak dienkripsi, EXIF foto dihapus, bukti hanya untuk pihak terkait, Wasit, dan panel; on-chain hanya hash |
| Observability | Satu trace OpenTelemetry dari request web sampai tx on-chain; log JSON terstruktur |
| CI | Lint, typecheck, unit test, `forge test`, dan Slither wajib hijau sebelum merge |

## Metrik sukses portofolio

- Demo end-to-end (buat tautan → bayar → kirim → cair) selesai < 3 menit dalam mode demo.
- Akurasi Wasit ≥ 80% pada 60 kasus sengketa sintetis berlabel; semua kasus di atas ambang risiko dirujuk ke panel.
- Nol temuan kritis dari Slither dan review manual.
- README berisi diagram, minimal 6 ADR, dan video demo 3 menit.

## Asumsi regulasi

MVP hanya berjalan di testnet dengan token mIDR tanpa nilai. Alasannya, kripto bukan alat pembayaran sah di Indonesia; Gubernur BI menegaskan hanya rupiah yang sah menurut UU BI ([Bisnis.com, 25 Mei 2023](https://finansial.bisnis.com/read/20230525/11/1659392/bi-akan-tindak-wna-dan-wni-yang-gunakan-aset-kripto-bitcoin-cs-sebagai-alat-pembayaran)). Aturan stablecoin rupiah ditargetkan OJK terbit kuartal I 2027, dan OJK menyatakan akan mendorong pemanfaatannya untuk transaksi ([Investortrust, 11 Des 2026](https://investortrust.id/market/125376/ojk-targetkan-aturan-stablecoin-rupiah-terbit-kuartal-i-2027-tokenisasi-aset-dibidik-desember-2026)).

Desain produksi yang didokumentasikan tetapi tidak dibangun: rupiah lewat payment gateway berizin dengan kontrak sebagai catatan escrow dan audit, atau stablecoin rupiah teregulasi setelah aturannya terbit. Trade-off jalur rupiah: dana tidak lagi dipegang kode, sehingga jaminan bergeser ke operator berizin.

## Risiko dan mitigasi

| Risiko | Dampak | Mitigasi |
| --- | --- | --- |
| Putusan Wasit keliru | Salah satu pihak dirugikan | Banding ke panel, ambang keyakinan, set evaluasi, kewenangan Wasit dibatasi pada pembagian dana |
| Prompt injection lewat bukti (teks di screenshot) | Putusan dimanipulasi | Bukti diperlakukan sebagai data, output divalidasi skema, teks berisi instruksi ditandai |
| Bukti palsu atau hasil edit | Putusan berdasar bukti salah | Cek metadata dan duplikasi (hash perseptual), Wasit menandai keraguan, banding |
| Kunci oracle atau Wasit bocor | Attestation atau putusan palsu | Kunci terpisah per peran, rotasi lewat AccessControl, dana tetap hanya bisa ke pembeli atau penjual |
| API resi down atau salah | Status pengiriman macet | Retry dengan backoff; jalur sengketa terbuka setelah jendela pengiriman habis |
| Scope creep proyek solo | Proyek tidak selesai | Fase dengan gate; fitur P1 boleh dipotong |

## Roadmap 16 minggu

Setiap bulan ditutup dengan satu gate. Fase berikutnya baru dimulai setelah gate lulus.

```mermaid
flowchart LR
  subgraph B1["Bulan 1 · minggu 1–4"]
    F0["F0 Fondasi monorepo"] --> F1["F1 Smart contract + test"]
  end
  subgraph B2["Bulan 2 · minggu 5–8"]
    F2["F2 Database + API inti"] --> F3["F3 Indexer, relayer, antrean job"] --> F4["F4 Web: alur transaksi"]
  end
  subgraph B3["Bulan 3 · minggu 9–12"]
    F5["F5 Oracle resi + keeper"] --> F6["F6 Sengketa, Wasit, banding"]
  end
  subgraph B4["Bulan 4 · minggu 13–16"]
    F7["F7 Skor risiko, evaluasi, observability, CI"] --> F8["F8 Deploy testnet + demo"]
  end
  F1 --> G1{{"G1 · invariant + Slither lulus"}} --> F2
  F4 --> G2{{"G2 · happy path end-to-end lokal"}} --> F5
  F6 --> G3{{"G3 · akurasi Wasit ≥ 80%"}} --> F7
  F8 --> G4{{"G4 · demo publik + video"}}
```

| Fase | Minggu | Hasil | Gate |
| --- | --- | --- | --- |
| F0 Fondasi monorepo | 1 | Monorepo, Docker Compose, migrasi, CI kerangka | — |
| F1 Smart contract | 1–4 | `RekberinEscrow`, `MockIDR`, unit/fuzz/invariant test, skrip deploy | G1: invariant ≥ 10.000 run dan Slither lulus |
| F2 Database + API inti | 5–6 | Auth SIWE, draft transaksi, `Offer` bertanda tangan, tautan | — |
| F3 Worker inti | 6–7 | Antrean job, indexer tahan reorg, relayer, keeper dasar | — |
| F4 Web | 7–8 | Buat tautan, bayar, kirim, konfirmasi, tarik saldo | G2: happy path end-to-end di lokal |
| F5 Oracle + keeper | 9–10 | Adapter kurir (mock + nyata), attestation, cair otomatis | — |
| F6 Sengketa + Wasit | 10–12 | Bukti, agent Wasit, banding, panel | G3: akurasi Wasit ≥ 80% di set evaluasi |
| F7 Kualitas | 13–14 | Skor risiko, OpenTelemetry, CI penuh, hardening | — |
| F8 Rilis | 15–16 | Base Sepolia, login tanpa wallet, demo, video | G4: demo publik + video 3 menit |
