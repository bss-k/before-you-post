import type { Finding as Risk } from '../../backend/src/schema.ts';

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
  onToggle: (id: string) => void;
  onActivate: (id: string | null) => void;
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

/** Boxes over the image. Rendered inside a wrapper that is exactly the image's displayed size, so percentages map 1:1. */
export function RiskOverlay({ risks, selected, active, onToggle, onActivate }: SelectionProps) {
  return risks.map((r, i) => {
    const [left, top, right, bottom] = r.bbox;
    const isSelected = selected.has(r.id);
    const isActive = active === r.id;
    return (
      <button
        key={r.id}
        type="button"
        aria-label={`Finding ${i + 1}: ${r.title} (${isSelected ? 'selected' : 'not selected'} for redaction)`}
        aria-pressed={isSelected}
        onClick={() => onToggle(r.id)}
        onPointerDown={(e) => e.stopPropagation()} // clicking a box toggles it instead of starting a manual region
        onMouseEnter={() => onActivate(r.id)}
        onMouseLeave={() => onActivate(null)}
        onFocus={() => onActivate(r.id)}
        onBlur={() => onActivate(null)}
        style={{
          left: `${left * 100}%`, top: `${top * 100}%`, width: `${(right - left) * 100}%`, height: `${(bottom - top) * 100}%`,
          animationDelay: `${i * 70}ms`,
        }}
        className={`redact-fill absolute animate-draw rounded-[3px] border-2 border-marker outline-none transition-[box-shadow,border-width] ${
          r.confidence === 'high' ? '' : 'border-dashed'
        } ${isActive ? 'z-10 border-[3px] shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]' : ''}`}
      >
        <Marker n={i + 1} className="absolute -top-2.5 -left-2.5 shadow-[0_0_0_2px_rgb(0_0_0/0.85)]" />
      </button>
    );
  });
}

export function FindingList({ risks, selected, active, onToggle, onActivate }: SelectionProps) {
  return (
    <ul className="divide-y divide-rule border-y border-rule">
      {risks.map((r, i) => {
        const isSelected = selected.has(r.id);
        return (
          <li key={r.id} onMouseEnter={() => onActivate(r.id)} onMouseLeave={() => onActivate(null)}>
            <label
              className={`flex cursor-pointer gap-3 px-1 py-4 transition-colors ${active === r.id ? 'bg-marker/25' : ''} ${
                isSelected ? '' : 'text-graphite'
              }`}
            >
              <input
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
                  <span className={`text-[15px] font-semibold leading-snug ${isSelected ? '' : 'line-through decoration-graphite/60'}`}>
                    {r.title}
                  </span>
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
              </div>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
