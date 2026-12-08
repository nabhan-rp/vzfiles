# Memaksimalkan Cloudflare Workers Paid di VZ Files (Pages Functions) / Maximizing Cloudflare Workers Paid on VZ Files

> **ID:** Panduan praktis memanfaatkan langganan **Cloudflare Workers Paid ($5/bulan)** pada proyek **VZ Files** yang tetap berjalan di **Cloudflare Pages + Pages Functions** (`files.vz.gay` / `file.vz.gay`), sementara arsitektur Workers standalone tingkat lanjut disiapkan untuk layanan mendatang **VZ Shares** (`shares.vz.gay`) dan **VZ Media** (`media.vz.gay`).  
> **EN:** Practical guide to getting full value from a **Cloudflare Workers Paid ($5/mo)** subscription on **VZ Files** running on **Cloudflare Pages + Pages Functions** (`files.vz.gay` / `file.vz.gay`), while keeping standalone Workers architectures reserved for upcoming **VZ Shares** (`shares.vz.gay`) and **VZ Media** (`media.vz.gay`).

---

## 1. Apa yang Otomatis Aktif di Pages Functions Setelah Langganan Workers Paid?

**ID:** Cloudflare Pages Functions secara internal berjalan di atas runtime Cloudflare Workers. Begitu akun Cloudflare Anda aktif berlangganan **Workers Paid**, kuota berikut **otomatis meningkat** pada seluruh endpoint `/functions/api/*` milik VZ Files tanpa perlu migrasi dari Pages:

| Kemampuan / Capability | Free Plan | Workers Paid ($5/mo) | Dampak Langsung di VZ Files (`v1.2.0`) |
| :--- | :--- | :--- | :--- |
| **Requests / Bulan** | 100.000 / hari | 10 juta / bulan (lalu $0.30/jt) | Tidak kena blokir limit harian saat unggahan chunk besar atau lalu lintas ramai. |
| **Subrequests per Invocation** | 50 | **1.000** | Endpoint **`POST /api/viking/list-multi`** dapat memindai hingga 40 folder & subfolder paralel (hingga 3 halaman/folder) dalam satu request tanpa gagal `Too many subrequests`. |
| **CPU Time per Invocation** | 10 ms | **30 detik** *(default, dapat dinaikkan)* | Sinkronisasi D1 untuk 1.024 entri riwayat, Tempat Sampah, dan pemindaian multi-folder Brankas SSO bebas timeout CPU. |
| **D1 Reads / Writes** | 5 jt read / 100 rb write per hari | **25 miliar read / 50 juta write per bulan** | Sinkronisasi multi-tab `/api/vault`, `/api/history`, dan `/api/vault-folders` sangat leluasa tanpa khawatir kuota harian habis. |
| **Streaming Relay (`upload-part`)** | Buffer terbatas | **Zero-buffer `ReadableStream`** | `PUT /api/viking/upload-part` meneruskan `context.request.body` langsung ke server unggahan VikingFile tanpa memuat potongan 50–100 MB ke RAM isolate (batas memori Worker 128 MB tetap aman). |

**EN:** Cloudflare Pages Functions run directly on the Workers runtime. Upgrading to **Workers Paid** automatically unlocks 10M requests/month, **1,000 subrequests per invocation** (powering parallel multi-folder scanning in `/api/viking/list-multi`), **30s CPU time**, and **25B D1 reads / 50M writes per month**—all without migrating off Cloudflare Pages.

---

## 2. Pengaturan Dashboard Cloudflare yang Disarankan / Recommended Dashboard Settings

Aktifkan pengaturan berikut di **Cloudflare Dashboard → Workers & Pages → `vzfiles` → Settings**:

1. **Placement → Smart Placement (`Enabled`)**
   - **ID:** Secara otomatis menjalankan Pages Functions lebih dekat dengan server upstream (`vikingfile.com`) dan database Cloudflare D1 (`vzfiles_db`), sehingga latensi `list-multi`, `check-file`, dan query D1 menjadi lebih singkat.
   - **EN:** Automatically runs Pages Functions closer to upstream APIs (`vikingfile.com`) and your D1 database (`vzfiles_db`), lowering latency for `list-multi` and D1 sync routes.

2. **Observability → Workers Logs (`Enabled`)**
   - **ID:** Aktifkan log real-time & historis untuk memantau status HTTP `/api/viking/*`, `/api/vault-folders`, atau error upstream VikingFile langsung dari dashboard (termasuk kuota Workers Paid Logs).
   - **EN:** Enable Workers Logs to inspect `/api/viking/*` and `/api/vault-folders` responses and upstream VikingFile failures directly in the dashboard.

3. **Runtime → Compatibility Date (`2024-11-01` atau terbaru)**
   - **ID:** Sudah dikonfigurasi di `wrangler.toml` (`compatibility_date = "2024-11-01"`). Pastikan pengaturan Production & Preview di Dashboard selaras agar API `ReadableStream` streaming relay bekerja optimal.
   - **EN:** Already set in `wrangler.toml`. Keep Production and Preview compatibility dates up to date for optimal `ReadableStream` pass-through behavior.

4. **D1 Database (`vzfiles_db`)**
   - **ID:** Tabel `user_vault_folders` otomatis dibuat saat pertama kali diakses (`/functions/api/vault-folders.ts`), atau Anda bisa menerapkannya secara manual via:
     ```bash
     npx wrangler d1 execute vzfiles_db --remote --file=cloudflare/vz-files-schema.sql
     ```
   - **EN:** The `user_vault_folders` table auto-bootstraps on first access, or can be applied manually using the Wrangler command above.

---

## 3. Mengapa VZ Files Tetap di Cloudflare Pages? (Pemisahan dengan VZ Shares & VZ Media)

**ID:** Fitur eksklusif Workers Paid tingkat lanjut—seperti **Cron Triggers** (untuk pemeriksaan tautan mati otomatis), **Queues**, **Durable Objects**, dan **R2 Direct Object Storage**—tidak dipaksakan ke **VZ Files** agar aplikasi tetap ringan, cepat, dan *zero-storage*. Kapabilitas Workers standalone penuh tersebut disiapkan khusus untuk layanan lanjutan ekosistem `vz.gay`:

- **VZ Shares** (`shares.vz.gay` · `share.vz.gay` — *Dalam Pengembangan*): Distribusi berkas multi-mirror paralel ke puluhan hingga ratusan endpoint publik + **Cron Link Checker** terjadwal.
- **VZ Media** (`media.vz.gay` — *Segera Hadir*): Platform hosting dan streaming media berkapasitas besar.

Pantau peta jalan layanan mendatang di: **https://vz.gay/services/upcoming**

**EN:** Standalone Workers capabilities such as **Cron Triggers**, **Queues**, **Durable Objects**, and **R2 Storage** are intentionally reserved for upcoming next-generation services—**VZ Shares** (multi-mirror distribution & scheduled cron link checker) and **VZ Media** (advanced media hosting)—keeping **VZ Files** lean on Cloudflare Pages. Track upcoming releases at **https://vz.gay/services/upcoming**.
