import type { Finding as Risk } from '../../backend/src/schema.ts';
import { Fragment, type KeyboardEvent } from 'react';
import { HANDLES, HANDLE_CURSOR } from './boxes.ts';
import { METHODS, METHOD_IDS, type RedactionMethod } from './redact.ts';

export const CATEGORY_LABEL: Record<Risk['category'], string> = {
  identity: 'Identity',
  contact: 'Contact details',
  financial: 'Financial',
  credential: 'Credential',
  vehicle: 'Vehicle',
  affiliation: 'Affiliation',
  location: 'Location clue',
  activity: 'Activity or event',
  screen: 'Screen',
  document: 'Document',
  reflection: 'Reflection',
  face: 'Face',
  distinctive_feature: 'Distinctive feature',
  other: 'Other',
};

const SEVERITY_LEVEL = { low: 1, medium: 2, high: 3 } as const;

interface SelectionProps {
  risks: Risk[];
  selected: Set<string>;
  active: string | null;
  /** The box being edited: its handles are shown and its row is highlighted. */
  focus: string | null;
  /** Ids whose box differs from where it started (AI result or first drawing). */
  edited: Set<string>;
  onToggle: (id: string) => void;
  onActivate: (id: string | null) => void;
  onFocus: (id: string) => void;
}

/** Evidence-marker tag: the number that ties a box on the photo to its row in the list. */
function Marker({ n, className = '' }: { n: number; className?: string }) {
  return (
    <span className={`grid h-5 min-w-5 place-items-center rounded-[4px] bg-marker px-1 text-[12px] font-bold tabular-nums text-ink ${className}`}>
      {n}
    </span>
  );
}

/** Severity as quantity (1–3 bars) so it never relies on colour alone. */
function SeverityMeter({ severity }: { severity: Risk['severity'] }) {
  const level = SEVERITY_LEVEL[severity];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="flex gap-0.5" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span
            key={i}
            className={`h-2.5 w-1.5 rounded-[1px] ${i > level ? 'bg-rule' : severity === 'high' ? 'bg-alert' : 'bg-ink'}`}
          />
        ))}
      </span>
      <span className={severity === 'high' ? 'font-semibold text-alert' : 'text-ink'}>
        {severity[0].toUpperCase() + severity.slice(1)} risk
      </span>
    </span>
  );
}

/**
 * Boxes over the image. Rendered inside a wrapper that is exactly the image's displayed size, so percentages map 1:1.
 * Dragging is handled by the wrapper (see App): boxes and handles only tag themselves with data-box / data-handle.
 */
