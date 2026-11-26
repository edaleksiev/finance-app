# finance-app

End-to-end-encrypted personal finance PWA (Preact + TypeScript + Vite).

## Scripts

- `npm test` – run the test suite
- `npm run build` – production build into `dist/`
- `npm run check:private` – scan the repo for terms listed in a private terms file kept outside the repo
- `npm run hooks:install` – install git pre-commit / pre-push hooks that run the guard

## Private-information guard

The term list is read from `../private-terms.txt` (override with the `PRIVATE_TERMS_FILE`
environment variable). One term per line; blank lines and lines starting with `#` are ignored.
The guard fails closed: a missing or empty terms file is an error.
