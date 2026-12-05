import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { useMeals } from '../context/MealsContext'
import { usePantry } from '../context/PantryContext'
import { useToast } from '../context/ToastContext'
import { useDialog } from '../hooks/useDialog'
import { useStarterRecipes } from '../components/StarterRecipes'
import Icon from '../components/Icon'
import { keyFromText, keyToText, resolveRecipe } from '../utils/recipe'
import { planShopping, entriesFor } from '../utils/shoppingPlan'
import { recipeInShopping } from '../utils/shopping'
import {
  addDays, dayInSentence, dayName, isDay, lastPlannable, parseYmd, rangeLabel, shortDate, ymd,
} from '../utils/days'

/** Monday of the week a day falls in — for the calendar's column headings. */
export const weekStart = day => addDays(day, -((parseYmd(day).getDay() + 6) % 7))
/**
 * The default week: yesterday, today and five days ahead. A Monday-first
 * week left a Sunday with nothing to plan, and today buried under six days
 * that had passed; yesterday stays so last night's meal is one tap to log.
 */
export const thisWeek = today => addDays(today, -1)
const monthStart = day => `${day.slice(0, 7)}-01`
const addMonths = (first, n) => { const d = parseYmd(first); d.setMonth(d.getMonth() + n); return ymd(d) }

/**
 * Plan — what you're cooking this week, and what you've cooked.
 *
 * Week is the planning view: seven days, each with its meals, a tick to mark
 * one cooked, and "Shop for this week" to put what's missing on the list.
 * Month is the diary: a calendar with a dot per meal, and the day you tap
 * underneath. Both views are the same rows, so ticking in one shows in the other.
 */
export default function Plan({ onOpen }) {
  const { mealsEnabled, mealsReady, today, firstDay } = useMeals()
  const [view, setView] = useState('week')
  const [week, setWeek] = useState(null)       // null = the current week
  const [month, setMonth] = useState(null)     // null = the current month
  const [picked, setPicked] = useState(null)   // the day open under the calendar
  const todayRef = useRef(null)

  // Late in the week, today sits below a screenful of days that have passed.
  // Bring it into view when the current week opens, not on every change.
  const onThisWeek = view === 'week' && week === null
  useEffect(() => {
    if (onThisWeek && mealsReady) todayRef.current?.scrollIntoView?.({ block: 'center' })
  }, [onThisWeek, mealsReady])

  if (!mealsEnabled) {
    return (
      <div className="max-w-[720px] mx-auto pb-4">
        <PageHeading />
        <div className="text-center py-[40px] px-5">
          <p className="text-[0.85rem] text-muted italic">
            Sign in to plan the week ahead and keep a diary of what you&rsquo;ve cooked.
          </p>
          <Link
            to="/login?next=/plan"
            className="inline-flex items-center mt-4 min-h-[44px] px-5 rounded-xl border-2 border-ink bg-accent text-ink font-bold shadow-pop press"
          >Sign in</Link>
        </div>
      </div>
    )
  }

  const from = week ?? thisWeek(today)
  const first = month ?? monthStart(today)
  const last = lastPlannable(today)

  return (
    <div className="max-w-[720px] mx-auto pb-4">
      <PageHeading>
        <div className="flex border-2 border-ink rounded-full overflow-hidden bg-card" role="group" aria-label="View">
          {[['week', 'Week'], ['month', 'Month']].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setView(k)}
              aria-pressed={view === k}
              className={`min-h-[36px] px-3.5 text-[0.82rem] font-bold border-l-2 border-ink first:border-l-0 ${view === k ? 'bg-accent text-ink' : 'text-muted hover:bg-paper'}`}
            >{label}</button>
          ))}
        </div>
      </PageHeading>

      {!mealsReady ? (
        <p className="text-center py-10 text-[0.85rem] text-muted" role="status">Loading your plan…</p>
      ) : view === 'week' ? (
        <>
          <Stepper
            label={from === thisWeek(today) ? 'This week' : rangeLabel(from, addDays(from, 6))}
            sub={from === thisWeek(today) ? rangeLabel(from, addDays(from, 6)) : ''}
            onPrev={() => setWeek(addDays(from, -7))}
            onNext={() => setWeek(addDays(from, 7))}
            prevOff={addDays(from, -1) < firstDay}
            nextOff={addDays(from, 7) > last}
            onReset={from !== thisWeek(today) ? () => setWeek(null) : null}
            resetLabel="This week"
            unit="week"
          />
          <div className="px-4 flex flex-col gap-3">
            {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map(day => (
              <DayCard key={day} day={day} onOpen={onOpen} innerRef={day === today ? todayRef : undefined} />
            ))}
          </div>
          <ShopForWeek from={from} />
        </>
      ) : (
        <>
          <Stepper
            label={parseYmd(first).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            onPrev={() => setMonth(addMonths(first, -1))}
            onNext={() => setMonth(addMonths(first, 1))}
            prevOff={addDays(first, -1) < firstDay}
            nextOff={addMonths(first, 1) > last}
            onReset={first !== monthStart(today) ? () => { setMonth(null); setPicked(null) } : null}
            resetLabel="This month"
            unit="month"
          />
          <MonthGrid first={first} picked={picked ?? (first === monthStart(today) ? today : null)} onPick={setPicked} />
          <MonthSummary first={first} />
          {(() => {
            const day = picked && picked.startsWith(first.slice(0, 7)) ? picked
              : first === monthStart(today) ? today : null
            return day
              ? <div className="px-4 mt-3"><DayCard day={day} onOpen={onOpen} /></div>
              : <p className="px-5 mt-3 text-[0.82rem] text-muted">Tap a day to see or change its meals.</p>
          })()}
        </>
      )}
    </div>
  )
}

