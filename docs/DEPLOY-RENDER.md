# Deploy on Render (prototype)

Prototype. Synthetic data only. Not for clinical use.

1. Render: New > Web Service > pick this repo, branch `main`.
2. Runtime Node. Build command `npm install`. Start command `npm start`. Instance type Free.
3. Create. When live, open `https://<name>.onrender.com/health` (expect `{"ok":true,...}`) and `/` (banner page).

Free plan: sleeps after ~15 minutes idle (first request is slow); no persistent disk.
No environment variables are needed. Render sets `PORT`; the server reads it.
