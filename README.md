# #167 SQL Database Playground — Advanced

**QueryBench** — a SQL playground with a real mini SQL engine (tokenizer + recursive-descent parser + executor) written in plain JavaScript for this project. Open `index.html` directly (file:// works); no server, no CDN, no external assets, no SQL library.

Built by MITHAIGHAR TOUFIQ

## Features

- Sample database seeded on first run: `students` (7 rows), `courses` (4), `enrollments` (8) — built for JOIN practice; one-click reset
- Schema browser: tables, columns, types, PK/NOT NULL markers, row counts; click a table to SELECT it
- Editor: Ctrl+Enter to run, Tab inserts spaces, multiple statements separated by `;` (semicolons inside strings handled), 12 example queries
- Results grid with NULL/number/boolean rendering, row count, timing, CSV export; all output HTML-escaped
- Saved queries (save/load/delete), query history with OK/ERR markers (click to reload), stats (tables/rows/queries run)
- Whole-database export/import as JSON with validation
- Persistence in localStorage

## Supported SQL

- `CREATE TABLE` with INT / REAL / TEXT (VARCHAR) / BOOLEAN, `PRIMARY KEY` (inline or table-level), `NOT NULL`, `IF NOT EXISTS`; `DROP TABLE [IF EXISTS]`; `ALTER TABLE ADD COLUMN ... [DEFAULT value]`
- `INSERT INTO ... [(columns)] VALUES (...), (...)` with type coercion/checks, NOT NULL checks and primary-key uniqueness (batch is all-or-nothing)
- `SELECT [DISTINCT] * | table.* | columns/aggregates/expressions [AS alias] FROM ...`
  - `JOIN` / `INNER JOIN` / `LEFT JOIN` with `ON`, chainable, table aliases, ambiguous-column detection
  - `WHERE` with AND/OR/NOT, `= != <> < <= > >=`, `IS [NOT] NULL`, `[NOT] LIKE` (% and _), `[NOT] IN (...)`, `[NOT] BETWEEN`, arithmetic `+ - * /`, parentheses, `--` and `/* */` comments
  - `COUNT/SUM/AVG/MIN/MAX` with `GROUP BY` and `HAVING`
  - `ORDER BY` multiple keys ASC/DESC (NULLs last), `LIMIT` / `OFFSET`
- `UPDATE ... SET col = expression [WHERE ...]` (primary-key collision checked, all-or-nothing)
- `DELETE FROM ... [WHERE ...]`
- Helpers: `SHOW TABLES`, `DESCRIBE table`
- Specific error messages: unknown table/column (with available names), type errors, duplicate PK, division by zero, unterminated string, unsupported feature named explicitly

## Honest limits

- This is a learning subset, not a full SQL database: no subqueries, UNION, views, triggers, transactions, foreign-key enforcement, date types, or functions beyond the 5 aggregates. Unsupported statements say so instead of guessing.
- Data lives in memory + localStorage; there are no indexes, so keep datasets learning-size.
- String comparison in `=` is case-sensitive; `LIKE` is case-insensitive. AVG is rounded to 4 decimal places.

## Files

- `index.html` — structure
- `style.css` — styling (distinct maroon/gold/cream theme, responsive)
- `script.js` — SQL engine, sample DB, UI, storage

Built by MITHAIGHAR TOUFIQ
