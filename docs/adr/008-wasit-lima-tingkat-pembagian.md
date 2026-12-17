# ADR-008: Wasit hanya memilih 5 tingkat pembagian

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Wasit adalah agent AI yang memutus berapa bagian dana sengketa yang kembali ke pembeli. PRD mencatat putusan Wasit yang keliru sebagai risiko, dengan mitigasi berupa banding ke panel, ambang keyakinan, set evaluasi, dan kewenangan Wasit yang dibatasi pada pembagian dana. Kualitas putusan diukur pada 60 kasus sintetis berlabel, dan gate G3 menuntut akurasi ≥ 80%.

Alternatifnya, Wasit bebas memilih basis poin berapa pun dari 0 sampai 10.000, seperti panel. Angka seperti 37% memberi kesan presisi yang tidak didukung bukti, kasus serupa bisa mendapat angka berbeda dari satu eksekusi ke eksekusi lain, dan akurasi terhadap label sulit didefinisikan.

## Keputusan

Putusan Wasit tanpa rujukan ke panel hanya boleh memakai `buyerBps` ∈ {0, 2500, 5000, 7500, 10000}, yaitu 0%, 25%, 50%, 75%, atau 100% untuk pembeli. Aturan ini ditegakkan di tiga lapis:

- Wasit: langkah `guardrails`, yang deterministik dan tanpa LLM, memastikan `buyer_bps` adalah salah satu dari lima nilai itu.
- Database: constraint di `rulings` menolak putusan bersumber `wasit` yang tidak dirujuk ke panel dan `buyer_bps`-nya bukan kelipatan 2.500.
- Kontrak: `submitRuling` dengan `escalate = false` mensyaratkan `buyerBps` kelipatan `WASIT_BPS_STEP` (2.500).

Batas ini hanya berlaku untuk Wasit. `resolveByPanel` dan `settle` menerima `buyerBps` 0 sampai 10.000, dan `forceSplit` selalu memakai 5.000 (`FALLBACK_BUYER_BPS`).

Ketidakpastian ditangani dengan rujukan, bukan dengan angka di antara tingkat: `guardrails` memaksa rujukan ke panel (`escalate = true`) bila keyakinan < 0,70, nilai transaksi > Rp5.000.000, atau ada bukti berisi instruksi.

Contoh dari desain kontrak: transaksi Rp1.000.000 dengan putusan 25% untuk pembeli dan fee 1% menghasilkan Rp250.000 untuk pembeli, Rp7.500 fee, dan Rp742.500 untuk penjual.

## Konsekuensi

**Lebih mudah**

- Evaluasi menjadi perbandingan lima kelas: `uv run wasit-eval` mengukur akurasi tepat dan akurasi dalam ±25%, yaitu selisih satu tingkat.
- Putusan lebih konsisten: kasus serupa jatuh ke tingkat yang sama, bukan ke angka yang berbeda tipis.

**Lebih sulit**

- Pembagian yang wajar kadang jatuh di antara dua tingkat. Jalan keluarnya ada di luar Wasit: jalan damai lewat `settle` (US-13) atau banding ke panel, yang keduanya boleh memakai angka berapa pun.
- Aturan yang sama ada di Python, SQL, dan Solidity. Mengubah jumlah tingkat berarti mengubah ketiganya, dan untuk kontrak itu berarti deploy versi baru ([ADR-001](001-kontrak-tidak-upgradeable.md)).

**Risiko dan mitigasi**

- Output LLM menyimpang dari lima tingkat. Output wajib lolos skema pydantic (coba ulang maksimal 2 kali, lalu rujuk ke panel), lalu `guardrails` memastikan nilainya termasuk lima tingkat; constraint database dan kontrak menolak nilai lain.
- Kunci Wasit bocor. Pemegangnya tetap hanya bisa memilih satu dari lima tingkat antara pembeli dan penjual, dan pihak yang dirugikan bisa banding dalam `appealWindow`.

## Rujukan

- [01-PRD.md, "Risiko dan mitigasi"](../01-PRD.md#risiko-dan-mitigasi) dan ["Metrik sukses portofolio"](../01-PRD.md#metrik-sukses-portofolio)
- [02-ARSITEKTUR.md, "Desain Wasit"](../02-ARSITEKTUR.md#desain-wasit) dan ["Trust model"](../02-ARSITEKTUR.md#trust-model)
- [03-DESAIN-KONTRAK.md, "Tabel transisi"](../03-DESAIN-KONTRAK.md#tabel-transisi) dan ["Pembagian dana"](../03-DESAIN-KONTRAK.md#pembagian-dana); konstanta `WASIT_BPS_STEP` di `RekberinTypes.sol`
- [04-SKEMA-DATABASE.md, "Hasil uji skema"](../04-SKEMA-DATABASE.md#hasil-uji-skema) dan constraint tabel `rulings` di migrasi
