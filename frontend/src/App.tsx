import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react';
import type { AnalyzeResponse, Finding as Risk } from '../../backend/src/schema.ts';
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
  checking: 'bg-rule',
  connected: 'bg-ink',
  disconnected: 'bg-alert',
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
  const [draft, setDraft] = useState<Bbox | null>(null);
  // Ref, not state: pointer events can arrive before React re-renders, and a stale start point drops the region.
  const drawStart = useRef<[number, number] | null>(null);
  const [padding, setPadding] = useState(DEFAULT_PADDING);
  const [format, setFormat] = useState<'image/png' | 'image/jpeg'>('image/png');
  const sanitizedCanvas = useRef<HTMLCanvasElement>(null);
  const [saved, setSaved] = useState(false);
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
      // Pre-select high and medium; low-risk clues and unusually large boxes are listed for review instead.
      setSelected(new Set([...risks.filter((r) => r.severity !== 'low' && !r.largeArea), ...manual].map((r) => r.id)));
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
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  // Drag on the original image to add a manual redaction region.
  const canDraw = analysis.state === 'done';
  function pointAt(e: PointerEvent<HTMLDivElement>): [number, number] {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  }
  function dragBox(e: PointerEvent<HTMLDivElement>): Bbox | null {
    if (!drawStart.current) return null;
    const [x, y] = pointAt(e);
    const [sx, sy] = drawStart.current;
    return [Math.min(x, sx), Math.min(y, sy), Math.max(x, sx), Math.max(y, sy)];
  }
  function onDrawStart(e: PointerEvent<HTMLDivElement>) {
    if (!canDraw || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawStart.current = pointAt(e);
    setDraft(dragBox(e));
  }
  function onDrawMove(e: PointerEvent<HTMLDivElement>) {
    const box = dragBox(e);
    if (box) setDraft(box);
  }
  function onDrawEnd(e: PointerEvent<HTMLDivElement>) {
    const box = dragBox(e);
    drawStart.current = null;
    setDraft(null);
    if (!box || box[2] - box[0] <= 0.005 || box[3] - box[1] <= 0.005) return;
    const id = `manual_${Date.now()}`;
    setManual((m) => [...m, {
      id, category: 'other', title: `Your region ${m.length + 1}`, description: 'An area you marked by hand.', mayReveal: '', largeArea: false,
      severity: 'high', confidence: 'high', bbox: box, recommendation: 'Black out this area.',
    }]);
    setSelected((s) => new Set(s).add(id));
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

  const imageBox = image
    ? { aspectRatio: `${image.width} / ${image.height}`, width: `min(100%, calc(68vh * ${image.width / image.height}))` }
    : undefined;
  const btn = 'rounded-[8px] px-3.5 py-2 text-[14px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
  const btnPrimary = `${btn} bg-ink text-paper hover:bg-ink/80`;
  const btnQuiet = `${btn} text-ink hover:bg-lightbox`;
  const btnOutline = `${btn} border border-rule bg-paper hover:border-ink`;

  return (
    <div className="min-h-screen">
      <header className="border-b border-rule bg-paper">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between px-6">
          <p className="flex items-center gap-2.5 text-[18px] font-extrabold tracking-tight font-wide">
            <span aria-hidden className="h-3.5 w-6 rounded-[2px] bg-ink" />
            Before You Post
          </p>
          <p className="font-narrow flex items-center gap-2 text-[13px] text-graphite" role="status">
            <span className={`size-2 rounded-full ${STATUS_DOT[backend]}`} />
            <span className="sr-only sm:not-sr-only">{backend === 'connected' ? 'Backend connected' : backend === 'checking' ? 'Checking backend…' : 'Backend offline'}</span>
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

      {!image ? (
        <main className="mx-auto max-w-[1440px] px-6 pt-14 pb-16 sm:pt-20">
          <h1 className="max-w-[16ch] text-[clamp(2.25rem,5.5vw,4.25rem)] font-extrabold leading-[1.02] tracking-[-0.02em] font-wide">
            Your photo shows more than you think.
          </h1>
          <p className="mt-6 max-w-[58ch] text-[19px] leading-[1.55] text-graphite">
            Find the <Redacted delay={500}>address</Redacted> on a parcel, the <Redacted delay={800}>badge</Redacted> on a
            lanyard, the <Redacted delay={1100}>password</Redacted> on a sticky note, and black them out before you post.
          </p>

          <div
            {...dragProps}
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileInput.current?.click())}
            className={`mt-10 flex min-h-[28vh] cursor-pointer flex-col items-start justify-end gap-5 rounded-[12px] border-2 border-dashed p-8 transition-colors sm:p-10 ${
              dragging ? 'border-ink bg-marker/30' : 'border-rule bg-paper hover:border-graphite'
            }`}
          >
            <p className="text-[26px] font-bold leading-tight tracking-tight font-wide">
              {dragging ? 'Drop to open it' : 'Drop a photo here'}
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <span className={`${btnPrimary} px-5 py-2.5`}>Choose a photo</span>
              <span className="font-narrow text-[14px] text-graphite">
                JPEG or PNG, up to {MAX_FILE_BYTES / 1024 / 1024} MB. It stays in your browser until you choose to analyze it.
              </span>
            </div>
          </div>
          {loading && <p className="mt-4 text-[14px] text-graphite">Opening photo…</p>}
          {error && <p role="alert" className="mt-4 text-[14px] font-medium text-alert">{error}</p>}
        </main>
      ) : (
        <main className="mx-auto grid max-w-[1440px] items-start gap-6 px-6 py-6 lg:grid-cols-[minmax(0,1fr)_400px]">
          <section
            aria-label="Photo"
            {...dragProps}
            className={`min-w-0 rounded-[12px] border bg-paper p-5 transition-colors ${dragging ? 'border-ink' : 'border-rule'}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-5">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold">{image.file.name}</p>
                <p className="font-narrow text-[13px] tabular-nums text-graphite">
                  {image.width} × {image.height} px, {formatBytes(image.file.size)}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button onClick={() => fileInput.current?.click()} className={btnOutline}>Replace</button>
                <button onClick={removeImage} className={`${btnQuiet} hover:text-alert`}>Remove</button>
              </div>
            </div>

            <div className={`grid gap-5 ${canDraw ? 'xl:grid-cols-2' : ''}`}>
              <figure className="min-w-0">
                {canDraw && (
                  <figcaption className="flex items-baseline justify-between pb-2 text-[14px]">
                    <span className="font-semibold">Original</span>
                    <span className="font-narrow text-graphite">Drag to mark something the AI missed</span>
                  </figcaption>
                )}
                <div className="flex justify-center rounded-[8px] bg-lightbox">
                  {/* Wrapper has the image's exact displayed size (no letterboxing), so overlay percentages stay aligned on resize. */}
                  <div
                    className={`relative touch-none overflow-hidden ${canDraw ? 'cursor-crosshair' : ''}`}
                    style={imageBox}
                    onPointerDown={onDrawStart}
                    onPointerMove={onDrawMove}
                    onPointerUp={onDrawEnd}
                    onPointerCancel={() => { drawStart.current = null; setDraft(null); }}
                  >
                    <img src={image.url} alt="Original photo" className="block size-full select-none" draggable={false} />
                    <RiskOverlay risks={risks} selected={selected} active={active} onToggle={toggle} onActivate={setActive} />
                    {draft && (
                      <div
                        className="pointer-events-none absolute rounded-[3px] border-2 border-dashed border-marker bg-ink/40"
                        style={{ left: `${draft[0] * 100}%`, top: `${draft[1] * 100}%`, width: `${(draft[2] - draft[0]) * 100}%`, height: `${(draft[3] - draft[1]) * 100}%` }}
                      />
                    )}
                    {analysis.state === 'loading' && (
                      <div className="absolute inset-0 bg-ink/25">
                        <div className="absolute inset-x-0 h-0.5 animate-scan bg-marker shadow-[0_0_18px_4px_rgb(255_210_63/0.7)]" />
                        <p className="font-narrow absolute bottom-3 left-3 rounded-[6px] bg-ink px-2.5 py-1.5 text-[13px] text-paper">
                          Checking for private details…
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </figure>
              {canDraw && (
                <figure className="min-w-0">
                  <figcaption className="flex items-baseline justify-between pb-2 text-[14px]">
                    <span className="font-semibold">Sanitized</span>
                    <span className="font-narrow text-graphite">What you'll download</span>
                  </figcaption>
                  <div className="flex justify-center rounded-[8px] bg-lightbox">
                    <canvas ref={sanitizedCanvas} aria-label="Sanitized photo preview" className="block animate-draw" style={imageBox} />
                  </div>
                </figure>
              )}
            </div>

            {canDraw && (
              <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-3 border-t border-rule pt-5">
                <button onClick={() => setSelected(new Set(risks.map((r) => r.id)))} className={btnOutline}>Redact all</button>
                <button onClick={resetRedactions} className={btnQuiet}>Reset redactions</button>
                <label className="font-narrow ml-1 flex items-center gap-2 text-[13px] text-graphite">
                  Padding
                  <input
                    type="range" min={0} max={0.05} step={0.005} value={padding}
                    onChange={(e) => setPadding(Number(e.target.value))}
                    className="w-24 accent-ink"
                  />
                  <span className="w-9 tabular-nums text-ink">{(padding * 100).toFixed(1)}%</span>
                </label>
                <span className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as typeof format)}
                    aria-label="Export format"
                    className={`${btnOutline} pr-2`}
                  >
                    <option value="image/png">PNG</option>
                    <option value="image/jpeg">JPEG</option>
                  </select>
                  <button onClick={download} className={`${btnPrimary} flex-1 sm:min-w-52`}>
                    {saved ? 'Saved to downloads' : 'Download sanitized photo'}
                  </button>
                </span>
                <p className="font-narrow w-full text-[13px] text-graphite" aria-live="polite">
                  {redactBoxes.length === 0
                    ? 'Nothing is selected, so the download won’t hide anything. Original metadata is still removed.'
                    : `${redactBoxes.length} ${redactBoxes.length === 1 ? 'area is' : 'areas are'} blacked out in the downloaded pixels. Location, time and camera details from the original are removed.`}
                </p>
              </div>
            )}
          </section>

          <aside aria-label="Findings" className="flex flex-col gap-5 rounded-[12px] border border-rule bg-paper p-6 lg:sticky lg:top-6">
            <h2 className="text-[20px] font-bold tracking-tight font-wide">Findings</h2>

            {analysis.state === 'loading' ? (
              <div className="space-y-3" aria-live="polite">
                <p className="text-[15px]">Checking your photo. This usually takes 10 to 30 seconds.</p>
                {[0, 1, 2].map((i) => (
                  <div key={i} className="space-y-2 border-t border-rule pt-3">
                    <div className="h-4 w-2/3 animate-pulse rounded-[3px] bg-lightbox" />
                    <div className="h-3 w-full animate-pulse rounded-[3px] bg-lightbox" />
                  </div>
                ))}
              </div>
            ) : analysis.state === 'error' ? (
              <div role="alert" className="border-l-4 border-alert pl-3">
                <p className="text-[15px] font-semibold text-alert">Analysis didn’t finish</p>
                <p className="mt-1 text-[14px] leading-relaxed">{analysis.message}</p>
              </div>
            ) : analysis.state === 'idle' ? (
              <p className="text-[15px] leading-relaxed text-graphite">
                Nothing checked yet. Agree below and run the analysis to see what this photo gives away.
              </p>
            ) : risks.length === 0 ? (
              <div className="border-l-4 border-ink pl-3">
                <p className="text-[15px] font-semibold">No privacy risks found</p>
                <p className="mt-1 text-[14px] leading-relaxed text-graphite">
                  The AI didn’t spot anything, but it can miss things. Look over the photo yourself before posting.
                </p>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between gap-2 pb-3">
                  <p className="text-[14px]">
                    <strong className="tabular-nums">{risks.length}</strong> {risks.length === 1 ? 'finding' : 'findings'},{' '}
                    <strong className="tabular-nums">{selected.size}</strong> selected
                  </p>
                  <span className="flex">
                    <button
                      onClick={() => setSelected(new Set(risks.map((r) => r.id)))}
                      disabled={selected.size === risks.length}
                      className={`${btnQuiet} px-2 py-1 text-[13px]`}
                    >
                      Select all
                    </button>
                    <button onClick={() => setSelected(new Set())} disabled={selected.size === 0} className={`${btnQuiet} px-2 py-1 text-[13px]`}>
                      Deselect all
                    </button>
                  </span>
                </div>
                <div className="-mx-1 max-h-[52vh] overflow-y-auto px-1">
                  <FindingList risks={risks} selected={selected} active={active} onToggle={toggle} onActivate={setActive} />
                </div>
                <p className="font-narrow mt-3 text-[13px] leading-relaxed text-graphite">
                  Low-risk clues and very large boxes start unselected. Boxes are approximate and the list may be incomplete. Dashed boxes are uncertain.
                </p>
              </div>
            )}

            <div className="space-y-4 border-t border-rule pt-5">
              <label className="flex gap-3 text-[14px] leading-relaxed">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-1 size-4 shrink-0 accent-ink"
                />
                <span>
                  Send this photo to OpenAI, an external AI provider, for analysis. Location and camera details are removed
                  first, and this app doesn’t store the photo.
                </span>
              </label>
              <button
                onClick={analyze}
                disabled={!consent || analysis.state === 'loading'}
                className={`${btnPrimary} w-full py-3 text-[15px]`}
              >
                {analysis.state === 'loading' ? 'Analyzing…' : analysis.state === 'done' ? 'Analyze again' : 'Analyze photo'}
              </button>
              {error && <p role="alert" className="text-[14px] font-medium text-alert">{error}</p>}
            </div>
          </aside>
        </main>
      )}
    </div>
  );
}

/** A word that gets blacked out on load: the product's own action, shown once. */
function Redacted({ children, delay }: { children: string; delay: number }) {
  return (
    <span className="relative isolate inline-block px-1 text-ink animate-[ink-to-paper_1ms_linear_both]" style={{ animationDelay: `${delay + 600}ms` }}>
      <span aria-hidden className="absolute inset-0 -z-10 origin-left animate-redact rounded-[2px] bg-ink" style={{ animationDelay: `${delay}ms` }} />
      {children}
    </span>
  );
}
