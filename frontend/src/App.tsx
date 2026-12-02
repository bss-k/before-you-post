import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { moveBox, resizeBox, sameBox, type Handle } from './boxes.ts';
import type { AnalyzeResponse, Finding as Risk } from '../../backend/src/schema.ts';
import { FindingList, RiskOverlay, isManual } from './Findings.tsx';
import { MAX_FILE_BYTES, blobToDataUrl, disposeImage, formatBytes, loadImage, type LoadedImage } from './image.ts';
import {
  DEFAULT_PADDING, DEFAULT_STRENGTH, METHODS, METHOD_IDS, drawRedacted, exportCanvas,
  type Bbox, type RedactionMethod, type Strength,
} from './redact.ts';

type BackendStatus = 'checking' | 'connected' | 'disconnected';

/** Everything box editing can change, so one undo step can restore it. */
interface Snapshot { edits: Record<string, Bbox>; manual: Risk[]; dismissed: Set<string>; selected: Set<string> }

/** In-progress pointer gesture on the image. Coordinates are normalized to the displayed image, never screen pixels. */
type Gesture =
  | { kind: 'draw'; start: [number, number]; screen: [number, number]; dragging: boolean }
  | { kind: 'edit'; id: string; handle: Handle | 'move'; start: [number, number]; screen: [number, number]; dragging: boolean; box: Bbox; before: Snapshot; moved: boolean };

