# Wasit

Layanan Python untuk Wasit, agent AI pemutus sengketa di Rekberin. Saat ini isinya baru kerangka layanan: aplikasi FastAPI dengan endpoint `GET /health`, konfigurasi dari environment, dan satu smoke test. Pemrosesan bukti, graf LangGraph, dan skor risiko menyusul di fase berikutnya; desainnya ada di [docs/02-ARSITEKTUR.md](../../docs/02-ARSITEKTUR.md).

## Prasyarat

Cukup [uv](https://docs.astral.sh/uv/). Python 3.13 diunduh uv sendiri sesuai `.python-version`. Di Windows, jalankan semua perintah di dalam WSL.

## Perintah

Jalankan dari `services/wasit`.

```bash
uv sync                                    # buat .venv dan pasang dependensi dari uv.lock
uv run uvicorn wasit.app:app --port 8010   # jalankan server
curl http://localhost:8010/health          # {"status":"ok","service":"wasit","version":"0.1.0"}
```

Saat mengembangkan, tambahkan `--reload --reload-dir src` supaya server dimuat ulang setiap kali kode berubah.

Cek yang harus lulus sebelum commit:

```bash
uv run ruff check .            # lint
uv run ruff format --check .   # format; perbaiki dengan `uv run ruff format .`
uv run mypy                    # type check, mode strict
uv run pytest                  # test
```

Dari root repo, `pnpm check` ikut menjalankan cek Wasit.

## Konfigurasi

`src/wasit/settings.py` membaca environment variable di bawah ini. Namanya mengikuti bagian "Variabel lingkungan" di [docs/02-ARSITEKTUR.md](../../docs/02-ARSITEKTUR.md). Semuanya punya default, jadi layanan tetap jalan tanpa variabel apa pun. Nilai yang tidak valid menghentikan layanan saat start.

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | Nama level pino, sama dengan layanan TypeScript: `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `DATABASE_URL` | tidak diisi | URL koneksi PostgreSQL. Belum dipakai; `/health` tidak menyentuh database |

Layanan tidak membaca file `.env` sendiri. Untuk memakai `.env` di root repo, berikan lewat uv (file-nya harus ada):

```bash
uv run --env-file ../../.env uvicorn wasit.app:app --port 8010
```
