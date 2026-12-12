# Talent Finder: website + server

Express + SQLite. Real sign-up with OTP, profiles, bookings, seminar registration, waitlist, safety reports, account deletion, and an admin page to approve profiles.

## Run on your computer
    npm install
    DEMO_OTP=true ADMIN_KEY=choose-a-long-key npm start
Open http://localhost:3000 (admin: /admin). With DEMO_OTP=true the OTP is 123456.

## Put it online (Render.com, simplest)
1. Put this folder in a GitHub repo.
2. On render.com: New > Blueprint > pick the repo (it reads render.yaml). The disk keeps your database.
3. Set ADMIN_KEY to a long secret. Your site is live at https://<name>.onrender.com.
4. Add your domain (a .in name from GoDaddy/BigRock etc.) under Settings > Custom Domains.
Any host that runs Node 18+ or Docker works (Railway, Fly.io, a VPS). Keep the data folder on a persistent disk.

## Before you take real users (must do)
- DEMO_OTP: set to false and connect an SMS provider (MSG91 env vars are wired in server.js; India needs DLT registration).
- Payments: bookings are saved as "pending_payment". Connect an RBI-authorised payment aggregator (Razorpay, Cashfree) for escrow.
- Legal: complete privacy.html and terms.html, replace every [PLACEHOLDER], and have a lawyer review them.
- Under-18: guardian approval is recorded as a status only. Add a real guardian OTP/consent step before launch.
- Seminar join links in the seed data are examples. Edit them in server.js or the database.
- Back up the data folder regularly. Set SESSION_SECRET so logins survive restarts.
