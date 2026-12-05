import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { createMockSupabase, fakeSession } from '../test/supabaseMock'

const h = vi.hoisted(() => ({ client: null }))
vi.mock('../lib/supabase', () => ({
  get supabase() { return h.client },
  configError: null,
  appUrl: 'http://localhost:3000/ate/',
}))

const { default: Plan }      = await import('./Plan')
const { AppProvider }        = await import('../context/AppContext')
const { PantryProvider }     = await import('../context/PantryContext')
const { MealsProvider }      = await import('../context/MealsContext')
const { AuthProvider }       = await import('../context/AuthContext')
const { ToastProvider }      = await import('../context/ToastContext')

// Friday 20 Nov 2026, mid-morning. The week shown is Thu 19 (yesterday) – Wed 25.
const NOW = new Date(2026, 10, 20, 10, 0)
const TODAY = '2026-11-20'

// Recipes of the cook's own, so nothing here depends on the live catalog.
const DAL = {
  id: 'r1', user_id: 'user-1', name: 'Dal Tadka', category: 'Main Dish', dietary: [],
  ingredients: [{ amount: '1', unit: 'cup', item: 'toor dal' }, { amount: '1', unit: '', item: 'onion' }],
  steps: ['Cook the dal.', 'Temper and pour over.'],
}
const POHA = {
  id: 'r2', user_id: 'user-1', name: 'Poha', category: 'Breakfast', dietary: [],
  ingredients: [{ amount: '2', unit: 'cup', item: 'flattened rice' }, { amount: '1', unit: '', item: 'onion' }],
  steps: ['Rinse.', 'Cook.'],
}
const meal = (day, key, cooked = false, name = '') => ({ user_id: 'user-1', day, recipe_key: key, recipe_name: name, cooked })

function renderPlan({ meals = [], pantry = [], signedIn = true, recipes = [DAL, POHA], shopping = [] } = {}) {
  h.client = createMockSupabase({
    profiles: [{ id: 'user-1', username: 'cook', username_set: true }],
    ...(signedIn ? { __session: fakeSession('user-1') } : {}),
    user_recipes: recipes,
    meals,
    shopping_items: shopping,
    pantry: pantry.map(([item, state]) => ({ user_id: 'user-1', item, state })),
  })
  const onOpen = vi.fn()
  render(
    <MemoryRouter>
      <ToastProvider>
        <AuthProvider>
          <AppProvider>
            <PantryProvider>
              <MealsProvider><Plan onOpen={onOpen} /></MealsProvider>
            </PantryProvider>
          </AppProvider>
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
  return { onOpen, db: h.client.__db }
}

const day = name => screen.findByRole('region', { name: new RegExp(`^${name}`) })
const rows = () => h.client.__db.meals.map(({ day, recipe_key, cooked }) => ({ day, recipe_key, cooked }))

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(window.history, 'back').mockImplementation(() => {})
})
afterEach(() => vi.useRealTimers())

