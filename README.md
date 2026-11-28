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
- **Session Authentication**: Protects `/analyzer` and `/api/jobs*` endpoints using Node `scrypt` password hashing, `timingSafeEqual` verification, and `HttpOnly` session cookies (`Secure` automatically enabled behind HTTPS proxies).

---

## Technology Stack

- **Runtime**: Node.js `>= 20.12` (ES Modules)
- **Backend**: Express `^5.3.0`, Multer `^2.5.0` (in-memory PDF upload handling), `unpdf` `^2.2.2` (`pdf.js` extraction), `@google/genai` `^3.6.1` (server-side Gemini API integration), native `node:crypto` (`scrypt` auth & SHA-256 hashing), zero-dependency PDF 1.4 vector report generator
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
│   ├── auth.js                  # scrypt password hashing, persistent sessions & cookies
│   ├── cache.js                 # Optional JSON cache helper
│   ├── config.js                # Environment configuration loader
│   ├── extract.js               # Page-by-page PDF text extraction (`unpdf`)
│   ├── gemini.js                # Batched passage summarization & graph extraction
│   ├── graph.js                 # Concept deduplication, arrow normalization & validation
│   ├── jobs.js                  # 5-stage pipeline orchestrator & 6-part timing tracker
│   ├── passages.js              # Section recognition & 10–12 passage selector
│   ├── pdf-report.js            # Multi-page A4 academic PDF report & vector graph builder
│   └── text-utils.js            # Text normalization, acronym matching & sentence helpers
├── tests/
│   └── researchlens-a13.test.mjs # Self-contained end-to-end automated test suite
├── .env.example                 # Template of environment variables (safe to commit)
├── .gitignore                   # Excludes .env, .cache, node_modules, logs, and PDFs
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
   Copy `.env.example` to `.env` and add your Gemini API key:
   ```bash
   cp .env.example .env
   ```
   Edit `.env`:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-3.5-flash-lite
   PORT=3000
   ```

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
| `GET` | `/api/health` | Public | Container/load-balancer readiness probe |
| `GET` | `/api/config` | Public | Upload limits, key readiness boolean & active session user |
| `POST` | `/api/auth/register` | Public | Create user account & set `HttpOnly` session cookie |
| `POST` | `/api/auth/login` | Public | Authenticate user & set `HttpOnly` session cookie |
| `POST` | `/api/auth/logout` | Public | Destroy session & clear cookie |
| `GET` | `/analyzer` | Auth Required | Analyzer workspace (`302` redirect to `/signin` if signed out) |
| `POST` | `/api/jobs` | Auth Required | Upload single PDF (`multipart/form-data`, field `paper`) & start analysis |
| `GET` | `/api/jobs/:id` | Auth Required | Poll live progress stages, timings, summaries & graph |
| `POST` | `/api/jobs/:id/retry` | Auth Required | Resume failed/interrupted AI step without repeating completed work |
| `GET` | `/api/jobs/:id/report.pdf` | Auth Required | Download the generated multi-page PDF report |

---

## Production Deployment Notes

- **Recommended Hosting**: Deploy as a **single-instance stateful Node.js web service** (e.g., Render Web Service, Railway, Fly.io, DigitalOcean App Platform, or a Linux VM) with Node.js 20.12+. Avoid stateless serverless functions (such as Vercel Functions or AWS Lambda), because asynchronous background jobs (`POST /api/jobs` → `GET /api/jobs/:id`) and active PDF report buffers are held in Node process memory (`3h` TTL).
- **Persistent User Sessions**: Mount a persistent volume and set `DATA_DIR=/var/data` (or your volume path) so `auth-users.json` and `auth-sessions.json` persist across container redeployments.
- **HTTPS & Reverse Proxies**: `server.js` enables `trust proxy`, automatically adding the `Secure` attribute to session cookies when served over HTTPS (`X-Forwarded-Proto: https`).
