import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useDialog } from '../hooks/useDialog'
import { useMeals } from '../context/MealsContext'
import { useToast } from '../context/ToastContext'
import { keyToText } from '../utils/recipe'
import { addDays, dayInSentence, dayName, isDay, lastPlannable, parseYmd, shortDate } from '../utils/days'
import Icon from './Icon'

/**
 * Put a recipe on a day, from the recipe itself.
 *
 * The next seven days are one tap each, and tapping a day that already has it
 * takes it off again — so the chips always show the truth and double as the
 * undo. Anything further out goes through the device's own date picker.
 * "I cooked this today" lives here too, for logging a meal you never planned.
 */
export default function PlanSheet({ recipe, recipeKey, onClose }) {
  const { titleId, backdropProps, panelProps } = useDialog({ onClose })
  const { today, meals, planMeal, removeMeal, markCooked } = useMeals()
  const { showToast } = useToast()
  const navigate = useNavigate()
  const [other, setOther] = useState('')
  const [error, setError] = useState('')

  const key = keyToText(recipeKey)
  const rowOn = day => meals.find(m => m.day === day && m.recipe_key === key)
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i))
  // Planned days past the chip row, so a plan three weeks out is still visible here.
  const later = meals.filter(m => m.recipe_key === key && !m.cooked && m.day > week[6]).map(m => m.day).sort()
  const cookedToday = !!rowOn(today)?.cooked

  const view = { label: 'View plan', onClick: () => { onClose(); navigate('/plan') } }

  function toggle(day) {
    const row = rowOn(day)
    if (row?.cooked) return
    if (row) {
      const undo = removeMeal(day, recipeKey)
      if (undo) showToast(`Taken off ${dayInSentence(day, today)}`, 'info', { actions: [{ label: 'Undo', onClick: undo }] })
      return
    }
    if (planMeal(recipeKey, recipe.name, day) === 'added') {
      showToast(`Planned for ${dayInSentence(day, today)}`, 'success', { actions: [view] })
    }
  }

  function addOther(e) {
    e.preventDefault()
    if (!isDay(other)) { setError('Pick a date first.'); return }
    if (other < today) { setError('That day has passed. To log a meal you made, use “I cooked this today” or the diary.'); return }
    if (other > lastPlannable(today)) { setError('You can plan up to a year ahead.'); return }
    setError('')
    const outcome = planMeal(recipeKey, recipe.name, other)
    if (outcome === 'exists') { setError(`Already planned for ${shortDate(other)}.`); return }
    if (outcome === 'added') {
      setOther('')
      showToast(`Planned for ${shortDate(other)}`, 'success', { actions: [view] })
    }
  }

  return (
    <div className="fixed inset-0 z-[600] bg-[rgba(60,35,15,0.55)] flex items-end sm:items-center justify-center" {...backdropProps}>
      <div className="bg-card border-3 border-ink rounded-t-2xl sm:rounded-2xl shadow-warm-xl w-full max-w-[520px] max-h-[90vh] flex flex-col" {...panelProps}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-ink">
          <div className="min-w-0">
            <h2 id={titleId} className="font-display text-[1.2rem] font-semibold text-ink">Plan a day</h2>
            <p className="text-[0.85rem] text-muted truncate">{recipe.name}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 -mr-2 grid place-items-center rounded-full hover:bg-paper shrink-0">
            <Icon name="close" size={18} strokeWidth={2.6} />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 flex flex-col gap-5">
          <section aria-labelledby="plan-week-heading">
            <h3 id="plan-week-heading" className="text-[0.8rem] font-bold uppercase tracking-[0.06em] text-ink mb-1">Cook it on</h3>
            <p className="text-[0.78rem] text-muted mb-2">Tap a day to plan it. Tap it again to take it off.</p>
            <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
              {week.map(day => {
                const row = rowOn(day)
                const d = parseYmd(day)
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggle(day)}
                    disabled={!!row?.cooked}
                    aria-pressed={!!row}
                    aria-label={`${dayName(day, today)}, ${shortDate(day)}${row?.cooked ? ', cooked' : row ? ', planned' : ''}`}
                    className={`min-h-[56px] rounded-xl border-2 border-ink flex flex-col items-center justify-center leading-tight transition-colors disabled:opacity-60 ${
                      row ? 'bg-accent text-ink shadow-pop' : 'bg-card text-ink hover:bg-paper'
                    }`}
                  >
                    <span className="text-[0.68rem] font-bold uppercase">
                      {day === today ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' })}
                    </span>
                    <span className="text-[1rem] font-bold tabular-nums">{d.getDate()}</span>
                    {row && <Icon name="check" size={12} strokeWidth={3} />}
                  </button>
                )
              })}
            </div>
          </section>

          <section aria-labelledby="plan-other-heading">
            <h3 id="plan-other-heading" className="text-[0.8rem] font-bold uppercase tracking-[0.06em] text-ink mb-2">Another day</h3>
            <form onSubmit={addOther} noValidate className="flex gap-2">
              <input
                type="date"
                value={other}
                min={today}
                max={lastPlannable(today)}
                onChange={e => { setOther(e.target.value); setError('') }}
                aria-label="Date to plan"
                className="flex-1 min-w-0 min-h-[44px] border-2 border-ink rounded-xl px-3 bg-paper text-ink"
              />
              <button type="submit" className="min-h-[44px] px-4 rounded-xl border-2 border-ink bg-accent font-bold shadow-pop press">Plan</button>
            </form>
            {error && <p role="alert" className="text-[0.78rem] text-heart mt-1.5">{error}</p>}
            {later.length > 0 && (
              <p className="text-[0.78rem] text-muted mt-2">Also planned for {later.map(shortDate).join(', ')}</p>
            )}
          </section>

          <section aria-labelledby="plan-cooked-heading" className="border-t border-dashed border-ink pt-4">
            <h3 id="plan-cooked-heading" className="text-[0.8rem] font-bold uppercase tracking-[0.06em] text-ink mb-2">Already made it?</h3>
            <button
              type="button"
              disabled={cookedToday}
              onClick={() => { if (markCooked(recipeKey, recipe) === 'added') onClose() }}
              className="w-full min-h-[48px] rounded-xl border-2 border-ink bg-card font-bold text-ink shadow-pop press disabled:opacity-60 disabled:shadow-none inline-flex items-center justify-center gap-2"
            >
              <Icon name="check" size={16} strokeWidth={3} />
              {cookedToday ? 'In your diary for today' : 'I cooked this today'}
            </button>
          </section>
        </div>
      </div>
    </div>
  )
}
