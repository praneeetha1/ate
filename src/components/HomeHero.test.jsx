import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { createMockSupabase, fakeSession } from '../test/supabaseMock'

const h = vi.hoisted(() => ({ client: null }))
vi.mock('../lib/supabase', () => ({
  get supabase() { return h.client },
  configError: null,
  appUrl: 'http://localhost:3000/ate/',
}))

const { default: HomeHero } = await import('./HomeHero')
const { AppProvider }       = await import('../context/AppContext')
const { PantryProvider }    = await import('../context/PantryContext')
const { MealsProvider }     = await import('../context/MealsContext')
const { AuthProvider }      = await import('../context/AuthContext')
const { ToastProvider }     = await import('../context/ToastContext')

const NOW = new Date(2026, 10, 20, 19, 0)   // Friday evening: dinner categories
const TODAY = '2026-11-20'

const DAL  = { id: 'r1', user_id: 'user-1', name: 'Dal Tadka', category: 'Main Dish', dietary: [], ingredients: [], steps: ['x'], image_url: 'https://x/dal.jpg' }
const RAJMA = { id: 'r2', user_id: 'user-1', name: 'Rajma', category: 'Main Dish', dietary: [], ingredients: [], steps: ['x'], image_url: 'https://x/rajma.jpg' }
const meal = (day, key, cooked = false) => ({ user_id: 'user-1', day, recipe_key: key, recipe_name: '', cooked })

function renderHero(meals = []) {
  h.client = createMockSupabase({
    profiles: [{ id: 'user-1', username: 'cook', username_set: true }],
    __session: fakeSession('user-1'),
    user_recipes: [DAL, RAJMA],
    meals,
  })
  // The hero gets the rows Home would pass: each recipe with its key.
  const recipes = [
    { r: { ...DAL, image: DAL.image_url }, i: 'u_r1' },
    { r: { ...RAJMA, image: RAJMA.image_url }, i: 'u_r2' },
  ]
  render(
    <MemoryRouter>
      <ToastProvider><AuthProvider><AppProvider><PantryProvider><MealsProvider>
        <HomeHero recipes={recipes} onOpen={() => {}} />
      </MealsProvider></PantryProvider></AppProvider></AuthProvider></ToastProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe('HomeHero and the plan', () => {
  it('shows what is planned for today instead of a random pick, without the dice', async () => {
    renderHero([meal(TODAY, 'u_r2')])
    expect(await screen.findByText('On your plan for today')).toBeTruthy()
    expect(screen.getByText('Rajma')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Surprise me/ })).toBeNull()
  })

  it('keeps a recipe cooked in the last five days out of the random pick', async () => {
    renderHero([meal('2026-11-18', 'u_r2', true)])
    // The diary loads after first paint, so wait for the pick to settle.
    expect(await screen.findByText('Dal Tadka')).toBeTruthy()
    expect(screen.getByText('Today’s pick')).toBeTruthy()
    // Only one candidate is left, so there is nothing to deal.
    expect(screen.queryByRole('button', { name: /Surprise me/ })).toBeNull()
  })

  it('falls back to the whole pool when everything was cooked recently', async () => {
    renderHero([meal('2026-11-18', 'u_r1', true), meal('2026-11-19', 'u_r2', true)])
    // The card is held blank while the diary loads; let auth and the diary settle first.
    await act(() => new Promise(r => setTimeout(r, 50)))
    expect(await screen.findByRole('button', { name: /Surprise me/ })).toBeTruthy()
    expect(screen.getByText('Today’s pick')).toBeTruthy()
  })
})
