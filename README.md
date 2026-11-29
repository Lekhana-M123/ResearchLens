# ResearchLens

**Research Paper Passage Summarization & Simplified Knowledge Graph**

ResearchLens is a web application that accepts a research paper PDF, extracts **10 or more meaningful research passages** with exact 1-based PDF page references, generates a **concise source-grounded summary** for every passage, presents each original passage alongside its summary, constructs a **simplified, evidence-verified interactive research knowledge graph** with a downloadable multi-page academic PDF report, and saves each user's analyzed papers and reports durably in PostgreSQL.

---

## Key Features

- **Single-Paper PDF Extraction**: Extracts readable text page-by-page locally via `unpdf` (`pdf.js`), preserving original PDF page numbers and rejecting corrupted or image-only scanned files cleanly.
- **Section-Aware Passage Selection (10+ Passages)**: Identifies key academic sections (*Abstract*, *Introduction*, *Related Work*, *Methodology*, *Experimental Setup*, *Results*, *Discussion*, *Conclusion*) and selects 10–12 complete-sentence research passages.
- **Source-Grounded Individual Summaries**: Generates distinct, non-repetitive 1–2 sentence summaries per passage in controlled concurrent batches while verifying numerical metrics against the source text.
- **Simplified Interactive Research Knowledge Graph**: Builds an interactive Cytoscape flow diagram (*Research Domain → Problem/Topic → Methodology → Dataset/Setup → Evaluation Metrics → Key Findings*) consolidating duplicate acronyms, removing generic filler nodes, and normalizing directional arrows.
- **Full Provenance & Evidence Inspector**: Clicking any concept block or directional arrow displays its explanation, supporting passage IDs, exact PDF page numbers, and verbatim supporting text, plus section filtering and search across passage cards.
- **Publication-Grade PDF Report**: Generates a structured multi-page A4 PDF report (`Cover Page + Table of Contents`, `Research Paper Overview`, `Two-Column Passages & Summaries`, `Vector Knowledge Graph Diagram`, `Key Research Concepts`, `Relationship Analysis`, and `Evidence & References`).
- **PostgreSQL Authentication & Per-User Research History**:
  - Accounts are hashed with `node:crypto` `scrypt` + 16-byte random salts and verified via `timingSafeEqual`.
  - Sessions are SHA-256 hashed in PostgreSQL (`user_sessions`) with automatic sliding renewal and `HttpOnly; SameSite=Lax` cookies (`; Secure` behind HTTPS proxies).
  - Every uploaded PDF (`research_papers.pdf_bytes`), analysis state (`paper_analyses`), passage & summary (`analysis_passages`), concept (`analysis_concepts`), relationship & supporting evidence (`analysis_relationships`), and generated PDF report (`analysis_reports.report_bytes`) is stored in PostgreSQL under the authenticated user's `UUID` (`user_id`), strictly isolated between accounts.

---

## Technology Stack

- **Runtime**: Node.js `>= 20.12` (ES Modules)
- **Backend**: Express `^5.3.0`, PostgreSQL (`pg` connection pool, plus `@electric-sql/pglite` for zero-setup local dev & testing), Multer `^2.5.0` (in-memory upload buffer persisted to PostgreSQL `BYTEA`), `unpdf` `^2.2.2` (`pdf.js` extraction), `@google/genai` `^3.6.1` (server-side Gemini API integration), native `node:crypto` (`scrypt` auth & SHA-256 hashing), zero-dependency PDF 1.4 vector report generator
- **Frontend**: Vanilla HTML5, CSS3, ES2022 Modules (`public/index.html`, `public/styles.css`, `public/app.js`), Cytoscape.js `^3.35.0`

---

## Project Structure

```text
ResearchLens/
├── public/
│   ├── index.html               # Landing, Sign-In, Analyzer & Research History views
│   ├── styles.css               # Responsive dark academic theme
│   └── app.js                   # Client state, routing, history & Cytoscape controller
├── scripts/
│   └── verify-build.mjs         # Production build & security verification (`npm run build`)
├── src/
│   ├── auth.js                  # scrypt password hashing & PostgreSQL sessions/cookies
│   ├── cache.js                 # Optional cache helper
│   ├── config.js                # Environment configuration loader
│   ├── db.js                    # PostgreSQL pool, transactions & versioned migrations
│   ├── extract.js               # Page-by-page PDF text extraction (`unpdf`)
│   ├── gemini.js                # Batched passage summarization & graph extraction
│   ├── graph.js                 # Concept deduplication, arrow normalization & validation
│   ├── history.js               # Per-user PostgreSQL paper, graph & PDF report persistence
│   ├── jobs.js                  # 5-stage pipeline orchestrator & DB sync
│   ├── passages.js              # Section recognition & 10–12 passage selector
│   ├── pdf-report.js            # Multi-page A4 academic PDF report & vector graph builder
│   └── text-utils.js            # Text normalization, acronym matching & sentence helpers
├── tests/
│   └── researchlens-a13.test.mjs # Automated auth, history isolation, restart & graph tests
├── .env.example                 # Template of environment variables (safe to commit)
├── .gitignore                   # Excludes .env, .cache, .pgdata, node_modules, logs & PDFs
├── package.json                 # Dependencies and npm scripts
└── server.js                    # Express HTTP entry point & API routes
```