/** Pointer travel (CSS px) before a press counts as a drag rather than a click. */
const DRAG_THRESHOLD = 5;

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
  const gesture = useRef<Gesture | null>(null);
  /** User-adjusted boxes by finding id. The AI's (or first-drawn) box stays untouched, so Reset box can restore it. */
  const [edits, setEdits] = useState<Record<string, Bbox>>({});
  /** AI findings the user marked as wrong; hidden and never redacted. */
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  /** The box being edited (handles shown). */
  const [focus, setFocus] = useState<string | null>(null);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [padding, setPadding] = useState(DEFAULT_PADDING);
  const [format, setFormat] = useState<'image/png' | 'image/jpeg'>('image/png');
  const sanitizedCanvas = useRef<HTMLCanvasElement>(null);
  const [saved, setSaved] = useState(false);
  const risks = (analysis.state === 'done' ? [...analysis.risks, ...manual] : [])
    .filter((r) => !dismissed.has(r.id))
    .map((r) => (edits[r.id] ? { ...r, bbox: edits[r.id] } : r));
  const edited = new Set(Object.keys(edits));
  const [defaultMethod, setDefaultMethod] = useState<RedactionMethod>('blackout');
  /** Per-finding method choices. Cleared whenever findings change, since ids are reused across analyses. */
  const [methodOverrides, setMethodOverrides] = useState<Record<string, RedactionMethod>>({});
  const [strength, setStrength] = useState<Strength>(DEFAULT_STRENGTH);
  // High-risk findings stay opaque unless the user changes that finding on purpose.
  const methodFor = (r: Risk): RedactionMethod => methodOverrides[r.id] ?? (r.severity === 'high' ? 'blackout' : defaultMethod);
  const redactions = risks.filter((r) => selected.has(r.id)).map((r) => ({ bbox: r.bbox as Bbox, method: methodFor(r) }));
  const weakOnHighRisk = risks.filter((r) => selected.has(r.id) && r.severity === 'high' && !METHODS[methodFor(r)].opaque).length;
  const usesMethod = (m: RedactionMethod) => redactions.some((x) => x.method === m);

  // Re-render the sanitized copy from the untouched original whenever any redaction setting changes.
  const redactKey = JSON.stringify([redactions, padding, strength]);
  useEffect(() => {
    if (image && sanitizedCanvas.current) drawRedacted(sanitizedCanvas.current, image.bitmap, redactions, padding, strength);
  }, [image, redactKey, analysis.state]);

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
      clearEditing();
      setMethodOverrides({});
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
    clearEditing();
    setConsent(false);
  }

  function clearEditing() {
    setManual([]);
    setEdits({});
    setDismissed(new Set());
    setFocus(null);
    setHistory([]);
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
      // AI ids are reused across analyses, so per-finding choices and box edits only survive for the user's own regions.
      setMethodOverrides((o) => Object.fromEntries(Object.entries(o).filter(([id]) => isManual(id))));
      setEdits((e) => Object.fromEntries(Object.entries(e).filter(([id]) => isManual(id))));
      setDismissed(new Set());
      setFocus(null);
      setHistory([]);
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
    checkpoint();
    setSelected(new Set());
    setManual([]);
    setEdits({});
    setDismissed(new Set());
    setMethodOverrides({});
    setFocus(null);
  }

  // ---- undo ----
  const snapshot = (): Snapshot => ({ edits, manual, dismissed, selected });
  const checkpoint = (snap = snapshot()) => setHistory((h) => [...h.slice(-49), snap]);
  function undo() {
    const last = history.at(-1);
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    setEdits(last.edits);
    setManual(last.manual);
    setDismissed(last.dismissed);
    setSelected(last.selected);
  }
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !(e.target as HTMLElement).closest('input, textarea, select')) {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- box editing (no AI request: everything below only changes local state) ----
  function setBox(id: string, box: Bbox) {
    setEdits((e) => ({ ...e, [id]: box }));
  }
  function resetBox(id: string) {
    checkpoint();
    setEdits(({ [id]: _, ...rest }) => rest);
  }
  function removeFinding(id: string) {
    checkpoint();
    if (isManual(id)) setManual((m) => m.filter((r) => r.id !== id));
    else setDismissed((d) => new Set(d).add(id));
    setSelected((s) => { const next = new Set(s); next.delete(id); return next; });
    if (focus === id) setFocus(null);
  }
  /** Select a finding's box. Never moves the page: at most the findings list scrolls inside its own box. */
  function focusFinding(id: string) {
    setFocus(id);
    const row = document.getElementById(`row-${id}`), list = row?.closest<HTMLElement>('[data-findings-scroll]');
    if (!row || !list) return;
    const r = row.getBoundingClientRect(), l = list.getBoundingClientRect();
    if (r.top < l.top) list.scrollTop -= l.top - r.top;
    else if (r.bottom > l.bottom) list.scrollTop += Math.min(r.bottom - l.bottom, r.top - l.top);
  }
  /** Explicit navigation to a finding's details: the only place that may scroll the page. */
  function viewDetails(id: string) {
    focusFinding(id);
    document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function onBoxKey(id: string, e: KeyboardEvent<HTMLButtonElement>) {
    const step = e.shiftKey ? 0.05 : 0.005;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    const r = risks.find((x) => x.id === id);
    if (d && r) {
      e.preventDefault();
      checkpoint();
      setBox(id, moveBox(r.bbox as Bbox, d[0], d[1]));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeFinding(id);
    } else if (e.key === 'Escape') setFocus(null);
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

  // One pointer handler on the image wrapper: drag a box to move it, a handle to resize it, or empty space to draw a region.
  // Mouse, pen and touch all arrive as pointer events. Coordinates are fractions of the displayed image (the wrapper),
  // so they hold at any window size or image resolution.
  const canDraw = analysis.state === 'done';
  function pointAt(e: PointerEvent<HTMLDivElement>): [number, number] {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  }
  function drawBox(g: Gesture & { kind: 'draw' }, [x, y]: [number, number]): Bbox {
    const [sx, sy] = g.start;
    return [Math.min(x, sx), Math.min(y, sy), Math.max(x, sx), Math.max(y, sy)];
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!canDraw || e.button !== 0) return;
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>('[data-box]')?.dataset.box;
    const r = id ? risks.find((x) => x.id === id) : undefined;
    e.currentTarget.setPointerCapture(e.pointerId); // keep receiving moves even if the pointer leaves the box or image
    e.preventDefault(); // no native image drag, text selection or focus scroll while editing
    const at = { start: pointAt(e), screen: [e.clientX, e.clientY] as [number, number], dragging: false };
    if (r) {
      const handle = (target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined) ?? 'move';
      gesture.current = { kind: 'edit', id: r.id, handle, ...at, box: r.bbox as Bbox, before: snapshot(), moved: false };
      focusFinding(r.id);
      (target.closest('[data-box]') as HTMLElement).focus({ preventScroll: true });
    } else {
      gesture.current = { kind: 'draw', ...at };
    }
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g) return;
    // Below the threshold it's still a click: small jitter must not nudge a box or start a region.
    if (!g.dragging && Math.hypot(e.clientX - g.screen[0], e.clientY - g.screen[1]) < DRAG_THRESHOLD) return;
    g.dragging = true;
    const p = pointAt(e);
    if (g.kind === 'draw') return setDraft(drawBox(g, p));
    const dx = p[0] - g.start[0], dy = p[1] - g.start[1];
    const next = g.handle === 'move' ? moveBox(g.box, dx, dy) : resizeBox(g.box, g.handle, dx, dy);
    if (!sameBox(next, g.box)) g.moved = true;
    setBox(g.id, next);
  }
  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (g.kind === 'edit') {
      if (g.moved) checkpoint(g.before);
      return;
    }
    setDraft(null);
    if (!g.dragging) return setFocus(null); // click on empty space: deselect
    const box = drawBox(g, pointAt(e));
    if (box[2] - box[0] <= 0.005 || box[3] - box[1] <= 0.005) return; // too thin to be meant
    checkpoint();
    const id = `manual_${Date.now()}`;
    setManual((m) => [...m, {
      id, category: 'other', title: `Your region ${m.length + 1}`, description: 'An area you marked by hand.', mayReveal: '', largeArea: false,
      severity: 'high', confidence: 'high', bbox: box, recommendation: 'Black out this area.',
    }]);
    setSelected((s) => new Set(s).add(id));
    setFocus(id);
  }
  function onPointerCancel() {
    const g = gesture.current;
    gesture.current = null;
    setDraft(null);
    if (g?.kind === 'edit' && g.moved) setBox(g.id, g.box); // interrupted (e.g. a system gesture): put the box back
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
                    <span className="font-narrow text-graphite">Drag a box to move it, or drag empty space to add a region</span>
                  </figcaption>
                )}
                <div className="flex justify-center rounded-[8px] bg-lightbox">
                  {/* Wrapper has the image's exact displayed size (no letterboxing), so overlay percentages stay aligned on resize. */}
                  <div
                    // Touch: vertical swipes over the photo still scroll the page; boxes themselves are touch-none so they drag.
                    className={`relative touch-pan-y touch-pinch-zoom select-none overflow-hidden ${canDraw ? 'cursor-crosshair' : ''}`}
                    style={imageBox}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={onPointerCancel}
                  >
                    <img src={image.url} alt="Original photo" className="block size-full select-none" draggable={false} />
                    <RiskOverlay
                      risks={risks} selected={selected} active={active} focus={focus} edited={edited}
                      onToggle={toggle} onActivate={setActive} onFocus={focusFinding} onKey={onBoxKey} onDetails={viewDetails}
                    />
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
                <button onClick={undo} disabled={history.length === 0} className={btnQuiet} title="Undo (Ctrl+Z / ⌘Z)">Undo</button>
                <label className="font-narrow ml-1 flex items-center gap-2 text-[13px] text-graphite">
                  Padding
                  <input
                    type="range" min={0} max={0.05} step={0.005} value={padding}
                    onChange={(e) => setPadding(Number(e.target.value))}
                    className="w-24 accent-ink"
                  />
                  <span className="w-9 tabular-nums text-ink">{(padding * 100).toFixed(1)}%</span>
                </label>

                <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2">
                  <div role="radiogroup" aria-label="Default redaction method" className="flex rounded-[8px] border border-rule p-0.5">
                    {METHOD_IDS.map((m) => (
                      <button
                        key={m}
                        role="radio"
                        aria-checked={defaultMethod === m}
                        onClick={() => setDefaultMethod(m)}
                        className={`rounded-[6px] px-3 py-1.5 text-[14px] transition-colors ${defaultMethod === m ? 'bg-ink text-paper' : 'hover:bg-lightbox'}`}
                      >
                        {METHODS[m].label}
                      </button>
                    ))}
                  </div>
                  {(['blur', 'pixelate'] as const).filter(usesMethod).map((m) => (
                    <label key={m} className="font-narrow flex items-center gap-2 text-[13px] text-graphite">
                      {m === 'blur' ? 'Blur strength' : 'Pixel size'}
                      <input
                        type="range" min={1} max={10} step={1} value={strength[m]}
                        onChange={(e) => setStrength((s) => ({ ...s, [m]: Number(e.target.value) }))}
                        className="w-24 accent-ink"
                      />
                      <span className="w-5 tabular-nums text-ink">{strength[m]}</span>
                    </label>
                  ))}
                  <p className="font-narrow w-full text-[13px] text-graphite">
                    Default method for findings you haven’t changed. High-risk findings stay blacked out unless you change them one by one.
                  </p>
                </div>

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
                  {redactions.length === 0
                    ? 'Nothing is selected, so the download won’t hide anything. Original metadata is still removed.'
                    : `${redactions.length} ${redactions.length === 1 ? 'area is' : 'areas are'} redacted in the downloaded pixels. Location, time and camera details from the original are removed.`}
                  {(usesMethod('blur') || usesMethod('pixelate')) &&
                    ' Blur and pixelation hide detail but can’t guarantee it can’t be recovered; use Blackout for anything sensitive.'}
                </p>
                {weakOnHighRisk > 0 && (
                  <p role="alert" className="w-full border-l-4 border-alert pl-3 text-[14px]">
                    <span className="font-semibold text-alert">
                      {weakOnHighRisk} high-risk {weakOnHighRisk === 1 ? 'finding uses' : 'findings use'} blur or pixelation.
                    </span>{' '}
                    Text and faces can sometimes be recovered from these. Blackout is recommended.
                  </p>
                )}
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
            ) : risks.length === 0 && dismissed.size === 0 ? (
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
                <div data-findings-scroll className="-mx-1 max-h-[52vh] overflow-y-auto px-1">
                  <FindingList
                    risks={risks} selected={selected} active={active} focus={focus} edited={edited}
                    onToggle={toggle} onActivate={setActive} onFocus={focusFinding}
                    methodFor={methodFor} onMethod={(id, m) => setMethodOverrides((o) => ({ ...o, [id]: m }))}
                    onResetBox={resetBox} onRemove={removeFinding}
                    onRename={(id, title) => setManual((m) => m.map((r) => (r.id === id ? { ...r, title } : r)))}
                  />
                </div>
                {dismissed.size > 0 && (
                  <p className="font-narrow mt-3 text-[13px] text-graphite">
                    {dismissed.size} dismissed {dismissed.size === 1 ? 'finding is' : 'findings are'} hidden and won’t be redacted.{' '}
                    <button
                      onClick={() => { checkpoint(); setDismissed(new Set()); }}
                      className="text-ink underline decoration-rule underline-offset-2 hover:decoration-ink"
                    >
                      Restore
                    </button>
                  </p>
                )}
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