function PageHeading({ children }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-[18px] pb-3">
      <h1 className="font-display text-[1.3rem] font-semibold text-ink flex items-center gap-2">
        <Icon name="calendar" size={20} />Meal plan
      </h1>
      {children}
    </div>
  )
}

function Stepper({ label, sub, onPrev, onNext, prevOff, nextOff, onReset, resetLabel, unit }) {
  const arrow = 'w-11 h-11 grid place-items-center rounded-full border-2 border-ink bg-card shadow-pop press disabled:opacity-30 disabled:shadow-none'
  return (
    <div className="flex items-center justify-between gap-2 px-4 pb-3">
      <button type="button" onClick={onPrev} disabled={prevOff} aria-label={`Previous ${unit}`} className={arrow}>
        <Icon name="chevron" size={18} strokeWidth={2.6} className="rotate-90" />
      </button>
      <div className="text-center min-w-0" aria-live="polite">
        <div className="font-display text-[1.05rem] font-semibold text-ink truncate">{label}</div>
        {sub && <div className="text-[0.75rem] text-muted">{sub}</div>}
        {onReset && (
          <button type="button" onClick={onReset} className="text-[0.75rem] font-bold text-accent-dk underline underline-offset-2 min-h-[28px]">
            Back to {resetLabel.toLowerCase()}
          </button>
        )}
      </div>
      <button type="button" onClick={onNext} disabled={nextOff} aria-label={`Next ${unit}`} className={arrow}>
        <Icon name="chevron" size={18} strokeWidth={2.6} className="-rotate-90" />
      </button>
    </div>
  )
}

/**
 * One day: its meals, and a way to add one.
 *
 * What "add" means depends on the day. Today or later it plans a meal; on a
 * day that has passed it logs one you made, because planning yesterday is
 * meaningless and filling in the diary is what you're actually doing.
 */
