# ADR-010: Testnet + mIDR

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Rekberin memindahkan nilai antarpribadi dengan token di blockchain. PRD mencatat dua fakta regulasi, lengkap dengan sumbernya: kripto bukan alat pembayaran sah di Indonesia (Gubernur BI menegaskan hanya rupiah yang sah menurut UU BI), dan aturan stablecoin rupiah baru ditargetkan OJK terbit kuartal I 2027. Di luar itu, proyek ini portofolio solo 16 minggu, dan PRD menaruh uang sungguhan, mainnet, dan KYC penuh di luar scope MVP.

Dua jalur produksi didokumentasikan di PRD tetapi tidak dibangun:

- Rupiah lewat payment gateway berizin, dengan kontrak sebagai catatan escrow dan audit. Trade-off-nya: dana tidak lagi dipegang kode, sehingga jaminan bergeser ke operator berizin.
- Stablecoin rupiah teregulasi, setelah aturannya terbit.

## Keputusan

- MVP hanya berjalan di testnet: Anvil di lokal (chain ID 31337) dan Base Sepolia untuk demo publik (chain ID 84532). Tidak ada deployment mainnet dan tidak ada uang sungguhan.
- Alat tukarnya `MockIDR`: ERC-20 + permit (ERC-2612), nama "Mock Rupiah", simbol `mIDR`, 2 desimal, tanpa nilai. `faucet()` memberi maksimal 10.000.000 mIDR per alamat per 24 jam.
- Rp1 = 100 unit mIDR. Semua nominal produk dinyatakan dalam unit itu, misalnya batas Rp10.000–Rp50.000.000 per transaksi dan ambang rujukan panel Rp5.000.000 (`WASIT_MAX_AUTO_AMOUNT=500000000`).
- `script/Deploy.s.sol` men-deploy `MockIDR` hanya di testnet, lalu mengizinkannya dengan `setTokenAllowed(mIDR, true)`.

## Konsekuensi

**Lebih mudah**

- Tidak ada uang sungguhan yang dipertaruhkan, dan siapa pun bisa mencoba demo dengan mIDR dari faucet.
- Seluruh mekanisme (escrow, oracle, Wasit, banding) tetap dijalankan end-to-end di chain publik.
- Deploy versi baru kontrak tidak mempertaruhkan dana, sehingga keputusan kontrak tidak upgradeable ([ADR-001](001-kontrak-tidak-upgradeable.md)) lebih mudah dijalani.

**Lebih sulit**

- Yang dibuktikan adalah mekanismenya, bukan perilaku pengguna dengan uang sungguhan.
- Kontrak tidak terikat ke mIDR, karena token diizinkan lewat `setTokenAllowed` dan `deals` menyimpan `token_address` dan `token_decimals` per transaksi. Tetapi konvensi Rp1 = 100 unit dan batas nominal di backend mengandaikan token 2 desimal, dan `fund` menolak token fee-on-transfer.

**Risiko dan mitigasi**

- mIDR dikira bernilai, atau proyek dikira layanan pembayaran. README dan dokumen menyatakan bahwa proyek hanya berjalan di testnet dan mIDR tidak punya nilai, dan `MockIDR` hanya di-deploy di testnet.
- Pindah ke uang sungguhan bukan sekadar mengganti token. Itu keputusan produk dan regulasi baru lewat salah satu dari dua jalur di atas, berada di luar scope MVP, dan memerlukan ADR baru.

## Rujukan

- [01-PRD.md, "Asumsi regulasi"](../01-PRD.md#asumsi-regulasi), ["Tujuan dan batasan"](../01-PRD.md#tujuan-dan-batasan), dan ["Parameter waktu dan biaya"](../01-PRD.md#parameter-waktu-dan-biaya)
- [02-ARSITEKTUR.md, "Konvensi data"](../02-ARSITEKTUR.md#konvensi-data), ["Lingkungan dan CI"](../02-ARSITEKTUR.md#lingkungan-dan-ci), dan ["Variabel lingkungan"](../02-ARSITEKTUR.md#variabel-lingkungan)
- [03-DESAIN-KONTRAK.md, "Kontrak"](../03-DESAIN-KONTRAK.md#kontrak) dan ["Deployment"](../03-DESAIN-KONTRAK.md#deployment)
