import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react';
import type { AnalyzeResponse, Risk } from '../../backend/src/schema.ts';
import { FindingList, RiskOverlay } from './Findings.tsx';
import { MAX_FILE_BYTES, blobToDataUrl, disposeImage, formatBytes, loadImage, type LoadedImage } from './image.ts';
import { DEFAULT_PADDING, drawRedacted, exportCanvas, type Bbox } from './redact.ts';

type BackendStatus = 'checking' | 'connected' | 'disconnected';

type Analysis =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'done'; risks: Risk[] };

const STATUS_DOT: Record<BackendStatus, string> = {
  checking: 'bg-slate-500',
  connected: 'bg-emerald-400',
  disconnected: 'bg-red-500',
};

export default function App() {
  const [backend, setBackend] = useState<BackendStatus>('checking');
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const loadId = useRef(0);
  /** loadId of the image whose analysis is in flight; blocks duplicate requests from rapid clicks. */
  const inFlight = useRef<number | null>(null);
  const [consent, setConsent] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis>({ state: 'idle' });
  /** Finding ids chosen for redaction. The redaction engine reads this together with analysis.risks. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  /** Regions the user drew by hand, for anything the AI missed or boxed badly. */
  const [manual, setManual] = useState<Risk[]>([]);
  const [draft, setDraft] = useState<{ start: [number, number]; bbox: Bbox } | null>(null);
  const [padding, setPadding] = useState(DEFAULT_PADDING);
  const [format, setFormat] = useState<'image/png' | 'image/jpeg'>('image/png');
  const sanitizedCanvas = useRef<HTMLCanvasElement>(null);
  const risks = analysis.state === 'done' ? [...analysis.risks, ...manual] : [];
  const redactBoxes = risks.filter((r) => selected.has(r.id)).map((r) => r.bbox as Bbox);

  // Re-render the sanitized copy from the untouched original whenever the selection or padding changes.
  const redactKey = JSON.stringify(redactBoxes);
  useEffect(() => {
    if (image && sanitizedCanvas.current) drawRedacted(sanitizedCanvas.current, image.bitmap, redactBoxes, padding);
  }, [image, redactKey, padding, analysis.state]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  useEffect(() => {
    fetch('/api/health')
      .then((res) => setBackend(res.ok ? 'connected' : 'disconnected'))
      .catch(() => setBackend('disconnected'));
  }, []);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const id = ++loadId.current;
    setError('');
    setLoading(true);
    try {
      const next = await loadImage(file);
      if (id !== loadId.current) return disposeImage(next); // a newer upload won
      if (image) disposeImage(image);
      setImage(next);
      setAnalysis({ state: 'idle' });
      setManual([]);
      setConsent(false); // consent is per photo
    } catch (e) {
      if (id === loadId.current) setError((e as Error).message);
    } finally {
      if (id === loadId.current) setLoading(false);
      if (fileInput.current) fileInput.current.value = ''; // allow re-selecting the same file
    }
  }

  function removeImage() {
    loadId.current++;
    if (image) disposeImage(image);
    setImage(null);
    setError('');
    setAnalysis({ state: 'idle' });
    setManual([]);
    setConsent(false);
  }

  async function analyze() {
    const img = loadId.current;
    if (!image || !consent || inFlight.current === img) return;
    inFlight.current = img;
    const isCurrent = () => img === loadId.current; // drop results for an image that was replaced meanwhile
    setAnalysis({ state: 'loading' });
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image: await blobToDataUrl(image.processed) }),
        signal: AbortSignal.timeout(120_000), // backend worst case: 50 s x 2 attempts
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' ? data.error
          : res.status >= 500 ? 'The analysis server is unavailable. Make sure the backend is running, then try again.'
          : `Analysis failed (HTTP ${res.status}).`,
        );
      }
      if (!Array.isArray(data?.risks)) throw new Error('The server returned an unexpected response. Please try again.');
      if (!isCurrent()) return;
      const { risks } = data as AnalyzeResponse;
      setAnalysis({ state: 'done', risks });
      setSelected(new Set([...risks, ...manual].map((r) => r.id))); // default to redacting everything; users opt out
    } catch (e) {
      const err = e as Error;
      const message = err.name === 'TimeoutError' ? 'Analysis took too long and was cancelled. Please try again.'
        : err instanceof TypeError ? 'Could not reach the server. Check that the backend is running and try again.'
        : err.message;
      if (isCurrent()) setAnalysis({ state: 'error', message });
    } finally {
      if (inFlight.current === img) inFlight.current = null;
    }
  }

  function resetRedactions() {
    setSelected(new Set());
    setManual([]);
  }

  async function download() {
    if (!image || !sanitizedCanvas.current) return;
    const blob = await exportCanvas(sanitizedCanvas.current, format);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${image.file.name.replace(/\.[^.]+$/, '')}-sanitized.${format === 'image/png' ? 'png' : 'jpg'}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // Drag on the original image to add a manual redaction region.
  const canDraw = analysis.state === 'done';
  function pointAt(e: PointerEvent<HTMLDivElement>): [number, number] {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  }
  function onDrawStart(e: PointerEvent<HTMLDivElement>) {
    if (!canDraw || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pointAt(e);
    setDraft({ start: p, bbox: [p[0], p[1], p[0], p[1]] });
  }
  function onDrawMove(e: PointerEvent<HTMLDivElement>) {
    if (!draft) return;
    const [x, y] = pointAt(e);
    const [sx, sy] = draft.start;
    setDraft({ ...draft, bbox: [Math.min(x, sx), Math.min(y, sy), Math.max(x, sx), Math.max(y, sy)] });
  }
  function onDrawEnd() {
    if (draft && draft.bbox[2] - draft.bbox[0] > 0.005 && draft.bbox[3] - draft.bbox[1] > 0.005) {
      const id = `manual_${Date.now()}`;
      setManual((m) => [...m, {
        id, category: 'other', title: `Manual region ${m.length + 1}`, description: 'A region you marked by hand.',
        severity: 'high', confidence: 'high', bbox: draft.bbox, recommendation: 'Redact this region.',
      }]);
      setSelected((s) => new Set(s).add(id));
    }
    setDraft(null);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    handleFile(e.dataTransfer.files[0]);
  }

  const dragProps = {
    onDragOver: (e: DragEvent) => { e.preventDefault(); setDragging(true); },
    onDragLeave: () => setDragging(false),
    onDrop,
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-800">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Before You Post</h1>
            <p className="text-sm text-slate-400">Find and remove private details from your photos before sharing them.</p>
          </div>
          <p className="flex items-center gap-2 rounded-full bg-slate-900 px-3 py-1 text-xs text-slate-300 ring-1 ring-slate-800" role="status">
            <span className={`size-2 rounded-full ${STATUS_DOT[backend]}`} />
            Backend {backend}
          </p>
        </div>
      </header>

      <input
        ref={fileInput}
        type="file"
        accept="image/jpeg,image/png"
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />

      <main className="mx-auto grid max-w-7xl gap-6 px-6 py-8 lg:grid-cols-[1fr_360px]">
        <section aria-label="Image workspace" className="min-w-0">
          {image ? (
            <div {...dragProps} className={`rounded-2xl bg-slate-900 p-4 ring-1 ${dragging ? 'ring-emerald-400' : 'ring-slate-800'}`}>
              <div className="flex items-center justify-between gap-4 pb-4">
                <div className="min-w-0 text-sm">
                  <p className="truncate font-medium">{image.file.name}</p>
                  <p className="text-slate-400">
                    {image.width} × {image.height} · {formatBytes(image.file.size)}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    onClick={() => fileInput.current?.click()}
                    className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm hover:bg-slate-700"
                  >
                    Replace
                  </button>
                  <button
                    onClick={removeImage}
                    className="rounded-lg px-3 py-1.5 text-sm text-slate-400 hover:bg-slate-800 hover:text-red-300"
                  >
                    Remove
                  </button>
                </div>
              </div>
              <div className={`grid gap-4 ${canDraw ? 'xl:grid-cols-2' : ''}`}>
                <figure className="min-w-0">
                  {canDraw && <figcaption className="pb-2 text-xs font-medium uppercase tracking-wider text-slate-500">Before · drag to add a region</figcaption>}
                  <div className="flex justify-center rounded-xl bg-slate-950">
                    {/* Wrapper has the image's exact displayed size (no letterboxing), so overlay percentages stay aligned on resize. */}
                    <div
                      className={`relative overflow-hidden touch-none ${canDraw ? 'cursor-crosshair' : ''}`}
                      style={{ aspectRatio: `${image.width} / ${image.height}`, width: `min(100%, calc(70vh * ${image.width / image.height}))` }}
                      onPointerDown={onDrawStart}
                      onPointerMove={onDrawMove}
                      onPointerUp={onDrawEnd}
                      onPointerCancel={() => setDraft(null)}
                    >
                      <img src={image.url} alt="Original photo" className="block size-full select-none" draggable={false} />
                      <RiskOverlay risks={risks} selected={selected} active={active} onToggle={toggle} onActivate={setActive} />
                      {draft && (
                        <div
                          className="pointer-events-none absolute border-2 border-emerald-400 bg-emerald-400/20"
                          style={{ left: `${draft.bbox[0] * 100}%`, top: `${draft.bbox[1] * 100}%`, width: `${(draft.bbox[2] - draft.bbox[0]) * 100}%`, height: `${(draft.bbox[3] - draft.bbox[1]) * 100}%` }}
                        />
                      )}
                      {analysis.state === 'loading' && (
                        <div className="absolute inset-0 grid animate-pulse place-items-center bg-slate-950/50 text-sm font-medium">
                          Scanning for private details…
                        </div>
                      )}
                    </div>
                  </div>
                </figure>
                {canDraw && (
                  <figure className="min-w-0">
                    <figcaption className="pb-2 text-xs font-medium uppercase tracking-wider text-slate-500">After · sanitized</figcaption>
                    <div className="flex justify-center rounded-xl bg-slate-950">
                      <canvas
                        ref={sanitizedCanvas}
                        aria-label="Sanitized photo preview"
                        className="block"
                        style={{ aspectRatio: `${image.width} / ${image.height}`, width: `min(100%, calc(70vh * ${image.width / image.height}))` }}
                      />
                    </div>
                  </figure>
                )}
              </div>

              {canDraw && (
                <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-800 pt-4 text-sm">
                  <button onClick={() => setSelected(new Set(risks.map((r) => r.id)))} className="rounded-lg bg-slate-800 px-3 py-1.5 hover:bg-slate-700">
                    Redact all
                  </button>
                  <button onClick={resetRedactions} className="rounded-lg px-3 py-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200">
                    Reset redactions
                  </button>
                  <label className="flex items-center gap-2 text-slate-400">
                    Padding
                    <input
                      type="range" min={0} max={0.05} step={0.005} value={padding}
                      onChange={(e) => setPadding(Number(e.target.value))}
                      className="w-24 accent-emerald-500"
                    />
                    <span className="w-8 tabular-nums">{(padding * 100).toFixed(1)}%</span>
                  </label>
                  <span className="ml-auto flex items-center gap-2">
                    <select
                      value={format}
                      onChange={(e) => setFormat(e.target.value as typeof format)}
                      aria-label="Export format"
                      className="rounded-lg bg-slate-800 px-2 py-1.5"
                    >
                      <option value="image/png">PNG</option>
                      <option value="image/jpeg">JPEG</option>
                    </select>
                    <button onClick={download} className="rounded-lg bg-emerald-500 px-4 py-1.5 font-medium text-slate-950 hover:bg-emerald-400">
                      Download sanitized image
                    </button>
                  </span>
                  <p className="w-full text-xs text-slate-500">
                    Click a box or a finding to toggle it; drag on the Before image to add a region. AI boxes are approximate; dashed ones are uncertain.
                  </p>
                  <p className="w-full text-xs text-slate-500">
                    {redactBoxes.length === 0
                      ? 'Nothing is selected, so the download will not be redacted (original metadata is still removed).'
                      : `${redactBoxes.length} region${redactBoxes.length === 1 ? '' : 's'} blacked out in the exported pixels. The file is newly encoded with no original metadata.`}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div
              {...dragProps}
              role="button"
              tabIndex={0}
              onClick={() => fileInput.current?.click()}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileInput.current?.click())}
              className={`flex h-[60vh] min-h-72 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed text-center transition ${
                dragging ? 'border-emerald-400 bg-emerald-400/5' : 'border-slate-700 hover:border-slate-500 hover:bg-slate-900/60'
              }`}
            >
              <p className="text-lg font-medium">Drag and drop a photo here</p>
              <p className="text-sm text-slate-400">JPEG or PNG, up to {MAX_FILE_BYTES / 1024 / 1024} MB</p>
              <span className="mt-2 rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-950">Choose file</span>
            </div>
          )}
          {loading && <p className="mt-3 text-sm text-slate-400">Loading image…</p>}
          {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}
        </section>

        <aside aria-label="Privacy findings" className="flex flex-col gap-4 rounded-2xl bg-slate-900 p-5 ring-1 ring-slate-800">
          <h2 className="font-semibold">Privacy findings</h2>

          {!image ? (
            <p className="text-sm text-slate-400">Upload a photo to check it for private details.</p>
          ) : analysis.state === 'loading' ? (
            <div className="space-y-2" aria-live="polite">
              <p className="text-sm text-slate-300">Analyzing your photo… this usually takes 10–30 seconds.</p>
              {[0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-xl bg-slate-800/60" />)}
            </div>
          ) : analysis.state === 'error' ? (
            <div role="alert" className="rounded-xl bg-red-500/10 p-3 text-sm ring-1 ring-red-500/30">
              <p className="font-medium text-red-300">Analysis failed</p>
              <p className="mt-1 text-red-200/80">{analysis.message}</p>
            </div>
          ) : analysis.state === 'idle' ? (
            <p className="text-sm text-slate-400">Ready to analyze. Detected risks will appear here.</p>
          ) : risks.length === 0 ? (
            <div className="rounded-xl bg-slate-950/60 p-3 text-sm ring-1 ring-slate-800">
              <p className="font-medium text-slate-200">No privacy risks detected</p>
              <p className="mt-1 text-slate-400">That doesn't guarantee the photo is safe. Look it over yourself before posting.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-300">
                  <strong>{risks.length}</strong> finding{risks.length === 1 ? '' : 's'} · <strong>{selected.size}</strong> selected
                </span>
                <span className="flex gap-1">
                  <button
                    onClick={() => setSelected(new Set(risks.map((r) => r.id)))}
                    disabled={selected.size === risks.length}
                    className="rounded-md px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                  >
                    Select all
                  </button>
                  <button
                    onClick={() => setSelected(new Set())}
                    disabled={selected.size === 0}
                    className="rounded-md px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                  >
                    Deselect all
                  </button>
                </span>
              </div>
              <div className="-mr-2 max-h-[55vh] overflow-y-auto pr-2">
                <FindingList risks={risks} selected={selected} active={active} onToggle={toggle} onActivate={setActive} />
              </div>
            </>
          )}

          {analysis.state === 'done' && (
            <p className="text-xs text-slate-500">
              AI-detected boxes are approximate and findings may be incomplete. Review the photo yourself before posting.
            </p>
          )}

          <div className="mt-auto space-y-3">
            <label className="flex gap-3 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-1 accent-emerald-500"
              />
              <span>
                I agree to send this photo to an external AI provider (OpenAI) for analysis. Metadata is removed first and the
                photo is not stored by this app.
              </span>
            </label>
            {image && (
              <p className="text-xs text-slate-500">
                Prepared copy: {formatBytes(image.processed.size)} JPEG, metadata removed.
              </p>
            )}
            <button
              onClick={analyze}
              disabled={!image || !consent || analysis.state === 'loading'}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 font-medium text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {analysis.state === 'loading' ? 'Analyzing…' : analysis.state === 'done' ? 'Analyze again' : 'Analyze Image'}
            </button>
          </div>
        </aside>
      </main>
    </div>
  );
}
