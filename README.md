# ResearchLens

**Research Paper Passage Summarization & Simplified Knowledge Graph**

ResearchLens is a web application that accepts a research paper PDF, extracts **10 or more meaningful research passages** with exact 1-based PDF page references, generates a **concise source-grounded summary** for every passage, presents each original passage alongside its summary, and constructs a **simplified, evidence-verified interactive research knowledge graph** with a downloadable multi-page academic PDF report.

---

## Key Features

- **Single-Paper PDF Extraction**: Extracts readable text page-by-page locally via `unpdf` (`pdf.js`), preserving original PDF page numbers and rejecting corrupted or image-only scanned files cleanly.
- **Section-Aware Passage Selection (10+ Passages)**: Identifies key academic sections (*Abstract*, *Introduction*, *Related Work*, *Methodology*, *Experimental Setup*, *Results*, *Discussion*, *Conclusion*) and selects 10–12 complete-sentence research passages.
- **Source-Grounded Individual Summaries**: Generates distinct, non-repetitive 1–2 sentence summaries per passage in controlled concurrent batches while verifying numerical metrics against the source text.
- **Simplified Interactive Research Knowledge Graph**: Builds an interactive Cytoscape flow diagram (*Research Domain → Problem/Topic → Methodology → Dataset/Setup → Evaluation Metrics → Key Findings*) consolidating duplicate acronyms, removing generic filler nodes, and normalizing directional arrows.
- **Full Provenance & Evidence Inspector**: Clicking any concept block or directional arrow displays its explanation, supporting passage IDs, exact PDF page numbers, and verbatim supporting text, plus section filtering and search across passage cards.
- **Publication-Grade PDF Report**: Generates a structured multi-page A4 PDF report (`Cover Page + Table of Contents`, `Research Paper Overview`, `Two-Column Passages & Summaries`, `Vector Knowledge Graph Diagram`, `Key Research Concepts`, `Relationship Analysis`, and `Evidence & References`).
- **PostgreSQL-Backed Authentication & Persistent Sessions**: Stores user accounts (`scrypt` salted password hashes + `timingSafeEqual` verification) and SHA-256 hashed session tokens with automatic expiration in PostgreSQL via `DATABASE_URL`, using `HttpOnly` session cookies (`Secure` automatically enabled behind HTTPS proxies).

---

## Technology Stack

- **Runtime**: Node.js `>= 20.12` (ES Modules)
- **Backend**: Express `^5.3.0`, PostgreSQL (`pg` connection pool), Multer `^2.5.0` (in-memory PDF upload handling), `unpdf` `^2.2.2` (`pdf.js` extraction), `@google/genai` `^3.6.1` (server-side Gemini API integration), native `node:crypto` (`scrypt` auth & SHA-256 hashing), zero-dependency PDF 1.4 vector report generator
- **Frontend**: Vanilla HTML5, CSS3, ES2022 Modules (`public/index.html`, `public/styles.css`, `public/app.js`), Cytoscape.js `^3.35.0`

---

## Project Structure

```text
ResearchLens/
├── public/
│   ├── index.html               # Landing, Sign-In, and Protected Analyzer views
│   ├── styles.css               # Responsive dark academic theme
│   └── app.js                   # Client state, routing, Cytoscape layout & provenance UI
├── scripts/
│   └── verify-build.mjs         # Production build & security verification (`npm run build`)
├── src/
│   ├── auth.js                  # scrypt password hashing & PostgreSQL-backed sessions/cookies
│   ├── cache.js                 # Optional JSON cache helper for PDF text extraction
│   ├── config.js                # Environment configuration loader
│   ├── db.js                    # PostgreSQL connection pool & idempotent startup schema init
│   ├── extract.js               # Page-by-page PDF text extraction (`unpdf`)
│   ├── gemini.js                # Batched passage summarization & graph extraction
│   ├── graph.js                 # Concept deduplication, arrow normalization & validation
│   ├── jobs.js                  # 5-stage pipeline orchestrator & 6-part timing tracker
│   ├── passages.js              # Section recognition & 10–12 passage selector
│   ├── pdf-report.js            # Multi-page A4 academic PDF report & vector graph builder
│   └── text-utils.js            # Text normalization, acronym matching & sentence helpers
├── tests/
│   └── researchlens-a13.test.mjs # Automated auth, persistence, extraction & graph test suite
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
   ```
   *(Note: In local non-production development (`NODE_ENV` unset or `development`), if `DATABASE_URL` is omitted, ResearchLens automatically uses an embedded local PostgreSQL store in `.pgdata/` so `npm start` works immediately without requiring a separate local Postgres daemon. In production (`NODE_ENV=production`), `DATABASE_URL` is strictly required.)*

3. **Run build verification & automated tests**:
   ```bash
   npm run build
   npm test
   ```

4. **Start the server**:
   ```bash
   npm start
   ```
   Open `http://localhost:3000` in your browser, create an account or sign in, and upload a research paper PDF.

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
| `GET` | `/api/jobs/:id` | Auth Required | Poll live progress stages, timings, summaries & graph |
| `POST` | `/api/jobs/:id/retry` | Auth Required | Resume failed/interrupted AI step without repeating completed work |
| `GET` | `/api/jobs/:id/report.pdf` | Auth Required | Download the generated multi-page PDF report |

---

## Production Deployment on Render (with Render PostgreSQL)

1. **Create a Render PostgreSQL Database**:
   - In the Render Dashboard, click **New + → Postgres** (the Free tier works out of the box).
   - Once created, copy its **Internal Database URL** (if your Render Web Service is in the same region) or **External Database URL**.
2. **Configure Your Render Web Service**:
   - **Runtime**: Node (`>= 20.12`)
   - **Build Command**: `npm install && npm run build` (or `npm ci && npm run build`)
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
   - **Environment Variables**:
     - `NODE_ENV` = `production`
     - `DATABASE_URL` = *(paste your Render Postgres Internal Database URL)*
     - `GEMINI_API_KEY` = *(paste your Gemini API key)*
     - `GEMINI_MODEL` = `gemini-3.5-flash-lite` (optional)
3. **Automatic Schema Creation**:
   - On startup, `server.js` automatically runs idempotent `CREATE TABLE IF NOT EXISTS` statements (`users` and `user_sessions`) before accepting HTTP traffic, so user accounts and active sessions persist across Render container restarts and redeployments.
4. **HTTPS & Reverse Proxies**:
   - `server.js` sets `trust proxy`, automatically appending `; Secure` to `HttpOnly; SameSite=Lax` session cookies behind Render's TLS proxy (`X-Forwarded-Proto: https`).
