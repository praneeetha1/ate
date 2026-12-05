import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from './AuthContext'
import { useToast } from './ToastContext'
import { describeError } from '../utils/errors'
import { keyToText } from '../utils/recipe'
import { addDays, dayInSentence, isDay, lastPlannable, todayYmd } from '../utils/days'
import { usePantry } from './PantryContext'
import UsedUpSheet, { usedFromPantry } from '../components/UsedUpSheet'

/**
 * The meal plan and the cooking diary — one table, `meals` (migration 015).
 *
 * A row is a recipe on a day. Not cooked yet, it's a plan; ticked off, it's a
 * diary entry. Moving between the two is flipping one boolean, which is why
 * they aren't two features.
 *
 * Signed-in only, like the pantry, and for the same reason: a plan is
 * something you want on your phone and your laptop, and a local slice would
 * need the whole guest→account merge and offline queue (rough.md, "Every new
 * data type costs more than a table").
 *
 * Every write is optimistic and rolled back if the server refuses it, so a
 * failed save never leaves the screen claiming something the database doesn't.
 */
const MealsContext = createContext(null)

/**
 * How far back the diary reaches. Loading everything would eventually hit
 * PostgREST's 1,000-row cap and silently drop the newest rows, so the window
 * is fixed and the calendar doesn't page past it.
 */
// ponytail: fixed one-year window, fetch per visible month if the diary needs to reach further back
export const HISTORY_DAYS = 365

const NOOP = () => {}
const ABSENT = {
  meals: [], mealsReady: false, mealsEnabled: false, today: todayYmd(),
  firstDay: todayYmd(),
  planMeal: NOOP, logCooked: NOOP, markCooked: NOOP, setCooked: NOOP, moveMeal: NOOP, removeMeal: NOOP,
  mealsOn: () => [], cookHistory: () => ({ count: 0, last: null }), plannedFor: () => [],
}

const same = (a, day, key) => a.day === day && a.recipe_key === key

/**
 * Today's date, kept current.
 *
 * Computed once it would go stale if the app sat open past midnight — and a
 * phone PWA does exactly that — after which "today" points at yesterday and
 * ticking off breakfast is refused as a future meal. Rechecked whenever the
 * app comes back to the foreground, and once a minute while it's visible.
 */
