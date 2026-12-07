# scripts

## import_excel.py

Imports the legacy Google Sheet export into the database (history per asset class, current
positions, instruments, FX rates) and writes a data-quality report.

```
cd backend && uv run python ../scripts/import_excel.py ../data/Wallet.xlsx [--reset]
```

- Put the Excel at `data/Wallet.xlsx` (the `data/` folder is git-ignored, never commit it).
- The report is written to `data/import-report.md` (git-ignored, it contains real numbers).
- Refuses to run on a database that already has data; `--reset` wipes the imported tables first
  (currencies are kept). `--reset` itself refuses if the database has any app-created snapshot
  (`source = app`): run `make backup` first. The wipe and the import are one
  transaction, and the workbook is parsed before anything is touched, so a bad file or a
  missing FX rate leaves the old data in place.
- The report is written even when the import fails (it then starts with the error).
- The database comes from `WALLET_DATABASE_URL` (default: the local `wallet` database).
- The import logic lives in `backend/app/importers/excel.py`.