---

## Local Installation & Execution

1. **Install dependencies**:
   ```bash
   npm ci
   ```
   *(or `npm install`)*

2. **Configure environment variables**:
   Copy `.env.example` to `.env` and configure your keys:
   ```bash
   cp .env.example .env
   ```
   Edit `.env`:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-3.5-flash-lite
   DATABASE_URL=postgresql://username:password@localhost:5432/researchlens
   PORT=3000
   NODE_ENV=development
   ```
   *(Note: In local development (`NODE_ENV` unset or `development`), if `DATABASE_URL` is omitted, ResearchLens automatically uses an embedded local PostgreSQL database in `.pgdata/`. In production (`NODE_ENV=production`), `DATABASE_URL` is strictly required.)*

3. **Run build verification & automated tests**:
   ```bash
   npm run build
   npm test
   ```

4. **Start the server**:
   ```bash
   npm start
   ```
   Open `http://localhost:3000` in your browser.

---

## API Routes Overview

| Method | Route | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Container & PostgreSQL readiness probe |
| `GET` | `/api/config` | Public | Upload limits, key readiness boolean & active session user |
| `GET` | `/api/auth/me` | Public | Active authenticated session user (`null` if signed out) |
| `POST` | `/api/auth/register` | Public | Create user account in PostgreSQL & set `HttpOnly` cookie |
| `POST` | `/api/auth/login` | Public | Verify password (`scrypt` + `timingSafeEqual`) & set cookie |
| `POST` | `/api/auth/logout` | Public | Delete session from PostgreSQL & clear cookie |
| `GET` | `/analyzer` | Auth Required | Analyzer workspace (`302` redirect to `/signin` if signed out) |
| `POST` | `/api/jobs` | Auth Required | Upload single PDF (`multipart/form-data`, field `paper`) & start analysis |
| `GET` | `/api/jobs/:id` | Auth Required | Poll live progress or fetch user's saved analysis |
| `POST` | `/api/jobs/:id/retry` | Auth Required | Resume interrupted AI step without repeating completed work |
| `GET` | `/api/jobs/:id/report.pdf` | Auth Required | Download generated multi-page A4 PDF report |
| `GET` | `/api/history` | Auth Required | List the signed-in user's saved research paper analyses |
| `GET` | `/api/history/:id` | Auth Required | Reopen a saved analysis with passages, summaries & graph |
| `GET` | `/api/history/:id/paper.pdf` | Auth Required | Download the user's original uploaded research paper PDF |
| `GET` | `/api/history/:id/report.pdf` | Auth Required | Download the user's generated A4 PDF report |
| `DELETE` | `/api/history/:id` | Auth Required | Delete one of the user's saved analyses |

---

## Production Deployment & Durable Storage Notes

1. **PostgreSQL Durable Storage**:
   - Uploaded PDFs (`research_papers.pdf_bytes`), extracted passages, summaries, simplified knowledge graphs, supporting evidence, and generated PDF reports (`analysis_reports.report_bytes`) are stored inside **PostgreSQL (`DATABASE_URL`)** rather than Render's ephemeral container filesystem.
   - As a result, user accounts, sessions, and research history survive browser refreshes, server restarts, Render redeployments, and container replacements.
2. **Important Note on Database Provider Persistence**:
   - **Render Free Postgres** survives Web Service redeployments and restarts, **but Render's Free-tier PostgreSQL databases have a 1 GB storage limit and expire after 30 days** unless upgraded to a paid Render Postgres plan.
   - For long-term non-expiring free PostgreSQL hosting with Render Free Web Services, point `DATABASE_URL` at a non-expiring managed PostgreSQL database (such as **Neon** or **Supabase** PostgreSQL with `?sslmode=require`), or use a paid Render Postgres plan.
3. **Render Web Service Settings**:
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
   - **Environment Variables**: `NODE_ENV=production`, `DATABASE_URL=<postgresql-connection-url>`, `GEMINI_API_KEY=<your-key>`