function useToday() {
  const [today, setToday] = useState(todayYmd)
  useEffect(() => {
    const check = () => setToday(todayYmd())
    const id = setInterval(check, 60_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [])
  return today
}

export function MealsProvider({ children }) {
  const { user } = useAuth()
  const { showError, showToast } = useToast()
  const { evaluate, pantryEnabled } = usePantry()
  const uid = user?.id ?? null
  const today = useToday()
  // The recipe and fridge rows the "used anything up?" sheet is open for.
  const [usedUp, setUsedUp] = useState(null)

  const [meals, setMeals] = useState([])
  const [ready, setReady] = useState(false)
  // Writes read the latest rows, not the ones a handler closed over.
  const mealsRef = useRef(meals)
  const commit = useCallback(updater => {
    setMeals(prev => {
      const next = updater(prev)
      mealsRef.current = next
      return next
    })
  }, [])

  // Fixed at sign-in, not moved at midnight: the window only has to be wide
  // enough, and a moving start would refetch for nothing.
  const [firstDay, setFirstDay] = useState(() => addDays(todayYmd(), -HISTORY_DAYS))

  useEffect(() => {
    mealsRef.current = []
    setMeals([])
    setReady(false)
    if (!uid) return

    let cancelled = false
    const from = addDays(todayYmd(), -HISTORY_DAYS)
    setFirstDay(from)
    Promise.resolve(
      supabase.from('meals').select('day, recipe_key, recipe_name, cooked').eq('user_id', uid).gte('day', from),
    )
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) throw error
        mealsRef.current = data || []
        setMeals(data || [])
        setReady(true)
      })
      .catch(err => {
        if (cancelled) return
        console.error('Could not load meals:', err)
        showError(describeError(err, 'Could not load your meal plan.'))
        setReady(true)
      })
    return () => { cancelled = true }
  }, [uid, showError])

  /**
   * Apply a change locally, write it, and put the old rows back if the write
   * fails. `write` returns the supabase promise; `undo` rows are what to
   * restore. Resolves true when the server accepted it.
   */
  const write = useCallback((apply, request, fallback) => {
    const before = mealsRef.current
    commit(apply)
    return Promise.resolve(request())
      .then(({ error }) => { if (error) throw error; return true })
      .catch(err => {
        console.error('Meal write failed:', err)
        commit(() => before)
        showError(describeError(err, fallback))
        return false
      })
  }, [commit, showError])

  const upsertRow = row => supabase.from('meals').upsert(
    { user_id: uid, ...row },
    { onConflict: 'user_id,day,recipe_key' },
  )

  /**
   * Why a meal can't go on that day, or '' if it can. Shared by every write so
   * no screen can slip a meal past the rules another screen enforces.
   */
  const refuse = (day, cooked) => {
    if (!uid) return 'Sign in to plan meals.'
    if (!isDay(day)) return 'That isn’t a date.'
    if (day < firstDay) return 'That’s further back than the diary goes.'
    if (day > lastPlannable(today)) return 'You can plan up to a year ahead.'
    if (cooked && day > today) return 'You can’t have cooked it yet — that day hasn’t come.'
    return ''
  }

  /**
   * Put a recipe on a day's plan. Returns 'added', 'exists' (already on that
   * day — a double tap, not a second meal), or 'refused'.
   */
  const planMeal = useCallback((key, name, day) => {
    const why = refuse(day, false)
    if (why) { showError(why); return 'refused' }
    const recipe_key = keyToText(key)
    if (mealsRef.current.some(m => same(m, day, recipe_key))) return 'exists'
    const row = { day, recipe_key, recipe_name: String(name || '').slice(0, 200), cooked: false }
    write(ms => [...ms, row], () => upsertRow(row), 'Could not add that to your plan.')
    return 'added'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, today, firstDay, write])

  /**
   * Mark a recipe cooked on a day (today by default), whether or not it was
   * planned. Planned → cooked keeps the one row. Returns 'added', 'exists' or
   * 'refused'.
   */
  const logCooked = useCallback((key, name, day = today) => {
    const why = refuse(day, true)
    if (why) { showError(why); return 'refused' }
    const recipe_key = keyToText(key)
    const prev = mealsRef.current.find(m => same(m, day, recipe_key))
    if (prev?.cooked) return 'exists'
    const row = { day, recipe_key, recipe_name: String(name || prev?.recipe_name || '').slice(0, 200), cooked: true }
    write(
      ms => prev ? ms.map(m => (same(m, day, recipe_key) ? row : m)) : [...ms, row],
      () => upsertRow(row),
      'Could not save that to your diary.',
    )
    return 'added'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, today, firstDay, write])

  /** Tick or untick one meal. Unticking a past meal turns it back into a plan. */
  const setCooked = useCallback((day, key, cooked) => {
    const recipe_key = keyToText(key)
    const prev = mealsRef.current.find(m => same(m, day, recipe_key))
    if (!prev || prev.cooked === cooked) return false
    const why = refuse(day, cooked)
    if (why) { showError(why); return false }
    write(
      ms => ms.map(m => (same(m, day, recipe_key) ? { ...m, cooked } : m)),
      () => supabase.from('meals').update({ cooked }).match({ user_id: uid, day, recipe_key }),
      'Could not update that meal.',
    )
    return true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, today, firstDay, write])

  /**
   * Move a meal to another day.
   *
   * A cooked meal can only move to a day that has already happened. If the
   * recipe is already on the target day the two merge — cooked if either was —
   * rather than failing on the unique constraint.
   */
  const moveMeal = useCallback((day, key, toDay) => {
    const recipe_key = keyToText(key)
    const prev = mealsRef.current.find(m => same(m, day, recipe_key))
    if (!prev || day === toDay) return false
    const why = refuse(toDay, prev.cooked)
    if (why) { showError(why); return false }
    const there = mealsRef.current.find(m => same(m, toDay, recipe_key))
    const row = { ...prev, day: toDay, cooked: prev.cooked || !!there?.cooked }
    write(
      ms => [...ms.filter(m => !same(m, day, recipe_key) && !same(m, toDay, recipe_key)), row],
      // Insert first: if it fails nothing is lost; if the delete then fails,
      // the meal is on both days, which the reload shows and one tap fixes.
      async () => {
        const res = await upsertRow({ day: toDay, recipe_key, recipe_name: row.recipe_name, cooked: row.cooked })
        if (res.error) return res
        return supabase.from('meals').delete().match({ user_id: uid, day, recipe_key })
      },
      'Could not move that meal.',
    )
    return true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, today, firstDay, write])

  /** Take a meal off a day. Returns an undo, or null if there was nothing to remove. */
  const removeMeal = useCallback((day, key) => {
    const recipe_key = keyToText(key)
    const prev = mealsRef.current.find(m => same(m, day, recipe_key))
    if (!prev || !uid) return null
    write(
      ms => ms.filter(m => !same(m, day, recipe_key)),
      () => supabase.from('meals').delete().match({ user_id: uid, day, recipe_key }),
      'Could not remove that meal.',
    )
    return () => {
      if (mealsRef.current.some(m => same(m, day, recipe_key))) return
      write(ms => [...ms, prev], () => upsertRow(prev), 'Could not put that meal back.')
    }
    // upsertRow only closes over uid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, write])

  /**
   * Mark a meal cooked and say so — the one path every "I made this" button
   * takes (the plan's tick, the recipe's button, finishing cook mode), so they
   * all toast, undo and offer the fridge check the same way.
   *
   * Undo puts back exactly what was there: a plan stays a plan, a fresh entry
   * goes. When the recipe drew on things you'd marked in the fridge, the toast
   * offers to update them; it never changes the pantry by itself.
   */
  const markCooked = useCallback((key, recipe, day = today) => {
    const recipe_key = keyToText(key)
    const prev = mealsRef.current.find(m => same(m, day, recipe_key))
    const outcome = logCooked(key, recipe?.name, day)
    if (outcome === 'refused') return outcome
    if (outcome === 'exists') {
      showToast(`Already in your diary for ${dayInSentence(day, today)}`, 'info')
      return outcome
    }
    const rows = pantryEnabled && recipe ? usedFromPantry(recipe, evaluate(recipe)) : []
    const actions = []
    if (rows.length) actions.push({ label: 'Update fridge', onClick: () => setUsedUp({ recipe, rows }) })
    actions.push({
      label: 'Undo',
      onClick: () => (prev ? setCooked(day, recipe_key, false) : removeMeal(day, recipe_key)),
    })
    showToast(`${recipe?.name || 'Meal'} — added to your diary`, 'success', { actions })
    return outcome
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today, logCooked, setCooked, removeMeal, pantryEnabled, evaluate, showToast])

  /** One day's meals, in the order they were added. */
  const mealsOn = useCallback(day => meals.filter(m => m.day === day), [meals])

  /** How often you've cooked a recipe, and the last day you did. */
  const cookHistory = useCallback(key => {
    const k = keyToText(key)
    let count = 0, last = null
    for (const m of meals) {
      if (m.recipe_key !== k || !m.cooked) continue
      count++
      if (!last || m.day > last) last = m.day
    }
    return { count, last }
  }, [meals])

  /** Upcoming days (today on) this recipe is planned for, soonest first. */
  const plannedFor = useCallback(key => {
    const k = keyToText(key)
    return meals.filter(m => m.recipe_key === k && !m.cooked && m.day >= today).map(m => m.day).sort()
  }, [meals, today])

  const value = useMemo(() => ({
    meals, mealsReady: ready, mealsEnabled: !!uid, today, firstDay,
    planMeal, logCooked, markCooked, setCooked, moveMeal, removeMeal,
    mealsOn, cookHistory, plannedFor,
  }), [meals, ready, uid, today, firstDay, planMeal, logCooked, markCooked, setCooked, moveMeal, removeMeal, mealsOn, cookHistory, plannedFor])

  return (
    <MealsContext.Provider value={value}>
      {children}
      {usedUp && (
        <UsedUpSheet
          recipe={usedUp.recipe}
          rows={usedUp.rows}
          onClose={() => setUsedUp(null)}
          onSaved={n => n && showToast(`Updated ${n} in your fridge`, 'info')}
        />
      )}
    </MealsContext.Provider>
  )
}

/** Safe without a provider: signed out, and in tests that don't mount one. */
export function useMeals() {
  return useContext(MealsContext) ?? ABSENT
}
