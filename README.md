# Arshad Media Studio — Automated YouTube Shorts & Instagram Reels Platform

An end-to-end, self-hostable AI video production & social publishing studio that researches topics, writes Hindi/English scripts, synthesizes neural voiceovers, generates 9:16 vertical visuals, renders 30 FPS Full-HD MP4 videos with high-CTR thumbnails, routes them through Telegram/WhatsApp approval, and publishes to **YouTube Shorts** and **Instagram Reels** with live analytics.

---

## 1. Architecture & Tech Stack

| Layer | Directory / Service | Technology |
| :--- | :--- | :--- |
| **Admin Dashboard (UI)** | `myautomation-dashboard/` | React 18 + Vite (SPA with hash routing `#/overview`, `#/generate`, `#/schedule`, `#/history`, `#/analytics`, `#/secrets`, `#/users`) |
| **Control Plane API** | `myautomation-dashboard/supabase/functions/admin-api/` | Supabase Edge Functions (Deno / TypeScript), PostgreSQL state & jobs tables, `pg_cron` exact-minute scheduler |
| **Video Production Engine** | `myautomation/app/` | Python 3.11, FFmpeg (H.264 + AAC 48kHz), Pillow (PIL), Edge-TTS / ElevenLabs, Cloudflare Workers AI (`FLUX.1-schnell`), Tavily, Groq / Gemini / OpenAI / Anthropic / OpenRouter |
| **Media Hosting** | Cloudinary | Temporary MP4 & thumbnail hosting for Telegram previews & Instagram Reels public HTTPS ingestion |
| **Execution** | GitHub Actions **or** Docker | Runs on GitHub Actions (`generate-video.yml` / `upload-approved.yml`) or self-hosted anywhere via Docker |

---

## 2. End-to-End Pipeline Flow

1. **Trigger:** User clicks **Generate** in the dashboard (or `pg_cron` triggers **Daily Schedule** at the configured IST minute).
2. **Research & Scripting (`app/research.py`):**
   - Fetches trending local/national news (RSS + Tavily) or uses your custom creative brief.
   - Calls your selected AI provider (**Groq**, **Gemini**, **OpenAI**, **Anthropic**, **OpenRouter**, or custom API) to output a structured beat-by-beat JSON script + visual prompts.
3. **Voiceover & Frame-Locked Timing (`app/media.py`):**
   - Synthesizes each beat via Indian Neural Edge-TTS (`hi-IN-SwaraNeural`, `en-IN-NeerjaNeural`, etc.) or ElevenLabs.
   - Trims dead edges and aligns audio to exact 30 FPS frame boundaries (`1600 samples/frame @ 48kHz`) for zero audio-video drift.
4. **Visual Generation & Compositing (`app/media.py`):**
   - Generates vertical 9:16 scenes via **Cloudflare Workers AI (`FLUX.1-schnell`)** → `FAL_KEY` → `HF_TOKEN` → `hf_zerogpu_flux` → Tavily/Pixabay/Unsplash/Wikipedia fallbacks.
   - Composites smooth Ken Burns motion, opening crimson-and-black Reel hook banner, optional subtitles, `@arshadMediaStudio` watermark, and a **1280×720 high-CTR thumbnail**.
5. **Approval & Publishing:**
   - Uploads MP4 + thumbnail to Cloudinary and sends an **Approve / Reject** message to Telegram (and triggers a live chime + frosted-blur approval popup in the dashboard).
   - Upon approval, uploads to **YouTube Shorts** and/or **Instagram Reels** and logs all token/image/upload metrics to **Analytics**.

---

## 3. Required & Optional Secrets

Configure these in **Dashboard → Secrets** (or `.env` when self-hosting with Docker):

### Core Required Secrets
* `SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY` — Database & Edge Function backend.
* `GROQ_API_KEY` *(recommended free)* or `GEMINI_API_KEY` — Primary AI script writer.
* `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` *(free 10k neurons/day)* — Primary 9:16 `FLUX.1-schnell` AI image generator.
* `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` — Video & thumbnail storage.
* `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID` — OTP login security & video approval alerts.
* `YOUTUBE_TOKEN_JSON` — OAuth token for YouTube Shorts publishing & analytics.

### Optional Secrets
* `TAVILY_API_KEY` — Live web search & fallback editorial photos.
* `INSTAGRAM_ACCOUNT_ID` & `INSTAGRAM_ACCESS_TOKEN` — Instagram Reels publishing & insights.
* `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_DEFAULT_ADMIN_PHONE` — WhatsApp OTP delivery.
* `FAL_KEY` / `HF_TOKEN` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY` / `ELEVENLABS_API_KEY` — Additional AI/voice providers.

---

## 4. Self-Hosting Anywhere with Docker

You can host both the **Dashboard** and the **Python Video Worker** on any VPS (DigitalOcean, Hetzner, AWS EC2, Render, Railway, or local server):

```bash
# 1. Create a .env file in the root directory with your secrets
cp .env.example .env

# 2. Build and start both containers
docker compose up -d --build
```

* **Dashboard URL:** `http://your-server-ip:8080`
* **Video Worker:** Runs `myautomation` inside a pre-configured Python 3.11 + FFmpeg + Noto Devanagari font container.

### Manual Local Development
```bash
# Frontend Dashboard
cd myautomation-dashboard
npm install
npm run dev

# Deploy Supabase Edge Function
supabase functions deploy admin-api --no-verify-jwt

# Python Video Pipeline
cd ../myautomation
pip install -r requirements.txt
python -m app.main
```
