# ADR-002: Pull payment (saldo + `withdraw`)

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Setiap penyelesaian membagi `amount` menjadi sampai tiga bagian: pembeli, penjual, dan fee untuk treasury. Delapan fungsi bisa membawa transaksi ke status final (`release`, `refund`, `cancelUnshipped`, `settle`, `finalizeAfterInspection`, `finalizeRuling`, `resolveByPanel`, `forceSplit`), dan tiga di antaranya adalah fungsi timeout permissionless yang dipanggil keeper.

Alternatifnya adalah model push: fungsi penyelesaian langsung mentransfer token ke semua penerima di tx yang sama. Bila satu transfer gagal, misalnya karena token memanggil kontrak penerima dan kontrak itu revert, atau karena token menolak alamat itu, seluruh penyelesaian ikut revert. Satu penerima lalu bisa menahan status final dan bagian pihak lain, padahal tujuan produk menyatakan tidak ada dana yang boleh terkunci selamanya.

Dua hal membuat kegagalan transfer mungkin terjadi di desain ini: pembeli dan penjual boleh berupa smart account (tanda tangan mereka diverifikasi dengan `SignatureChecker`, EOA dan ERC-1271), dan admin bisa mengizinkan token selain `MockIDR` lewat `setTokenAllowed`.

## Keputusan

Penyelesaian hanya mengubah pembukuan di kontrak. Token baru berpindah saat pemilik saldo menariknya.

- Setiap bagian hasil `RekberinTypes.split` (pembeli, penjual, fee) dikredit ke `claimable[token][akun]`. `totalLocked` turun dan `totalClaimable` naik sebesar `amount`.
- `withdraw(token)` mentransfer seluruh saldo `msg.sender` untuk token itu dalam satu tx dan memancarkan `Withdrawn`. Treasury menarik fee dengan cara yang sama.
- Hanya `fund` dan `withdraw` yang memanggil token. Keduanya `nonReentrant` dan mengikuti checks-effects-interactions.

## Konsekuensi

**Lebih mudah**

- Penerima yang bermasalah hanya menahan saldonya sendiri; status final dan bagian pihak lain tidak terpengaruh.
- Fungsi penyelesaian tidak memanggil token, jadi fungsi timeout yang dipanggil keeper tidak bergantung pada perilaku penerima, dan permukaan reentrancy tinggal dua fungsi.
- Solvency bisa dinyatakan sebagai satu invariant: INV-1, `balanceOf(escrow) >= totalLocked + totalClaimable` untuk setiap token.

**Lebih sulit**

- Menerima dana butuh satu tx tambahan dari pengguna (US-12). "Dana cair" (US-05, US-06) berarti saldo di kontrak bertambah; token baru masuk wallet setelah `withdraw`. Web menyediakan halaman saldo untuk itu (Fase 4), dan gas disponsori untuk pengguna tanpa wallet di Fase 8 (US-16).
- Saldo tidak punya tabel di database. Sumbernya view `claimable(token, akun)`; event `Withdrawn` hanya diproyeksikan menjadi job notifikasi.
- Kontrak memegang dua jenis dana, yang masih terkunci dan yang sudah dikredit, sehingga `totalLocked` dan `totalClaimable` harus diperbarui dengan benar di `fund`, di setiap penyelesaian, dan di `withdraw`.

**Risiko dan mitigasi**

- Salah hitung pembagian atau kredit ke alamat yang salah. Mitigasi: fuzz test `split`, INV-2 (bagian pembeli + penjual + fee = `amount`), dan INV-5 (kredit hanya ke pembeli, penjual, atau treasury transaksi itu).
- Saldo yang tidak pernah ditarik tetap berada di kontrak. Saldo itu tetap milik akunnya: `withdraw` hanya mentransfer saldo `msg.sender`, dan tidak ada fungsi admin yang memindahkan dana.

## Rujukan

- [01-PRD.md, "User stories MVP (P0)"](../01-PRD.md#user-stories-mvp-p0): US-05, US-06, US-12
- [02-ARSITEKTUR.md, "Alur 2: pengiriman sampai dana cair"](../02-ARSITEKTUR.md#alur-2-pengiriman-sampai-dana-cair) dan ["Keputusan arsitektur (ADR)"](../02-ARSITEKTUR.md#keputusan-arsitektur-adr)
- [03-DESAIN-KONTRAK.md, "Pembagian dana"](../03-DESAIN-KONTRAK.md#pembagian-dana), ["Aturan implementasi"](../03-DESAIN-KONTRAK.md#aturan-implementasi), dan ["Invariant wajib"](../03-DESAIN-KONTRAK.md#invariant-wajib-foundry--10000-run)
- [04-SKEMA-DATABASE.md, "Proyeksi event"](../04-SKEMA-DATABASE.md#proyeksi-event): baris `Withdrawn`