export function RiskOverlay({ risks, selected, active, focus, edited, onActivate, onFocus, onKey, onDetails }: SelectionProps & {
  onKey: (id: string, e: KeyboardEvent<HTMLButtonElement>) => void;
  /** Scroll the page to the finding's row; offered as a separate button so selecting a box never navigates. */
  onDetails: (id: string) => void;
}) {
  return risks.map((r, i) => {
    const [left, top, right, bottom] = r.bbox;
    const isSelected = selected.has(r.id);
    const isFocus = focus === r.id;
    const isEdited = edited.has(r.id);
    return (
      <Fragment key={r.id}>
      <button
        type="button"
        data-box={r.id}
        aria-label={`Finding ${i + 1}: ${r.title} (${isSelected ? 'selected' : 'not selected'} for redaction${isEdited ? ', box adjusted' : ''}). Drag to move, arrow keys to nudge.`}
        aria-pressed={isSelected}
        // Pointer presses are handled by the image's drag handler; only keyboard activation (detail 0) selects here,
        // so a click that ends a drag or resize does nothing extra.
        onClick={(e) => { if (e.detail === 0) onFocus(r.id); }}
        onKeyDown={(e) => onKey(r.id, e)}
        onMouseEnter={() => onActivate(r.id)}
        onMouseLeave={() => onActivate(null)}
        onFocus={() => { onActivate(r.id); onFocus(r.id); }}
        onBlur={() => onActivate(null)}
        style={{
          left: `${left * 100}%`, top: `${top * 100}%`, width: `${(right - left) * 100}%`, height: `${(bottom - top) * 100}%`,
          animationDelay: `${i * 70}ms`,
        }}
        className={`redact-fill absolute animate-draw cursor-move touch-none rounded-[3px] border-2 outline-none transition-[box-shadow,border-width] ${
          isSelected ? 'border-marker' : 'border-marker/60'
        } ${r.confidence === 'high' || isEdited ? '' : 'border-dashed'} ${
          isFocus ? 'z-20 border-[3px] shadow-[0_0_0_1px_rgb(0_0_0/0.9)]' : active === r.id ? 'z-10 shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]' : ''
        }`}
      >
        {/* While editing, lift the tag clear of the top-left handle. */}
        <span className={`absolute flex rounded-[4px] shadow-[0_0_0_2px_rgb(0_0_0/0.85)] ${isFocus ? '-top-8 left-3' : '-top-2.5 -left-2.5'}`}>
          <Marker n={i + 1} />
          {isEdited && <span className="rounded-r-[4px] bg-paper px-1 text-[11px] font-semibold leading-5 text-ink">Edited</span>}
        </span>
        {isFocus && HANDLES.map((h) => (
          <span
            key={h}
            data-handle={h}
            aria-hidden
            className={`absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center ${HANDLE_CURSOR[h]}`}
            style={{ left: h.includes('w') ? '0%' : h.includes('e') ? '100%' : '50%', top: h.includes('n') ? '0%' : h.includes('s') ? '100%' : '50%' }}
          >
            <span className="pointer-events-none size-2.5 rounded-[2px] border-[1.5px] border-ink bg-marker" />
          </span>
        ))}
      </button>
      {isFocus && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()} // not a box press: don't start a drag or a new region
          onClick={() => onDetails(r.id)}
          style={{ left: `${left * 100}%`, ...(bottom > 0.9 ? { bottom: `${(1 - top) * 100}%` } : { top: `${bottom * 100}%` }) }}
          className="font-narrow absolute z-30 m-1.5 rounded-[5px] bg-ink px-2 py-1 text-[12px] font-medium text-paper shadow-[0_0_0_1px_rgb(255_255_255/0.6)] hover:bg-ink/80"
        >
          View details
        </button>
      )}
      </Fragment>
    );
  });
}

interface ListProps extends SelectionProps {
  methodFor: (r: Risk) => RedactionMethod;
  onMethod: (id: string, method: RedactionMethod) => void;
  onResetBox: (id: string) => void;
  /** Dismisses an AI finding, or deletes a region the user drew. */
  onRemove: (id: string) => void;
  onRename: (id: string, title: string) => void;
}

export const isManual = (id: string) => id.startsWith('manual_');

