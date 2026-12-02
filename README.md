# Before You Post

An AI photo privacy auditor. Upload a photo, see what it gives away (ID cards, addresses, passwords, license plates, faces…), choose how to hide each one (blackout, blur or pixelate), and download a sanitized copy.

See [PROJECT.md](PROJECT.md) for the full product brief.

## Setup

Requires Node.js 24+ (the backend runs TypeScript directly with Node's built-in type stripping).

```sh
npm install
cp backend/.env.example backend/.env   # then set OPENAI_API_KEY
npm run dev
```

Open http://localhost:5173. The header shows **Backend connected** when the API is reachable.

Try it with [samples/fictional-desk.png](samples/fictional-desk.png) (obvious risks) or [samples/fictional-office.png](samples/fictional-office.png) (obvious risks plus subtle clues: logos, signage, a reflection, a tattoo, event items), or [samples/fictional-living-room.png](samples/fictional-living-room.png) (a few specific clues among generic furniture that should not be flagged). Every detail in them is made up.

### Environment variables (`backend/.env`)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `OPENAI_API_KEY` | yes, for analysis | — | OpenAI key. Without it the server still starts, and `/api/analyze` returns 503. |
| `OPENAI_MODEL` | no | `gpt-5.5` | Any OpenAI model that accepts images and supports structured outputs. |
| `OPENAI_REASONING_EFFORT` | no | `low` | `low`, `medium` or `high`. Low took ~13 s per photo in testing; the default effort took ~55 s and can hit the 50 s timeout. Leave it empty for models without reasoning (e.g. `gpt-4.1`). |
| `PORT` | no | `8787` | Backend port. The Vite proxy expects 8787. |

`.env` files are git-ignored; only `.env.example` is committed.

## Commands (run from the repo root)

| Command | What it does |
|---|---|
| `npm run dev` | Starts the backend (:8787, auto-restarts on change) and the frontend (:5173) together |
| `npm run typecheck` | `tsc` for both apps |
| `npm run build` | Type-checks the backend and builds the frontend into `frontend/dist` |
| `npm test` | Unit tests for both apps (`node --test`) |

No linter is configured.

## Architecture

```
frontend/  React + Vite + Tailwind (the browser)
  src/image.ts     checks the file (type, size, decodes, ≤50 MP), rotates it upright,
                   and makes the AI copy: a fresh JPEG, ≤1536 px, with no metadata
  src/App.tsx      upload, consent, analyze call, selection state, before/after view, export
  src/Findings.tsx bounding-box overlay (handles, edit state) and findings list
  src/boxes.ts     move/resize geometry: clamping, minimum size, no inverted boxes
  src/redact.ts    box → pixel conversion, redaction effects (blackout, blur, pixelate; add new ones to EFFECTS), export
backend/   Fastify + OpenAI SDK + Zod
  src/app.ts       GET /api/health, POST /api/analyze, auditor instructions, error handling
  src/schema.ts    Zod schemas for findings and bounding boxes, image payload checks
  src/index.ts     loads config and starts the server
samples/   test image with fictional details
```

**Flow:**
1. The browser decodes the photo upright and keeps the full-resolution pixels in memory.
2. With the user's consent, it sends only the metadata-free copy to `POST /api/analyze` as `{ image: dataUrl }`.
3. The backend checks the bytes (real JPEG/PNG, ≤10 MB) and asks OpenAI for structured findings.
4. The model returns boxes in pixels of the image it saw (the backend reads the size from the image header and states it in the request). The backend converts them to `[left, top, right, bottom]` fractions (0–1), clamps them to the image, drops zero-area or malformed ones and returns `{ risks: [...] }`. The stored boxes never include padding. Padding is added only when redacting (adjustable, default 1%).
5. The browser draws the boxes. The user can pick which findings to redact, and can move or resize any box: click it, then drag it or one of its 8 handles. Arrow keys nudge the focused box. The user can also draw new regions, label or delete them, dismiss wrong AI findings, reset a box to the AI's original, and undo (Ctrl/⌘+Z). Edits are stored as 0–1 coordinates separately from the AI's boxes, so editing never sends another AI request.
6. The browser applies each region's method (blackout, blur or pixelate, with adjustable strength) to a full-resolution canvas and exports a newly encoded PNG or JPEG. Effects touch only the pixels inside each box. Where boxes overlap, blackout is always drawn last, so it stays on top. High-risk findings default to blackout even when the default method is blur or pixelate.

**What the detector looks for:** the model is tuned to find meaningful risks without asking for unnecessary redaction. It flags only elements with specific, distinguishable information (readable text, recognisable logos, unique landmarks, faces) and skips generic furniture, plain clothing, plants, walls and scenery. Boxes target the revealing part itself (the logo, not the shirt; the plate, not the car), and the model checks each finding for what it reveals and whether a smaller box would do. Categories: identity, contact details, financial, credentials, vehicles, affiliations (logos, uniforms, lanyards), location clues (signs, storefronts, transit, landmarks), activities and events (tickets, wristbands, travel documents, schedules), screens, documents, reflections, faces and distinctive features (tattoos, monograms). It checks the image in two passes, the second one sweeping corners, background, clothing and reflections. It reports one finding per object and a separate finding for each repeated logo. Severity (privacy impact) is kept separate from confidence (how sure it is that the item is there). Each finding says what is visible and, separately, what it *could* reveal, worded as a possibility. High and medium findings start selected. Low ones are listed for review but not selected. The server also checks every box: boxes over 35% of the image are flagged "Large area, check before redacting" and start unselected, and low-severity boxes covering at least 90% of the image (whole-scene impressions) are dropped.

**Security properties:**
- The OpenAI key exists only in the backend. Nothing in the frontend build references it.
- Photos are not saved anywhere. Request logging is off, and errors log only the HTTP status and error type.
- EXIF, GPS and camera data are removed before upload and are not in the download, because both are freshly re-encoded from a canvas.
- Redaction changes the exported pixels, not just a CSS overlay. Blackout is the default and the only method that removes the information. Picking blur or pixelate for a high-risk finding shows a warning.
- The model is told that text in the image is untrusted. In testing, an "ignore previous instructions" note in the sample was reported as a risk, not obeyed.
- The model is told not to repeat sensitive values, identify people or guess exact locations.

## Known limitations

- **The AI can miss things, and its boxes are approximate.** Always review the result. Padding (default 1%) and hand-drawn regions help cover the gaps.
- Boxes for small items (logos, tattoos) can be off by about their own width; the AI finds them but places them less precisely. Check the before/after view and draw your own region where needed.
- Results vary between runs. The detector found nearly all of the 17 planted clues in the staged office scene. Repeated logos on one object are sometimes boxed as one strip instead of separately.
- The AI sees a copy capped at 1536 px, so very small text in large photos may be missed. Boxes were placed noticeably better at 1536 px or smaller than at 1600–1800 px in testing, and pixel coordinates placed them better than 0–1 fractions.
- JPEG and PNG only. **HEIC (the iPhone default) is not supported**, so convert or export as JPEG first. Limits: 10 MB per file and 50 megapixels.
- The photo's metadata is removed but not shown to the user (no exifr report yet).
- **Blur and pixelation are not guaranteed protection.** Large text or faces can sometimes still be recognised or reconstructed. Use blackout for anything sensitive. Browsers without canvas `filter` support (older Safari) get a coarse mosaic instead of a Gaussian blur.
- No authentication or rate limiting. Anyone who can reach the backend can use your OpenAI quota, so keep it on localhost.
- Photos are sent to OpenAI and fall under OpenAI's API data policies.
- Analysis takes about 10–30 seconds. The backend allows 50 s per attempt with one retry, and the browser gives up after 120 s.
- Tested end to end in Chrome only. Safari and Firefox are untested, and Safari's canvas size limits may break very large exports.
