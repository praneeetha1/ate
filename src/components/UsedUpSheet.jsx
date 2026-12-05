import { useState } from 'react'
import { useDialog } from '../hooks/useDialog'
import { usePantry } from '../context/PantryContext'
import { shoppingName } from '../utils/ingredients'
import Icon from './Icon'

const CHOICES = [
  { state: 'have', label: 'Still have' },
  { state: 'low',  label: 'Low' },
  { state: 'out',  label: 'Used up' },
]

/**
 * The fridge rows a cooked recipe drew on: things you'd said you have or are
 * low on, matched to the pantry entry that actually answered for them.
 *
 * Assumed staples are left out — you never told the app you had salt, so
 * there's nothing to correct — and so is anything made from parts ("ginger
 * garlic paste" from ginger + garlic), whose parts are what's in the fridge.
 */
export function usedFromPantry(recipe, evaluation) {
  const rows = []
  const seen = new Set()
  for (const n of evaluation?.needs || []) {
    if (n.status !== 'have' && n.status !== 'low') continue
    if (n.via === 'made' || !n.using || seen.has(n.using)) continue
    seen.add(n.using)
    const line = recipe?.ingredients?.[n.lines?.[0]]
    const name = n.using === n.id && line?.item ? shoppingName(line.item) || n.using : n.using
    rows.push({ id: n.using, name, state: n.status })
  }
  return rows
}

/**
 * "Used anything up?" — offered after you mark a meal cooked.
 *
 * Every row starts at what the fridge already says, so saving without
 * touching anything changes nothing. Only the rows you change are written.
 * This is the one place cooking updates the pantry, and it asks rather than
 * guesses: a recipe using "1 onion" says nothing about whether the bag is empty.
 */
export default function UsedUpSheet({ recipe, rows, onClose, onSaved }) {
  const { titleId, backdropProps, panelProps } = useDialog({ onClose })
  const { setPantryState } = usePantry()
  const [picked, setPicked] = useState(() => Object.fromEntries(rows.map(r => [r.id, r.state])))

  const changed = rows.filter(r => picked[r.id] !== r.state)

  function save() {
    for (const r of changed) setPantryState(r.id, picked[r.id])
    onSaved?.(changed.length)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-[650] bg-[rgba(60,35,15,0.55)] flex items-end sm:items-center justify-center" {...backdropProps}>
      <div className="bg-card border-3 border-ink rounded-t-2xl sm:rounded-2xl shadow-warm-xl w-full max-w-[520px] max-h-[90vh] flex flex-col" {...panelProps}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-ink">
          <div className="min-w-0">
            <h2 id={titleId} className="font-display text-[1.2rem] font-semibold text-ink">Used anything up?</h2>
            <p className="text-[0.85rem] text-muted truncate">{recipe.name}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 -mr-2 grid place-items-center rounded-full hover:bg-paper shrink-0">
            <Icon name="close" size={18} strokeWidth={2.6} />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-3">
          <p className="text-[0.8rem] text-muted mb-2">From your fridge. Change only what ran out or ran low.</p>
          <ul className="list-none border-2 border-ink rounded-xl overflow-hidden">
            {rows.map(r => (
              <li key={r.id} className="border-b border-warm-tan last:border-0 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[0.95rem] text-ink min-w-0">{r.name}</span>
                <div className="flex border-2 border-ink rounded-full overflow-hidden" role="group" aria-label={`How much ${r.name} is left`}>
                  {CHOICES.map(c => (
                    <button
                      key={c.state}
                      type="button"
                      aria-pressed={picked[r.id] === c.state}
                      onClick={() => setPicked(p => ({ ...p, [r.id]: c.state }))}
                      className={`min-h-[36px] px-2.5 text-[0.75rem] font-bold border-l-2 border-ink first:border-l-0 ${
                        picked[r.id] === c.state ? (c.state === 'out' ? 'bg-heart text-card' : 'bg-accent text-ink') : 'bg-card text-muted'
                      }`}
                    >{c.label}</button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex gap-3 px-5 py-3 border-t border-ink pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
          <button onClick={onClose} className="min-h-[48px] px-5 rounded-xl border-2 border-ink bg-card font-bold text-ink">Skip</button>
          <button
            onClick={save}
            className="flex-1 min-h-[48px] rounded-xl border-2.5 border-ink bg-accent text-ink font-display font-semibold text-[1rem] shadow-pop press"
          >{changed.length ? `Update ${changed.length} in fridge` : 'Nothing changed'}</button>
        </div>
      </div>
    </div>
  )
}
