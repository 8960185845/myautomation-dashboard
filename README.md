# Arshad Media Studio dashboard

Static GitHub Pages admin UI backed by a protected Supabase Edge Function.

## One-time deployment

1. In Supabase SQL Editor, run `supabase/migrations/202612030001_admin_portal.sql` if needed, then run `supabase/migrations/202612030002_multi_user_security.sql` once.
2. Deploy both `supabase/functions/admin-api` and `supabase/functions/telegram-webhook` with JWT verification disabled.
3. In this GitHub repository, open **Settings → Secrets and variables → Actions**.
4. Add variable `SUPABASE_URL` with `https://urmbhwxlqdixvhajoimp.supabase.co`.
5. Add repository secret `SUPABASE_PUBLISHABLE_KEY` with the Supabase publishable/anon key. This key is designed for browser use; sensitive access remains behind the Edge Function and RLS.
6. Open **Settings → Pages → Build and deployment** and choose **GitHub Actions**.
7. Run **Actions → Deploy admin dashboard → Run workflow**, or push to `main`.
8. Login to the website, open **Secrets**, and click **Connect Telegram approval** once. This keeps approval mandatory but starts YouTube upload in a separate short workflow.

Before the first login, add these Supabase Edge Function secrets: `ADMIN_USERNAME` and either `ADMIN_PASSWORD` or `ADMIN_PASSWORD_SHA256`, plus the existing `OTP_HASH_SECRET`. The first valid login creates the protected database-backed superadmin. After that, use **Users & security** to create Operators and Viewers. Also add `CLOUDINARY_URL` to Supabase Edge Function secrets to enable secure Manual upload; the browser receives only a short-lived signed upload request, never the Cloudinary secret.

The site URL is `https://8960185845.github.io/myautomation-dashboard/`.

## Local preview

```bash
npm install
npm run dev
```

Append `?preview=1` to inspect the UI without calling Supabase.

## Security

- GitHub, Telegram, Cloudinary and database secrets remain in Supabase Edge Function secrets.
- The public repository contains no private credentials.
- Every user needs a salted PBKDF2 password and a device-bound Telegram OTP. Codes expire after 15 minutes, requests are rate-limited, and sessions expire after 15 minutes of inactivity.
- The superadmin is protected from deletion and is the only role allowed to manage users or inspect exact-IP security events.
- Operators may generate, upload and manage videos. Viewers are read-only.
- OTP alerts identify the user and include IP, browser, platform, screen, language, timezone and timestamp. An optional per-user Telegram chat ID can route a user's OTP privately; otherwise the central admin chat is used.
- Row Level Security blocks browser access to the underlying tables.