describe('the meal plan', () => {
  it('asks a guest to sign in instead of showing an empty week', async () => {
    renderPlan({ signedIn: false })
    expect(await screen.findByText(/sign in to plan the week/i)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Today/ })).toBeNull()
  })

  it('shows yesterday, today and five days ahead, with today marked', async () => {
    renderPlan()
    const today = await day('Today')
    expect(today).toBeInTheDocument()
    expect(screen.getByText('This week')).toBeInTheDocument()
    expect(await day('Yesterday')).toBeInTheDocument()
    expect(await day('Tomorrow')).toBeInTheDocument()
    expect(screen.getAllByRole('region')).toHaveLength(7)
  })

  it('plans a meal on a later day, and won’t put the same recipe there twice', async () => {
    const user = userEvent.setup()
    renderPlan()
    const sat = await day('Tomorrow')
    await user.click(within(sat).getByRole('button', { name: 'Add' }))
    await user.click(screen.getByRole('button', { name: /Dal Tadka/ }))
    await waitFor(() => expect(rows()).toEqual([{ day: '2026-11-21', recipe_key: 'u_r1', cooked: false }]))
    expect(within(sat).getByText('Planned')).toBeInTheDocument()

    await user.click(within(sat).getByRole('button', { name: 'Add' }))
    expect(screen.getByRole('button', { name: /Dal Tadka.*Already on this day/ })).toBeDisabled()
  })

  it('ticks a meal off as cooked, and back', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal(TODAY, 'u_r1')] })
    const today = await day('Today')
    await user.click(within(today).getByRole('button', { name: 'Mark Dal Tadka cooked' }))
    await waitFor(() => expect(rows()[0].cooked).toBe(true))
    expect(await screen.findByText(/Dal Tadka — added to your diary/)).toBeInTheDocument()

    await user.click(within(today).getByRole('button', { name: /Dal Tadka cooked — mark not cooked/ }))
    await waitFor(() => expect(rows()[0].cooked).toBe(false))
  })

  it('won’t tick off a meal on a day that hasn’t come', async () => {
    renderPlan({ meals: [meal('2026-11-22', 'u_r1')] })
    const sun = await day('Sun')
    expect(within(sun).getByRole('button', { name: /tick it off on the day/ })).toBeDisabled()
  })

  it('logs, rather than plans, a meal added to a day that has passed', async () => {
    const user = userEvent.setup()
    renderPlan()
    const yesterday = await day('Yesterday')
    await user.click(within(yesterday).getByRole('button', { name: 'Log' }))
    expect(screen.getByRole('heading', { name: 'What did you make?' })).toBeInTheDocument()
    // The catalog has a Poha too; this is the cook's own.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Poha\s*Mine$/ }))
    await waitFor(() => expect(rows()).toEqual([{ day: '2026-11-19', recipe_key: 'u_r2', cooked: true }]))
  })

  it('removes a meal, and Undo puts it back', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal(TODAY, 'u_r1')] })
    await user.click(within(await day('Today')).getByRole('button', { name: /Remove Dal Tadka/ }))
    await waitFor(() => expect(rows()).toEqual([]))
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(rows()).toEqual([{ day: TODAY, recipe_key: 'u_r1', cooked: false }]))
  })

  it('keeps a deleted recipe in the diary under the name it had', async () => {
    renderPlan({ meals: [meal('2026-11-19', 'u_gone', true, 'Grandma’s Rasam')] })
    const wed = await day('Yesterday')
    expect(within(wed).getByText('Grandma’s Rasam')).toBeInTheDocument()
    expect(within(wed).getByText('Recipe deleted')).toBeInTheDocument()
    expect(within(wed).queryByRole('button', { name: 'Grandma’s Rasam' })).toBeNull()
  })

  it('opens a recipe from the plan', async () => {
    const user = userEvent.setup()
    const { onOpen } = renderPlan({ meals: [meal(TODAY, 'u_r1')] })
    await user.click(within(await day('Today')).getByRole('button', { name: 'Dal Tadka' }))
    expect(onOpen).toHaveBeenCalledWith('u_r1')
  })

  it('puts the screen back when the server refuses a write', async () => {
    const user = userEvent.setup()
    renderPlan()
    h.client.__failOn('meals', 'upsert')
    const sat = await day('Tomorrow')
    await user.click(within(sat).getByRole('button', { name: 'Add' }))
    await user.click(screen.getByRole('button', { name: /Dal Tadka/ }))
    expect(await screen.findByText(/Could not add that to your plan/)).toBeInTheDocument()
    expect(within(sat).getByText('Nothing planned.')).toBeInTheDocument()
    expect(rows()).toEqual([])
  })

  it('moves a plan to a later day, and refuses to move it into the past', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal('2026-11-21', 'u_r1')] })
    await user.click(within(await day('Tomorrow')).getByRole('button', { name: /Move Dal Tadka/ }))
    const box = screen.getByLabelText('New date')
    // Typed rather than picked, as a browser without a date picker allows.
    await user.clear(box)
    await user.type(box, '2026-11-18')
    await user.click(screen.getByRole('button', { name: 'Move' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/today or later/)

    await user.clear(box)
    await user.type(box, '2026-11-22')
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(rows()).toEqual([{ day: '2026-11-22', recipe_key: 'u_r1', cooked: false }]))
  })

  it('merges into the day it moves to when that day already has the recipe', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal('2026-11-21', 'u_r1'), meal('2026-11-22', 'u_r1')] })
    await user.click(within(await day('Tomorrow')).getByRole('button', { name: /Move Dal Tadka/ }))
    const box = screen.getByLabelText('New date')
    await user.clear(box)
    await user.type(box, '2026-11-22')
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(rows()).toEqual([{ day: '2026-11-22', recipe_key: 'u_r1', cooked: false }]))
  })
})

describe('shopping for the week', () => {
  it('adds only what the rest of the week is missing, once per recipe', async () => {
    const user = userEvent.setup()
    renderPlan({
      pantry: [['onion', 'have']],
      meals: [
        meal('2026-11-21', 'u_r1'), meal('2026-11-22', 'u_r1'),   // twice, bought once
        meal('2026-11-18', 'u_r2'),                                 // passed: not shopped for
      ],
    })
    const btn = await screen.findByRole('button', { name: /Shop for this week/ })
    await waitFor(() => expect(btn).toBeEnabled())
    expect(screen.getByText(/for 1 recipe, one batch each/)).toBeInTheDocument()
    await user.click(btn)
    await waitFor(() => expect(h.client.__db.shopping_items.map(r => r.item)).toEqual(['toor dal']))
    expect(await screen.findByText(/Added 1 item to your shopping list/)).toBeInTheDocument()
  })

  it('says so when there is nothing to shop for', async () => {
    renderPlan()
    expect(await screen.findByText(/Plan some meals and this adds/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Shop for this week/ })).toBeDisabled()
  })
})