function DayCard({ day, onOpen, innerRef }) {
  const { today, firstDay, mealsOn, planMeal, markCooked, setCooked, removeMeal } = useMeals()
  const { userRecipes } = useApp()
  const { showToast } = useToast()
  const [picking, setPicking] = useState(false)
  const [moving, setMoving] = useState(null)

  const meals = mealsOn(day)
  const past = day < today
  const canAdd = day >= firstDay && day <= lastPlannable(today)

  function add(key, recipe) {
    setPicking(false)
    if (past) { markCooked(key, recipe, day); return }
    if (planMeal(key, recipe.name, day) === 'added') showToast(`${recipe.name} planned for ${dayInSentence(day, today)}`, 'success')
  }

  function remove(m) {
    const undo = removeMeal(day, m.recipe_key)
    if (undo) showToast(`Removed ${m.recipe_name || 'meal'}`, 'info', { actions: [{ label: 'Undo', onClick: undo }] })
  }

  return (
    <section
      ref={innerRef}
      aria-label={`${dayName(day, today)}, ${shortDate(day)}`}
      className={`border-2 border-ink rounded-xl bg-card overflow-hidden ${day === today ? 'shadow-warm ring-2 ring-accent' : ''}`}
    >
      {/* A passed day with nothing on it is one quiet line, not a card. */}
      <div className={`flex items-center justify-between gap-2 px-3.5 ${past && !meals.length ? 'py-1' : 'py-2 border-b border-ink'} ${day === today ? 'bg-accent/40' : 'bg-paper'}`}>
        <h2 className="text-[0.9rem] font-bold text-ink">
          {dayName(day, today)}
          {['Today', 'Tomorrow', 'Yesterday'].includes(dayName(day, today)) && (
            <span className="font-normal text-muted"> · {shortDate(day)}</span>
          )}
        </h2>
        {canAdd && (
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-full border-2 border-ink bg-card text-[0.78rem] font-bold shadow-pop press"
          ><Icon name="plus" size={13} strokeWidth={3} />{past ? 'Log' : 'Add'}</button>
        )}
      </div>

      {meals.length === 0 ? (
        !past && <p className="px-3.5 py-2.5 text-[0.8rem] text-muted italic">Nothing planned.</p>
      ) : (
        <ul className="list-none">
          {meals.map(m => {
            const key = keyFromText(m.recipe_key)
            const recipe = resolveRecipe(key, userRecipes)
            const name = recipe?.name || m.recipe_name || 'Untitled recipe'
            const future = day > today
            return (
              <li key={m.recipe_key} className="flex items-center gap-2 px-2 py-1.5 border-b border-warm-tan last:border-0">
                <button
                  type="button"
                  onClick={() => (m.cooked ? setCooked(day, m.recipe_key, false) : markCooked(key, recipe ?? { name }, day))}
                  disabled={future}
                  aria-pressed={m.cooked}
                  aria-label={future ? `${name}: you can tick it off on the day` : m.cooked ? `${name} cooked — mark not cooked` : `Mark ${name} cooked`}
                  title={future ? 'Tick it off on the day' : m.cooked ? 'Cooked' : 'Mark cooked'}
                  className={`shrink-0 w-11 h-11 grid place-items-center rounded-full disabled:opacity-35`}
                >
                  <span className={`w-6 h-6 grid place-items-center rounded-full border-2 border-ink ${m.cooked ? 'bg-ok text-card' : 'bg-card'}`}>
                    {m.cooked && <Icon name="check" size={14} strokeWidth={3.2} />}
                  </span>
                </button>
                <div className="flex-1 min-w-0">
                  {recipe ? (
                    <button type="button" onClick={() => onOpen(key)} className="block max-w-full text-left text-[0.92rem] font-semibold text-ink truncate hover:underline">
                      {name}
                    </button>
                  ) : (
                    <span className="block text-[0.92rem] text-ink truncate">{name}</span>
                  )}
                  <span className="block text-[0.72rem] text-muted">
                    {!recipe ? 'Recipe deleted' : m.cooked ? 'Cooked' : past ? 'Planned · not cooked' : 'Planned'}
                  </span>
                </div>
                <button type="button" onClick={() => setMoving(m)} aria-label={`Move ${name} to another day`} title="Move"
                  className="shrink-0 w-10 h-10 grid place-items-center rounded-full text-muted hover:text-ink hover:bg-paper">
                  <Icon name="calendar" size={17} />
                </button>
                <button type="button" onClick={() => remove(m)} aria-label={`Remove ${name} from ${dayInSentence(day, today)}`} title="Remove"
                  className="shrink-0 w-10 h-10 grid place-items-center rounded-full text-muted hover:text-heart hover:bg-paper">
                  <Icon name="close" size={15} strokeWidth={2.6} />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {picking && <RecipePicker day={day} taken={new Set(meals.map(m => m.recipe_key))} onPick={add} onClose={() => setPicking(false)} />}
      {moving && <MoveSheet meal={moving} name={resolveRecipe(keyFromText(moving.recipe_key), userRecipes)?.name || moving.recipe_name} onClose={() => setMoving(null)} />}
    </section>
  )
}

/** The bottom-sheet frame every dialog on this page shares. */
function Sheet({ title, subtitle, onClose, children, footer }) {
  const { titleId, backdropProps, panelProps } = useDialog({ onClose })
  return (
    <div className="fixed inset-0 z-[600] bg-[rgba(60,35,15,0.55)] flex items-end sm:items-center justify-center" {...backdropProps}>
      <div className="bg-card border-3 border-ink rounded-t-2xl sm:rounded-2xl shadow-warm-xl w-full max-w-[520px] max-h-[88vh] flex flex-col" {...panelProps}>
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-ink">
          <div className="min-w-0">
            <h2 id={titleId} className="font-display text-[1.2rem] font-semibold text-ink">{title}</h2>
            {subtitle && <p className="text-[0.85rem] text-muted truncate">{subtitle}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 -mr-2 grid place-items-center rounded-full hover:bg-paper shrink-0">
            <Icon name="close" size={18} strokeWidth={2.6} />
          </button>
        </div>
        {children}
        {footer}
      </div>
    </div>
  )
}

/**
 * Choose a recipe for a day: saved ones first, then your own, then the rest.
 * A recipe already on that day is shown but can't be picked twice.
 */
function RecipePicker({ day, taken, onPick, onClose }) {
  const { userRecipes, favorites } = useApp()
  const { catalog } = useStarterRecipes()
  const { today } = useMeals()
  const [q, setQ] = useState('')

  const all = useMemo(() => {
    const list = [
      ...userRecipes.map(r => ({ key: 'u_' + r.id, r, mine: true })),
      ...catalog.map(({ r, i }) => ({ key: i, r, mine: false })),
    ].map(x => ({ ...x, saved: favorites.has(x.key) }))
    const rank = x => (x.saved ? 0 : x.mine ? 1 : 2)
    return list.sort((a, b) => rank(a) - rank(b) || a.r.name.localeCompare(b.r.name))
  }, [userRecipes, catalog, favorites])

  const needle = q.trim().toLowerCase()
  const shown = needle ? all.filter(x => x.r.name.toLowerCase().includes(needle)) : all
  const past = day < today

  return (
    <Sheet title={past ? 'What did you make?' : 'What’s cooking?'} subtitle={`${dayName(day, today)} · ${shortDate(day)}`} onClose={onClose}>
      <div className="px-5 pt-3">
        <input
          autoFocus
          type="search"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Search recipes…"
          aria-label="Search recipes"
          className="w-full min-h-[44px] border-2 border-ink rounded-xl px-3 bg-paper text-ink outline-none focus:border-accent-dk"
        />
      </div>
      <ul className="list-none overflow-y-auto px-5 py-3 flex flex-col gap-1.5">
        {shown.length === 0 && (
          <li className="text-[0.85rem] text-muted text-center py-6">
            {all.length === 0 ? 'No recipes yet. Add one from Home first.' : `No recipe called “${q.trim()}”.`}
          </li>
        )}
        {shown.map(x => {
          const on = taken.has(keyToText(x.key))
          return (
            <li key={x.key}>
              <button
                type="button"
                disabled={on}
                onClick={() => onPick(x.key, x.r)}
                className="w-full min-h-[48px] flex items-center justify-between gap-2 px-3 rounded-xl border-2 border-ink bg-card text-left hover:bg-paper disabled:opacity-50"
              >
                <span className="text-[0.92rem] font-semibold text-ink truncate">{x.r.name}</span>
                <span className="shrink-0 text-[0.7rem] font-bold text-muted">
                  {on ? 'Already on this day' : x.saved ? <Icon name="heart" size={14} filled className="text-heart" label="Saved" /> : x.mine ? 'Mine' : ''}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </Sheet>
  )
}

/**
 * Move a meal to another day. A cooked meal can only move to a day that has
 * happened, and a plan only to today or later — the date box enforces both,
 * and so does the context, for a browser whose date box doesn't.
 */
function MoveSheet({ meal, name, onClose }) {
  const { today, firstDay, moveMeal } = useMeals()
  const { showToast } = useToast()
  const [to, setTo] = useState(meal.day)
  const [error, setError] = useState('')
  const min = meal.cooked ? firstDay : today
  const max = meal.cooked ? today : lastPlannable(today)

  function submit(e) {
    e.preventDefault()
    if (!isDay(to)) { setError('Pick a date.'); return }
    if (to === meal.day) { onClose(); return }
    if (to < min || to > max) {
      setError(meal.cooked ? 'A cooked meal can only move to a day that has happened.' : 'A plan can only move to today or later.')
      return
    }
    if (moveMeal(meal.day, meal.recipe_key, to)) {
      showToast(`Moved to ${dayInSentence(to, today)}`, 'info', { actions: [{ label: 'Undo', onClick: () => moveMeal(to, meal.recipe_key, meal.day) }] })
      onClose()
    }
  }

  return (
    <Sheet title="Move to another day" subtitle={name} onClose={onClose}>
      <form onSubmit={submit} noValidate className="px-5 py-4 flex flex-col gap-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
        <input
          type="date"
          value={to}
          min={min}
          max={max}
          onChange={e => { setTo(e.target.value); setError('') }}
          aria-label="New date"
          className="min-h-[48px] border-2 border-ink rounded-xl px-3 bg-paper text-ink"
        />
        {error && <p role="alert" className="text-[0.8rem] text-heart">{error}</p>}
        <button type="submit" className="min-h-[48px] rounded-xl border-2.5 border-ink bg-accent font-display font-semibold text-[1rem] shadow-pop press">Move</button>
      </form>
    </Sheet>
  )
}

/**
 * The month as a calendar: a filled dot per meal cooked, a hollow one per meal
 * still planned. Days outside what the diary holds can't be opened.
 */
function MonthGrid({ first, picked, onPick }) {
  const { today, firstDay, meals } = useMeals()
  const last = lastPlannable(today)
  const lead = (parseYmd(first).getDay() + 6) % 7
  const days = []
  for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d)

  const byDay = useMemo(() => {
    const m = new Map()
    for (const x of meals) {
      const c = m.get(x.day) || { cooked: 0, planned: 0 }
      x.cooked ? c.cooked++ : c.planned++
      m.set(x.day, c)
    }
    return m
  }, [meals])

  const weekdays = Array.from({ length: 7 }, (_, i) =>
    parseYmd(addDays(weekStart(today), i)).toLocaleDateString(undefined, { weekday: 'narrow' }))

  return (
    <div className="px-4">
      <div className="grid grid-cols-7 gap-1 mb-1" aria-hidden="true">
        {weekdays.map((w, i) => <span key={i} className="text-center text-[0.7rem] font-bold text-muted">{w}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: lead }, (_, i) => <span key={`pad${i}`} />)}
        {days.map(day => {
          const c = byDay.get(day) || { cooked: 0, planned: 0 }
          const off = day < firstDay || day > last
          const dots = [...Array(Math.min(c.cooked, 3)).fill('cooked'), ...Array(Math.min(c.planned, 3 - Math.min(c.cooked, 3))).fill('planned')]
          return (
            <button
              key={day}
              type="button"
              disabled={off}
              onClick={() => onPick(day)}
              aria-pressed={picked === day}
              aria-label={`${shortDate(day)}${day === today ? ', today' : ''}${c.cooked ? `, ${c.cooked} cooked` : ''}${c.planned ? `, ${c.planned} planned` : ''}`}
              className={`aspect-square min-h-[40px] flex flex-col items-center justify-center gap-0.5 rounded-lg border-2 text-[0.85rem] tabular-nums disabled:opacity-30 ${
                picked === day ? 'border-ink bg-accent font-bold' : day === today ? 'border-ink bg-card font-bold' : 'border-transparent bg-card hover:border-ink/40'
              }`}
            >
              <span>{parseYmd(day).getDate()}</span>
              <span className="flex gap-[3px] h-[6px]" aria-hidden="true">
                {dots.map((k, i) => (
                  <span key={i} className={`w-[6px] h-[6px] rounded-circle border border-ink ${k === 'cooked' ? 'bg-ok' : 'bg-transparent'}`} />
                ))}
              </span>
            </button>
          )
        })}
      </div>
      <p className="flex items-center gap-3 mt-2 text-[0.72rem] text-muted" aria-hidden="true">
        <span className="flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-circle border border-ink bg-ok" />cooked</span>
        <span className="flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-circle border border-ink" />planned</span>
      </p>
    </div>
  )
}

/** A line about the month: how much you cooked, and what you kept coming back to. */
function MonthSummary({ first }) {
  const { meals, today } = useMeals()
  const { userRecipes } = useApp()
  const prefix = first.slice(0, 7)
  const cooked = meals.filter(m => m.cooked && m.day.startsWith(prefix))
  if (first > today) return null

  const counts = new Map()
  for (const m of cooked) counts.set(m.recipe_key, (counts.get(m.recipe_key) || 0) + 1)
  const [topKey, topN] = [...counts].sort((a, b) => b[1] - a[1])[0] || []
  const topName = topKey && (resolveRecipe(keyFromText(topKey), userRecipes)?.name || cooked.find(m => m.recipe_key === topKey)?.recipe_name)

  return (
    <p className="px-5 mt-3 text-[0.82rem] text-muted">
      {cooked.length === 0
        ? 'Nothing in the diary for this month yet.'
        : <>
            <span className="font-bold text-ink">{cooked.length} meal{cooked.length === 1 ? '' : 's'}</span> cooked
            {topN > 1 && <> · most made: <span className="font-bold text-ink">{topName}</span> ({topN}×)</>}
          </>}
    </p>
  )
}

/**
 * Put what the rest of this week's plan is missing on the shopping list.
 *
 * Only meals still to come (today on) and not yet cooked, each recipe once
 * however many days it's on, and never one already on the list — re-adding it
 * here would replace the servings you picked in the recipe. Uses the same plan
 * as the recipe's own button, so the fridge decides what's missing.
 */
function ShopForWeek({ from }) {
  const { meals, today } = useMeals()
  const { userRecipes, shoppingItems, setRecipeShopping } = useApp()
  const { evaluate, pantryReady } = usePantry()
  const { showToast } = useToast()
  const navigate = useNavigate()

  const to = addDays(from, 6)
  if (to < today) return null

  const keys = [...new Set(meals
    .filter(m => !m.cooked && m.day >= today && m.day >= from && m.day <= to)
    .map(m => m.recipe_key))]
  const recipes = keys
    .map(k => ({ key: keyFromText(k), recipe: resolveRecipe(keyFromText(k), userRecipes) }))
    .filter(x => x.recipe && !x.recipe.hidden)
  const fresh = recipes.filter(x => !recipeInShopping(shoppingItems, x.key))
  const onList = recipes.length - fresh.length

  function shop() {
    const undos = []
    let added = 0
    for (const { key, recipe } of fresh) {
      const plan = planShopping(recipe, 1, evaluate(recipe), shoppingItems, key)
      const entries = entriesFor(recipe, plan.rows, 1)
      if (!entries.length) continue
      undos.push(setRecipeShopping(key, recipe, entries, 1))
      added += entries.length
    }
    if (!added) { showToast('You have everything for these meals', 'info'); return }
    showToast(`Added ${added} item${added === 1 ? '' : 's'} to your shopping list`, 'success', { actions: [
      { label: 'View', onClick: () => navigate('/shopping') },
      { label: 'Undo', onClick: () => undos.reverse().forEach(u => u()) },
    ] })
  }

  return (
    <div className="px-4 mt-4">
      <button
        type="button"
        onClick={shop}
        disabled={!fresh.length || !pantryReady}
        className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border-2.5 border-ink bg-accent text-ink font-display font-semibold text-[1rem] shadow-pop press disabled:opacity-45 disabled:shadow-none"
      ><Icon name="cart" size={18} />Shop for this week</button>
      <p className="text-[0.75rem] text-muted mt-1.5 text-center">
        {!recipes.length ? 'Plan some meals and this adds what you’re missing for them.'
          : !pantryReady ? 'Checking your fridge…'
          : !fresh.length ? 'Everything planned is already on your shopping list.'
          : `Adds what you’re missing for ${fresh.length} recipe${fresh.length === 1 ? '' : 's'}, one batch each${onList ? ` · ${onList} already on your list` : ''}.`}
      </p>
    </div>
  )
}