export function FindingList({
  risks, selected, active, focus, edited, onToggle, onActivate, onFocus, methodFor, onMethod, onResetBox, onRemove, onRename,
}: ListProps) {
  return (
    <ul className="divide-y divide-rule border-y border-rule">
      {risks.map((r, i) => {
        const isSelected = selected.has(r.id);
        const manual = isManual(r.id);
        return (
          <li
            key={r.id}
            id={`row-${r.id}`}
            onMouseEnter={() => onActivate(r.id)}
            onMouseLeave={() => onActivate(null)}
            // Clicking anywhere on the row (except its controls) picks the box on the photo for editing.
            onClick={(e) => { if (!(e.target as HTMLElement).closest('input, button, label, select')) onFocus(r.id); }}
            className={`scroll-mt-4 border-l-4 transition-colors ${focus === r.id ? 'border-ink' : 'border-transparent'}`}
          >
            <div
              className={`flex gap-3 px-2 py-4 transition-colors ${active === r.id ? 'bg-marker/25' : ''} ${
                isSelected ? '' : 'text-graphite'
              }`}
            >
              <input
                id={`finding-${r.id}`}
                type="checkbox"
                checked={isSelected}
                onChange={() => onToggle(r.id)}
                onFocus={() => onActivate(r.id)}
                onBlur={() => onActivate(null)}
                className="mt-0.5 size-4 shrink-0 accent-ink"
                aria-label={`Redact finding ${i + 1}: ${r.title}`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-start gap-2">
                  <Marker n={i + 1} className="mt-px shrink-0" />
                  {manual ? (
                    <input
                      value={r.title}
                      onChange={(e) => onRename(r.id, e.target.value)}
                      aria-label={`Label for finding ${i + 1}`}
                      maxLength={60}
                      className="-my-0.5 min-w-0 flex-1 rounded-[4px] border border-rule px-1.5 py-0.5 text-[15px] font-semibold focus:border-ink focus:outline-none"
                    />
                  ) : (
                    <label
                      htmlFor={`finding-${r.id}`}
                      className={`cursor-pointer text-[15px] font-semibold leading-snug ${isSelected ? '' : 'line-through decoration-graphite/60'}`}
                    >
                      {r.title}
                    </label>
                  )}
                </div>
                <div className="font-narrow mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                  <SeverityMeter severity={r.severity} />
                  <span className="text-graphite">{CATEGORY_LABEL[r.category]}</span>
                  <span className={r.confidence === 'high' ? 'text-graphite' : 'rounded-[3px] border border-dashed border-graphite px-1.5 text-ink'}>
                    {r.confidence === 'high' ? 'Clearly visible' : `Uncertain, ${r.confidence} confidence`}
                  </span>
                  {r.largeArea && (
                    <span className="rounded-[3px] bg-marker/40 px-1.5 text-ink">Large area, check before redacting</span>
                  )}
                </div>
                <p className="mt-2 text-[14px] leading-relaxed text-graphite">{r.description}</p>
                {r.mayReveal && (
                  <p className="mt-1 text-[14px] leading-relaxed text-graphite">
                    <span className="font-semibold text-ink">Could reveal: </span>
                    {r.mayReveal}
                  </p>
                )}
                <p className="mt-1.5 text-[14px] leading-relaxed">
                  <span className="font-semibold">Fix: </span>
                  {r.recommendation}
                </p>
                {isSelected && <MethodPicker risk={r} n={i + 1} method={methodFor(r)} onChange={(m) => onMethod(r.id, m)} />}
                <div className="font-narrow mt-2 flex flex-wrap gap-x-3 text-[13px]">
                  <button type="button" onClick={() => onFocus(r.id)} className="underline decoration-rule underline-offset-2 hover:decoration-ink">
                    Adjust box
                  </button>
                  {edited.has(r.id) && (
                    <button type="button" onClick={() => onResetBox(r.id)} className="underline decoration-rule underline-offset-2 hover:decoration-ink">
                      Reset box
                    </button>
                  )}
                  <button type="button" onClick={() => onRemove(r.id)} className="text-alert underline decoration-alert/40 underline-offset-2 hover:decoration-alert">
                    {manual ? 'Delete region' : 'Dismiss finding'}
                  </button>
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function MethodPicker({ risk, n, method, onChange }: { risk: Risk; n: number; method: RedactionMethod; onChange: (m: RedactionMethod) => void }) {
  const weak = risk.severity === 'high' && !METHODS[method].opaque;
  return (
    <div className="mt-3">
      <div role="radiogroup" aria-label={`Redaction method for finding ${n}`} className="inline-flex rounded-[7px] border border-rule p-0.5 text-[13px]">
        {METHOD_IDS.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={method === m}
            onClick={() => onChange(m)}
            className={`rounded-[5px] px-2.5 py-1 transition-colors ${method === m ? 'bg-ink text-paper' : 'text-ink hover:bg-lightbox'}`}
          >
            {METHODS[m].label}
          </button>
        ))}
      </div>
      {weak && (
        <p className="mt-1.5 text-[13px] font-medium text-alert">
          High risk: {METHODS[method].label.toLowerCase()} may not fully hide this. Blackout is recommended.
        </p>
      )}
    </div>
  );
}
