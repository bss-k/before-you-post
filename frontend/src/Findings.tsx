import type { Risk } from '../../backend/src/schema.ts';

export const CATEGORY_LABEL: Record<Risk['category'], string> = {
  identity: 'Identity',
  location: 'Location',
  financial: 'Financial',
  credential: 'Credential',
  communication: 'Private communication',
  vehicle: 'Vehicle',
  face: 'Face',
  other: 'Other',
};

const SEVERITY = {
  high: { badge: 'bg-red-500/15 text-red-300 ring-red-500/40', box: 'border-red-500', fill: 'bg-red-500/25', chip: 'bg-red-500' },
  medium: { badge: 'bg-amber-500/15 text-amber-300 ring-amber-500/40', box: 'border-amber-400', fill: 'bg-amber-400/25', chip: 'bg-amber-400' },
  low: { badge: 'bg-sky-500/15 text-sky-300 ring-sky-500/40', box: 'border-sky-400', fill: 'bg-sky-400/25', chip: 'bg-sky-400' },
} as const;

interface SelectionProps {
  risks: Risk[];
  selected: Set<string>;
  active: string | null;
  onToggle: (id: string) => void;
  onActivate: (id: string | null) => void;
}

/** Boxes over the image. Rendered inside a wrapper that is exactly the image's displayed size, so percentages map 1:1. */
export function RiskOverlay({ risks, selected, active, onToggle, onActivate }: SelectionProps) {
  return risks.map((r, i) => {
    const [left, top, right, bottom] = r.bbox;
    const s = SEVERITY[r.severity];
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
        style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${(right - left) * 100}%`, height: `${(bottom - top) * 100}%` }}
        className={`absolute rounded-sm border-2 transition ${s.box} ${r.confidence === 'high' ? '' : 'border-dashed'} ${
          isSelected ? s.fill : 'bg-transparent opacity-60'
        } ${isActive ? 'z-10 opacity-100 shadow-[0_0_0_9999px_rgba(2,6,23,0.55)]' : ''}`}
      >
        <span className={`absolute -top-2.5 -left-2.5 grid size-5 place-items-center rounded-full text-[11px] font-bold text-slate-950 ${s.chip}`}>
          {i + 1}
        </span>
      </button>
    );
  });
}

export function FindingList({ risks, selected, active, onToggle, onActivate }: SelectionProps) {
  return (
    <ul className="space-y-2">
      {risks.map((r, i) => {
        const s = SEVERITY[r.severity];
        const isSelected = selected.has(r.id);
        return (
          <li key={r.id} onMouseEnter={() => onActivate(r.id)} onMouseLeave={() => onActivate(null)}>
            <label
              className={`flex cursor-pointer gap-3 rounded-xl p-3 ring-1 transition ${
                active === r.id ? 'bg-slate-800 ring-slate-500' : isSelected ? 'bg-slate-950/60 ring-slate-700' : 'ring-slate-800 opacity-70'
              }`}
            >
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => onToggle(r.id)}
                onFocus={() => onActivate(r.id)}
                onBlur={() => onActivate(null)}
                className="mt-1 accent-emerald-500"
                aria-label={`Redact finding ${i + 1}: ${r.title}`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-start gap-2">
                  <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold text-slate-950 ${s.chip}`}>
                    {i + 1}
                  </span>
                  <span className="font-medium leading-snug">{r.title}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                  <span className={`rounded-full px-2 py-0.5 font-medium ring-1 ${s.badge}`}>{r.severity} severity</span>
                  <span className="rounded-full px-2 py-0.5 text-slate-300 ring-1 ring-slate-700">{CATEGORY_LABEL[r.category]}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 ring-1 ${r.confidence === 'high' ? 'text-slate-300 ring-slate-700' : 'text-slate-400 ring-slate-600'}`}
                  >
                    {r.confidence === 'high' ? 'observed' : `uncertain · ${r.confidence} confidence`}
                  </span>
                </div>
                <p className="mt-2 text-sm text-slate-400">{r.description}</p>
                <p className="mt-1 text-xs text-slate-500">Recommended: {r.recommendation}</p>
              </div>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
