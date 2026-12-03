# Arshad Media Studio dashboard

Static GitHub Pages admin UI backed by a protected Supabase Edge Function.

## One-time deployment

1. In Supabase SQL Editor, run both files in `supabase/migrations/` in filename order. The second adds same-device OTP/session protection, masked IP and browser metadata.
2. Deploy both `supabase/functions/admin-api` and `supabase/functions/telegram-webhook` with JWT verification disabled.
3. In this GitHub repository, open **Settings → Secrets and variables → Actions**.
4. Add variable `SUPABASE_URL` with `https://urmbhwxlqdixvhajoimp.supabase.co`.
5. Add repository secret `SUPABASE_PUBLISHABLE_KEY` with the Supabase publishable/anon key. This key is designed for browser use; sensitive access remains behind the Edge Function and RLS.
6. Open **Settings → Pages → Build and deployment** and choose **GitHub Actions**.
7. Run **Actions → Deploy admin dashboard → Run workflow**, or push to `main`.
8. Login to the website, open **Secrets**, and click **Connect Telegram approval** once. This keeps approval mandatory but starts YouTube upload in a separate short workflow.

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
- OTP codes expire after 15 minutes, attempts are limited, and admin sessions expire after 15 minutes of inactivity.
- Row Level Security blocks browser access to the underlying tables.

