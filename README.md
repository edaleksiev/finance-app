# finance-app

End-to-end-encrypted personal finance PWA (Preact + TypeScript + Vite). Data is encrypted in the
browser and stored in a private GitHub repository owned by the admin; the app itself is a static
site with no server. English and Turkish UI.

Setup (accounts, token, hosting, installing on devices): see [docs/SETUP.md](docs/SETUP.md).

## Development

- `npm install`, then `npm run dev` for a local dev server
- `npm run typecheck` – type-check

## Scripts

- `npm test` – run the test suite
- `npm run build` – production build into `dist/`
- `npm run check:private` – scan the repo for terms listed in a private terms file kept outside the repo
- `npm run hooks:install` – install git pre-commit / pre-push hooks that run the guard

## Private-information guard

The term list is read from `../private-terms.txt` (override with the `PRIVATE_TERMS_FILE`
environment variable). One term per line; blank lines and lines starting with `#` are ignored.
The guard fails closed: a missing or empty terms file is an error.
