# Quick start

[← Back to the README](../README.md)

Requirements: **Node.js 22.13 or newer** (the server uses the built-in `node:sqlite`; no native modules, no database server).

```sh
npm install
cp .env.example .env        # optional; everything has a default
npm run dev
```

Open <http://localhost:5173>. In development you can sign in with any email through the dev form, or use the email link (it is shown on the page and printed in the server log).

With no AI configured the notebook works fully; margin notes are just off. To try the AI without a key, run with the deterministic mock:

```sh
AI_PROVIDER=mock npm run dev
```

The mock questions a few planted mistakes, for example "The Great Wall of China is the only human structure visible from the Moon with the naked eye." or "At sea level, water boils at 50 degrees Celsius."