describe('the diary month', () => {
  it('counts what was cooked and names the favourite', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal('2026-11-03', 'u_r2', true), meal('2026-11-10', 'u_r2', true), meal('2026-11-12', 'u_r1', true), meal('2026-11-25', 'u_r1')] })
    await user.click(await screen.findByRole('button', { name: 'Month' }))
    expect(screen.getByText('November 2026')).toBeInTheDocument()
    expect(screen.getByText(/3 meals/).closest('p')).toHaveTextContent('3 meals cooked · most made: Poha (2×)')
    expect(screen.getByRole('button', { name: /Nov 25.*1 planned/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Nov 12.*1 cooked/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Nov 12/ }))
    expect(within(await day('Thu')).getByText('Dal Tadka')).toBeInTheDocument()
  })
})

describe('after cooking', () => {
  it('offers to update the fridge, changing only what you change', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal(TODAY, 'u_r1')], pantry: [['onion', 'have'], ['toor dal', 'low']] })
    await user.click(within(await day('Today')).getByRole('button', { name: 'Mark Dal Tadka cooked' }))
    await user.click(await screen.findByRole('button', { name: 'Update fridge' }))
    const sheet = screen.getByRole('dialog', { name: 'Used anything up?' })
    expect(within(sheet).getByRole('button', { name: 'Nothing changed' })).toBeInTheDocument()

    await user.click(within(within(sheet).getByRole('group', { name: /How much onion/ })).getByRole('button', { name: 'Used up' }))
    await user.click(within(sheet).getByRole('button', { name: 'Update 1 in fridge' }))
    await waitFor(() => expect(h.client.__db.pantry.find(r => r.item === 'onion').state).toBe('out'))
    expect(h.client.__db.pantry.find(r => r.item === 'toor dal').state).toBe('low')
  })
})

describe('planning from a recipe', () => {
  const sheet = async () => {
    const { default: PlanSheet } = await import('../components/PlanSheet')
    const { normalizeUserRecipe } = await import('../utils/recipe')
    h.client = createMockSupabase({
      profiles: [{ id: 'user-1', username: 'cook', username_set: true }],
      __session: fakeSession('user-1'),
      user_recipes: [DAL],
      meals: [],
    })
    render(
      <MemoryRouter>
        <ToastProvider><AuthProvider><AppProvider><PantryProvider><MealsProvider>
          <PlanSheet recipe={normalizeUserRecipe(DAL)} recipeKey="u_r1" onClose={() => {}} />
        </MealsProvider></PantryProvider></AppProvider></AuthProvider></ToastProvider>
      </MemoryRouter>,
    )
    return userEvent.setup()
  }

  it('toggles a day on and off with one tap', async () => {
    const user = await sheet()
    const sat = await screen.findByRole('button', { name: /^Tomorrow/ })
    await user.click(sat)
    await waitFor(() => expect(rows()).toEqual([{ day: '2026-11-21', recipe_key: 'u_r1', cooked: false }]))
    expect(sat).toHaveAttribute('aria-pressed', 'true')
    await user.click(sat)
    await waitFor(() => expect(rows()).toEqual([]))
  })

  it('sends a past date to the diary instead of planning it', async () => {
    const user = await sheet()
    await user.type(await screen.findByLabelText('Date to plan'), '2026-11-01')
    await user.click(screen.getByRole('button', { name: 'Plan' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/That day has passed/)
    expect(rows()).toEqual([])
  })

  it('logs a meal you never planned, once', async () => {
    const user = await sheet()
    await user.click(await screen.findByRole('button', { name: 'I cooked this today' }))
    await waitFor(() => expect(rows()).toEqual([{ day: TODAY, recipe_key: 'u_r1', cooked: true }]))
    expect(screen.getByRole('button', { name: 'In your diary for today' })).toBeDisabled()
  })
})

describe('a cooked meal', () => {
  it('can only move to a day that has happened', async () => {
    const user = userEvent.setup()
    renderPlan({ meals: [meal('2026-11-19', 'u_r1', true)] })
    await user.click(within(await day('Yesterday')).getByRole('button', { name: /Move Dal Tadka/ }))
    const box = screen.getByLabelText('New date')
    await user.clear(box)
    await user.type(box, '2026-11-21')
    await user.click(screen.getByRole('button', { name: 'Move' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/day that has happened/)
    expect(rows()).toEqual([{ day: '2026-11-19', recipe_key: 'u_r1', cooked: true }])
  })
})
