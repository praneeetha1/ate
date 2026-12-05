import { useState, useEffect, useMemo, useRef } from 'react'
import { useApp, userLists } from '../context/AppContext'
import { useToast } from '../context/ToastContext'
import { useDialog } from '../hooks/useDialog'
import { ingredientLabel, keyToText, isUserRecipeKey, userRecipeId, sourceLabel, scaleStep } from '../utils/recipe'
import { describeError } from '../utils/errors'
import { recipeInShopping, recipeShoppingScale } from '../utils/shopping'
import { planShopping, entriesFor } from '../utils/shoppingPlan'
import { evaluateRecipe } from '../utils/readiness'
import ShoppingSheet from './ShoppingSheet'
import { useNavigate } from 'react-router-dom'
import { renderRecipeCard } from '../utils/recipeImage'
import { shoppingName, PANTRY_STAPLES } from '../utils/ingredients'
import { lineId } from '../utils/registry'
import { formatRecipeTime } from '../utils/formatTime'
import { appUrl } from '../lib/supabase'
import CreateRecipeModal from './CreateRecipeModal'
import CookMode, { PlanAhead, ScaledNote, loadCookSession, clearCookSession } from './CookMode'
import StepPhoto, { stepImagesOf } from './StepPhoto'
import { HandNumber } from './Sketch'
import { leadTimes } from '../utils/steps'
import Tag from './Tag'
import Icon from './Icon'
import PantryMark from './PantryMark'
import { usePantry } from '../context/PantryContext'
import { pantryFit } from '../utils/pantry'
import { useMeals } from '../context/MealsContext'
import PlanSheet from './PlanSheet'
import { dayInSentence } from '../utils/days'

export default function RecipeModal({ recipe, recipeKey, editable = false, onClose }) {
  const { favorites, toggleFav, ratings, setRating, notes, setNote, shoppingItems,
          removeRecipeFromShopping, addShoppingIngredient, setRecipeShopping,
          lists, addToList, removeFromList, createList, createUserRecipe, userRecipes } = useApp()
  const { showToast, showError } = useToast()
  const navigate = useNavigate()
  const { pantryState, pantryEnabled, stateOf } = usePantry()
  const [editing,     setEditing]     = useState(false)
  const [copying,     setCopying]     = useState(false)
  const [sharing,     setSharing]     = useState(false)
  const [cooking,     setCooking]     = useState(false)
  const [shopPlan,    setShopPlan]    = useState(null)
  const [planning,    setPlanning]    = useState(false)
  const { mealsEnabled, today, cookHistory, plannedFor, markCooked } = useMeals()

  /**
   * Someone else's recipe, opened from a shared link.
   *
   * A catalog recipe is already in everyone's app, and your own is editable —
   * so this is the only case with nothing you can do but read it. `editable`
   * is false for catalog recipes too, hence the second half.
   */
  const isSomeoneElses = isUserRecipeKey(recipeKey) && !editable
  const alreadyCopied  = isSomeoneElses &&
    userRecipes.some(r => r.name === recipe.name && r.source_url)

  /**
   * Take a copy rather than a reference.
   *
   * The sharer can edit or delete theirs at any time, and a link that rots is
   * worse than no link — so the recipient gets their own row, which they can
   * then change without it meaning anything to the original.
   */
  async function handleCopy() {
    if (copying) return
    setCopying(true)
    try {
      const created = await createUserRecipe({
        name:         recipe.name,
        category:     recipe.category,
        dietary:      recipe.dietary ?? [],
        ingredients:  recipe.ingredients ?? [],
        steps:        recipe.steps ?? [],
        time_minutes: recipe.timeMinutes ?? recipe.time_minutes ?? null,
        ...((recipe.activeMinutes ?? recipe.active_minutes) ? { active_minutes: recipe.activeMinutes ?? recipe.active_minutes } : {}),
        ...((recipe.stepImages ?? recipe.step_images)?.some(Boolean) ? { step_images: recipe.stepImages ?? recipe.step_images } : {}),
        servings:     recipe.servings ?? null,
        // A credited Commons photo can't travel without its credit, and user
        // recipes have nowhere to keep one, so the copy goes without it.
        image_url:    recipe.imageCredit ? null : (recipe.image ?? recipe.image_url ?? null),
        // Where it came from, so a copied recipe can still be traced back.
        source_url:   recipe.sourceUrl ?? recipe.source_url ??
                      `${appUrl}?u=${userRecipeId(recipeKey)}`,
      })
      showToast(`Saved “${created.name}” to your recipes`, 'success')
    } catch (err) {
      console.error('Copying a shared recipe failed:', err)
      showError(describeError(err, 'Could not save this recipe.'))
    } finally {
      setCopying(false)
    }
  }

  // Stand the trap down while the edit dialog is stacked on top of this one.
  const { titleId, backdropProps, panelProps } = useDialog({ onClose, enabled: !editing && !cooking && !shopPlan && !planning })

  /**
   * Pull down to close, like a sheet: at the top of the recipe, dragging down
   * moves the card with your finger, and letting go far enough closes it.
   * Anywhere else, or dragging up, it's an ordinary scroll. Touches from cook
   * mode and the other overlays (React bubbles them through portals) are
   * ignored: only ones that start inside this card count.
   */
  const pullFrom = useRef(null)
  const [pullY, setPullY] = useState(0)
  const atTop = el => el.parentElement.scrollTop <= 0
  const pullProps = {
    onTouchStart: e => {
      const inCard = e.currentTarget.contains(e.target)
      pullFrom.current = inCard && atTop(e.currentTarget) ? e.touches[0].clientY : null
    },
    onTouchMove: e => {
      if (pullFrom.current === null) return
      const dy = e.touches[0].clientY - pullFrom.current
      if (dy <= 0 || !atTop(e.currentTarget)) { pullFrom.current = null; setPullY(0); return }
      setPullY(dy * 0.6)   // a little resistance, so it feels attached
    },
    onTouchEnd: () => {
      if (pullFrom.current !== null && pullY > 90) onClose()
      pullFrom.current = null
      setPullY(0)
    },
  }

  // Opens at the servings an unfinished cook was using, so resuming after a
  // reload doesn't quietly drop back to the original amounts.
  const [scale,       setScale]       = useState(() => loadCookSession(recipeKey, recipe)?.scale || 1)
  const [noteText,    setNoteText]    = useState('')
  const [savedHint,   setSavedHint]   = useState(false)
  const [showLists,   setShowLists]   = useState(false)
  const [newListName, setNewListName] = useState('')

  const notesTimer = useRef(null)
  const hintTimer  = useRef(null)
  const listsRef   = useRef(null)
  const newListRef = useRef(null)

  // Recomputed as marks change, so the summary above the list stays live.
  const fit = useMemo(
    () => pantryFit(recipe, stateOf),
    [recipe, stateOf],
  )

  const leads   = useMemo(() => leadTimes(recipe), [recipe])
  // Each line's verdict from the shared evaluator, so the dot beside "sour
  // cream or plain yogurt" agrees with the summary when only yogurt is in.
  const needByLine = useMemo(() => {
    const m = new Map()
    for (const n of fit.needs || []) for (const l of n.lines) if (!m.has(l)) m.set(l, n)
    return m
  }, [fit])
  const keyProp = keyToText(recipeKey)
  // Where cook mode was left, so the button can offer to pick up from there.
  const session = useMemo(
    () => loadCookSession(recipeKey, recipe),
    // Re-read whenever cook mode closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keyProp, recipe, cooking],
  )
  const resumeAt = session?.index || 0
  const isFav   = favorites.has(recipeKey)
  const history = cookHistory(recipeKey)
  const planned = plannedFor(recipeKey)
  const inList  = recipeInShopping(shoppingItems, recipeKey)
  // The servings the whole recipe went on the list at; null if it's only
  // there line by line, or not at all.
  const listScale = recipeShoppingScale(shoppingItems, recipeKey)
  const rating  = ratings[keyProp] || 0

  // Ratings and notes are keyed by recipe key, not recipe name — a user recipe
  // called "Carbonara" no longer shares its stars and notes with the catalog
  // recipe of the same name.
  const savedNote = notes[keyProp] || ''

  // Holds the latest keystroke so it can be flushed if the modal closes inside
  // the debounce window. Without this, typing a note and closing within 600ms
  // silently discarded it.
  const pendingNote = useRef(null)

  useEffect(() => {
    setScale(loadCookSession(recipeKey, recipe)?.scale || 1)
    setNoteText(savedNote)
    setShowLists(false)
    setNewListName('')
    pendingNote.current = null
    // savedNote is intentionally not a dependency: re-running on every note
    // change would overwrite what the user is currently typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyProp])

  // Flush an in-flight note edit when the modal goes away.
  useEffect(() => {
    return () => {
      clearTimeout(notesTimer.current)
      clearTimeout(hintTimer.current)
      if (pendingNote.current !== null) {
        setNote(recipeKey, pendingNote.current, recipe.name)
        pendingNote.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyProp])

  // Dismiss the "add to list" popover on an outside click.
  useEffect(() => {
    if (!showLists) return
    function onDown(e) {
      if (listsRef.current && !listsRef.current.contains(e.target)) setShowLists(false)
    }
    // Capture phase: the dialog panel stops mousedown from bubbling (so the
    // backdrop doesn't close it), which also kept this listener from ever
    // hearing a tap inside the modal.
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [showLists])

  function handleNoteChange(e) {
    const val = e.target.value
    setNoteText(val)
    setSavedHint(false)
    pendingNote.current = val.trim()

    clearTimeout(notesTimer.current)
    notesTimer.current = setTimeout(() => {
      setNote(recipeKey, pendingNote.current, recipe.name)
      pendingNote.current = null
      setSavedHint(true)
      hintTimer.current = setTimeout(() => setSavedHint(false), 1500)
    }, 600)
  }

  function handleStarClick(n) {
    setRating(recipeKey, n === rating ? 0 : n, recipe.name)
  }

  async function handleShare() {
    const base = window.location.origin + import.meta.env.BASE_URL
    // User recipes are shareable too, via their uuid — they previously fell
    // back to the bare app URL, which shared nothing in particular.
    const shareUrl = isUserRecipeKey(recipeKey)
      ? `${base}?u=${userRecipeId(recipeKey)}`
      : `${base}?r=${recipeKey}`

    /**
     * A picture first, the link second.
     *
     * A link asks the recipient to open an unfamiliar app and wait for a
     * megabyte of bundle, and it arrives in the chat as a naked URL because
     * GitHub Pages can't emit per-recipe Open Graph tags. An image just shows
     * up — and another cook can import it back through the vision importer,
     * so it isn't a dead end either.
     *
     * Everything here degrades quietly: no canvas, a photo whose host sends
     * no CORS headers, or a browser without file sharing all fall through to
     * the link rather than failing the share.
     */
    if (!sharing) {
      setSharing(true)
      try {
        const blob = await renderRecipeCard(recipe)
        if (blob) {
          const file = new File([blob], `${recipe.name.replace(/[^\w]+/g, '-').toLowerCase()}.png`,
                                { type: 'image/png' })
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], title: recipe.name })
            return
          }
          // Desktop browsers mostly can't share files, but they can download.
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = file.name
          a.click()
          URL.revokeObjectURL(url)
          showToast('Recipe card saved', 'info')
          return
        }
      } catch (err) {
        if (err?.name === 'AbortError') return
        // Not worth a message: the link below is a perfectly good share.
        console.error('Recipe card failed, falling back to a link:', err)
      } finally {
        setSharing(false)
      }
    }

    try {
      if (navigator.share) {
        await navigator.share({
          title: recipe.name,
          text: `Check out this recipe: ${recipe.name}`,
          url: shareUrl,
        })
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl)
        showToast('Link copied', 'info')
      } else {
        // Clipboard needs a secure context; nothing to fall back to.
        showError('Sharing isn’t supported in this browser.')
      }
    } catch (err) {
      // The user dismissing the native share sheet rejects with AbortError —
      // that isn't a failure worth reporting.
      if (err?.name === 'AbortError') return
      console.error('Share failed:', err)
      showError('Could not share this recipe.')
    }
  }

  async function handleNewList(e) {
    e.preventDefault()
    const name = newListName.trim()
    // No room for an inline message here, but the click must still do
    // something rather than silently no-op.
    if (!name) { newListRef.current?.focus(); return }
    try {
      const list = await createList(name)
      addToList(list.id, recipeKey, recipe.name)
      setNewListName('')
      showToast(`Added to ${list.name}`, 'info')
    } catch (err) {
      console.error('Create list failed:', err)
      showError(describeError(err, 'Could not create that list.'))
    }
  }

  /** Put the ticked rows on the list, then say so — with View and Undo. */
  function commitShopping(rows) {
    const entries = entriesFor(recipe, rows, scale)
    const undo = setRecipeShopping(recipeKey, recipe, entries, scale)
    setShopPlan(null)
    if (!entries.length) {
      showToast('Nothing to add — you have everything for this', 'info')
      return
    }
    showToast(`Added ${entries.length} to your shopping list`, 'info', { actions: [
      { label: 'View', onClick: () => { onClose(); navigate('/shopping') } },
      { label: 'Undo', onClick: undo },
    ] })
  }

  if (editing) {
    return (
      <CreateRecipeModal
        recipe={recipe}
        onClose={() => setEditing(false)}
        onSaved={() => setEditing(false)}
      />
    )
  }

  const iconBtn = 'shrink-0 w-11 h-11 grid place-items-center rounded-circle border-2 border-ink bg-card shadow-pop press transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ink'
  // Nothing to buy: the list button steps back instead of leading the row.
  const haveAll = pantryEnabled && fit.total > 0 && fit.missing.length === 0

  return (
    <>
    {shopPlan && (
      <ShoppingSheet
        recipe={recipe}
        servings={recipe.servings ? recipe.servings * scale : null}
        plan={shopPlan}
        onAdd={commitShopping}
        onClose={() => setShopPlan(null)}
      />
    )}
    {cooking && (
      <CookMode
        recipe={recipe}
        recipeKey={recipeKey}
        scale={scale}
        onClose={() => setCooking(false)}
        // Finishing is the clearest "I made this" there is. Only your own
        // recipes and the catalog: a stranger's shared recipe has no stable
        // key in your diary until you copy it.
        onFinish={mealsEnabled && !isSomeoneElses ? () => markCooked(recipeKey, recipe) : undefined}
      />
    )}
    {planning && <PlanSheet recipe={recipe} recipeKey={recipeKey} onClose={() => setPlanning(false)} />}
    <div
      className="fixed inset-0 bg-[rgba(60,35,15,0.55)] backdrop-blur-[3px] z-[500] flex items-start justify-center p-4 sm:p-8 overflow-y-auto"
      // No rubber-band at the top: the pull-to-close gesture owns that drag.
      style={{ overscrollBehaviorY: 'none' }}
      {...backdropProps}
    >
      <div
        className="relative bg-card border-3 border-ink rounded-2xl shadow-warm-xl w-full max-w-[640px] mx-auto my-auto modal-animate"
        style={{
          transform: pullY ? `translateY(${pullY}px)` : undefined,
          transition: pullFrom.current !== null ? 'none' : 'transform 0.25s cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        {...panelProps}
        {...pullProps}
      >
        {/* The grab handle: says the card can be pulled down to close. */}
        <span aria-hidden="true" className="absolute top-2 left-1/2 -translate-x-1/2 z-20 w-10 h-1.5 rounded-full bg-card/90 border border-ink/40 shadow-pop" />
        <button
          className="absolute top-3 right-3 z-20 bg-card border-2 border-ink rounded-circle w-11 h-11 text-ink grid place-items-center shadow-pop press hover:bg-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          onClick={onClose}
          aria-label="Close recipe"
          title="Close"
        ><Icon name="close" size={17} strokeWidth={2.6} /></button>

        {recipe.image && !recipe.hidden && (
          <div className="relative border-b-3 border-ink bg-paper rounded-t-[13px]">
            <img
              src={recipe.image}
              alt=""
              className="block w-full h-[210px] sm:h-[260px] object-cover rounded-t-[13px]"
              onError={e => { e.currentTarget.parentElement.style.display = 'none' }}
            />
            <span aria-hidden="true" className="absolute -bottom-3 left-6 -rotate-3 w-20 h-5 bg-accent/80 border-[1.5px] border-ink/30" />
          </div>
        )}

        {/* ── Header ── */}
        <div className="px-5 pt-5 pb-[14px] border-b border-ink">
          <div className="flex items-start gap-3.5">
            <div className={`flex-1 min-w-0 ${recipe.image && !recipe.hidden ? '' : 'pr-12'}`}>
              <h2 id={titleId} className="font-display text-[1.55rem] font-semibold text-ink leading-tight mb-2">
                {recipe.name}
              </h2>
              <div className="flex items-center gap-2.5 flex-wrap">
                <Tag category={recipe.category} />
                {recipe.timeMinutes > 0 && (
                  <span className="flex items-center gap-1.5 text-[0.78rem] text-muted"><Icon name="clock" size={14} />{formatRecipeTime(recipe)}</span>
                )}
                {recipe.servings && (
                  <span className="flex items-center gap-1.5 text-[0.78rem] text-muted"><Icon name="plate" size={14} />{recipe.servings} servings</span>
                )}
              </div>
            </div>
          </div>
          {/* What the diary and the plan know about this recipe. Quiet, one
              line, and only when there's something to say. */}
          {mealsEnabled && !recipe.hidden && (history.count > 0 || planned.length > 0) && (
            <p className="mt-2.5 text-[0.78rem] text-muted flex flex-wrap gap-x-3">
              {history.count > 0 && (
                <span>Cooked {history.count === 1 ? 'once' : `${history.count} times`} · last made {dayInSentence(history.last, today)}</span>
              )}
              {planned.length > 0 && (
                <button type="button" onClick={() => setPlanning(true)} className="font-bold text-accent-dk underline underline-offset-2">
                  Planned for {dayInSentence(planned[0], today)}{planned.length > 1 ? ` +${planned.length - 1}` : ''}
                </button>
              )}
            </p>
          )}
          {/* Actions get their own row: beside the title they squeezed it to
              a few words a line on a phone. A retired recipe offers none of
              them — only close, which stays up top. */}
          {/* Wraps rather than overflowing off the left edge at large text sizes. */}
          {!recipe.hidden && (
            <div className="flex flex-wrap items-center gap-2 mt-3.5">
              {/* The whole point of a shared link: keeping the recipe, not just
                  reading it once. Labelled rather than an icon, because it's the
                  only thing a visitor can usefully do here. */}
              {isSomeoneElses && (
                <button
                  onClick={handleCopy}
                  disabled={copying || alreadyCopied}
                  className="shrink-0 bg-accent text-ink border-2 border-ink shadow-pop press rounded-full px-3 py-[5px] text-[0.75rem] font-bold whitespace-nowrap hover:bg-accent-dk transition-colors disabled:opacity-50 disabled:shadow-none"
                >{alreadyCopied ? 'In your recipes' : copying ? 'Saving…' : '+ Add to my recipes'}</button>
              )}
              {editable && (
                <button
                  className={`${iconBtn} text-ink`}
                  onClick={() => setEditing(true)}
                  aria-label={`Edit ${recipe.name}`}
                  title="Edit recipe"
                ><Icon name="pencil" size={20} /></button>
              )}
              {/* One way to save: the heart. Filing into a list is offered after
                  saving, so lists stay optional instead of a second save button. */}
              <div className="relative" ref={listsRef}>
                <button
                  className={`${iconBtn} ${isFav ? 'text-heart' : 'text-ink hover:text-heart'}`}
                  onClick={() => {
                    const saving = !isFav
                    toggleFav(recipeKey, recipe.name)
                    setShowLists(false)
                    if (saving) showToast('Saved', 'success', { actions: [{ label: 'Add to a list', onClick: () => setShowLists(true) }] })
                  }}
                  aria-pressed={isFav}
                  aria-label={isFav ? `Remove ${recipe.name} from saved` : `Save ${recipe.name}`}
                  title="Save recipe"
                ><span key={String(isFav)} className={`relative block ${isFav ? 'heart-pop' : ''}`}><Icon name="heart" size={20} filled={isFav} /></span></button>
                {showLists && (
                  <div className="absolute right-0 top-[calc(100%+6px)] w-[220px] bg-card border-2 border-ink rounded-xl shadow-warm-lg z-50 overflow-hidden">
                    <div className="px-3 py-2 text-[0.72rem] font-bold uppercase tracking-[0.08em] text-muted border-b border-ink bg-paper">
                      Add to list
                    </div>
                    {userLists(lists).length === 0 && (
                      <p className="px-3 py-2 text-[0.8rem] text-muted italic">No lists yet</p>
                    )}
                    {userLists(lists).map(l => {
                      const inL = l.items.includes(recipeKey)
                      return (
                        <button
                          key={l.id}
                          onClick={() => {
                            if (inL) removeFromList(l.id, recipeKey)
                            else addToList(l.id, recipeKey, recipe.name)
                            showToast(`${inL ? 'Removed from' : 'Added to'} ${l.name}`, 'info')
                          }}
                          aria-pressed={inL}
                          className={`w-full text-left px-3 py-2.5 text-[0.86rem] flex items-center gap-2 border-b border-[rgba(200,180,130,0.2)] last:border-0 hover:bg-paper transition-colors ${inL ? 'text-accent-dk font-bold' : 'text-ink'}`}
                        >
                          <Icon name={inL ? 'check' : 'plus'} size={15} />
                          <span className="truncate">{l.name}</span>
                        </button>
                      )
                    })}
                    <form onSubmit={handleNewList} className="flex gap-1.5 p-2 border-t border-ink bg-paper">
                      <input
                        ref={newListRef}
                        value={newListName}
                        onChange={e => setNewListName(e.target.value)}
                        placeholder="New list…"
                        aria-label="New list name"
                        maxLength={60}
                        className="flex-1 min-w-0 text-[0.8rem] border-2 border-ink rounded-xl px-2.5 py-1.5 bg-card outline-none focus:border-accent-dk text-ink placeholder:text-muted"
                      />
                      <button
                        type="submit"
                        className="bg-accent text-ink border-2 border-ink shadow-pop press text-[0.78rem] font-bold rounded-xl px-2.5 hover:bg-accent-dk transition-colors"
                      >
                        Add
                      </button>
                    </form>
                  </div>
                )}
              </div>
              {/* Labelled, because it's the one action here with a consequence
                  you'd want to read first. Three states: add, update to the
                  servings now picked, or take it off again. */}
              <button
                // Its own row on phones, so the round buttons (up to four) sit
                // together below it instead of one wrapping alone.
                className={`order-first basis-full sm:basis-auto inline-flex items-center justify-center gap-1.5 whitespace-nowrap min-h-[44px] px-4 rounded-full border-2 border-ink text-[0.85rem] font-bold shadow-pop press transition-colors ${
                  !inList && !haveAll ? 'bg-accent text-ink' : 'bg-card text-ink hover:bg-paper'
                }`}
                onClick={() => {
                  if (inList && listScale === scale) {
                    removeRecipeFromShopping(recipeKey)
                    showToast('Removed from shopping list', 'info')
                    return
                  }
                  // Only asks when there's a real choice (low, optional, "this
                  // or that"); otherwise adds what you don't have in one tap.
                  // A guest has no pantry, but still has salt: shelf staples
                  // count as assumed for them too, so they aren't put on the list.
                  const shopFit = pantryEnabled ? fit
                    : evaluateRecipe(recipe, id => (PANTRY_STAPLES.has(id) ? { state: 'have', assumed: true } : { state: 'unknown', assumed: false }))
                  const plan = planShopping(recipe, scale, shopFit, shoppingItems, recipeKey)
                  if (plan.needsSheet) setShopPlan(plan)
                  else commitShopping(plan.rows)
                }}
                aria-pressed={inList && listScale === scale}
              >
                <Icon name={inList && listScale === scale ? 'check' : 'cart'} size={inList && listScale === scale ? 15 : 18} strokeWidth={3} />
                {!inList ? 'Add to shopping list'
                  : listScale === scale ? 'On shopping list' : `Update list to ${(recipe.servings || 1) * scale} servings`}
              </button>
              {mealsEnabled && !isSomeoneElses && (
                <button
                  className={`${iconBtn} ${planned.length ? 'text-accent-dk' : 'text-ink'}`}
                  onClick={() => setPlanning(true)}
                  aria-label={`Plan ${recipe.name} for a day`}
                  title="Plan a day"
                ><Icon name="calendar" size={19} /></button>
              )}
              <button
                className={`${iconBtn} text-ink`}
                onClick={handleShare}
                aria-label={`Share ${recipe.name}`}
                title="Share recipe"
              ><Icon name="share" size={19} /></button>
            </div>
          )}
        </div>

        {/* ── Body ── */}
        <div className="p-5 pb-6">

          {/* The build stubs hidden recipes down to a name (vite.config.js),
              so an old link would otherwise open an empty card. */}
          {recipe.hidden ? (
            <p className="text-[0.86rem] text-muted">
              This recipe has been retired and is no longer available.
            </p>
          ) : (<>
          {leads.length > 0 && <PlanAhead leads={leads} />}

          {/* Ingredients header + scale */}
          <div className="flex flex-wrap items-center justify-between mb-3 pb-2 border-b border-dashed border-ink gap-x-3 gap-y-2">
            <h3 className="font-display text-[1.25rem] font-semibold text-ink">
              Ingredients
            </h3>
            <div className="flex items-center gap-2" role="group" aria-label="Scale ingredients">
              <span className="text-[0.75rem] text-muted" aria-hidden="true">Serves</span>
              <div className="flex border-2 border-ink rounded-full overflow-hidden bg-card">
              {/* Half only where it gives a whole number of servings. */}
              {[0.5, 1, 2, 3].filter(s => s >= 1 || (recipe.servings || 1) % 2 === 0).map(s => {
                const base  = recipe.servings || 1
                const total = base * s
                const label = total === 1 ? '1 serving' : `${total} servings`
                return (
                  <button
                    key={s}
                    onClick={() => setScale(s)}
                    aria-pressed={scale === s}
                    aria-label={label}
                    className={`min-w-[40px] min-h-[36px] px-2 text-[0.85rem] font-bold tabular-nums transition-colors border-l-2 border-ink first:border-l-0 ${
                      scale === s ? 'bg-accent text-ink' : 'text-muted hover:bg-paper hover:text-ink'
                    }`}
                  >{total}</button>
                )
              })}
              </div>
            </div>
          </div>

          {/* What the dots below add up to.
              The marks are set here, so their consequence has to be visible
              here too — otherwise a tap changes nothing the user can see and
              the whole feature reads as decorative. */}
          {pantryEnabled && fit.total > 0 && (
            <p className="text-[0.78rem] mb-2 -mt-0.5">
              {fit.missing.length === 0 ? (
                <span className="text-accent-dk font-bold">
                  <Icon name="check" size={13} className="inline align-[-2px] mr-1" />
                  You have everything
                </span>
              ) : (
                <span className="text-muted">
                  You have <span className="font-bold text-ink">{fit.have.length + fit.low.length} of {fit.total}</span>
                  {' '}— missing <span className="font-bold text-ink">{fit.missing.join(', ')}</span>
                </span>
              )}
              {fit.low.length > 0 && (
                <span className="text-muted"> · low on {fit.low.join(', ')}</span>
              )}
              {/* Named, not folded into "have": an assumption is a guess about
                  your kitchen, and worth a glance before you start. */}
              {fit.optionalMissing.length > 0 && (
                <span className="text-muted"> · optional: {fit.optionalMissing.join(', ')}</span>
              )}
            </p>
          )}
          {pantryEnabled && fit.assumed > 0 && (
            <details className="group text-[0.78rem] text-muted mb-2">
              <summary className="inline-flex items-center gap-1 cursor-pointer list-none [&::-webkit-details-marker]:hidden underline underline-offset-2 decoration-dotted">
                {fit.assumed} kitchen basic{fit.assumed === 1 ? '' : 's'} assumed
                <Icon name="chevron" size={12} strokeWidth={3} className="transition-transform group-open:rotate-180" />
              </summary>
              <p className="mt-1">{fit.assumedNames.join(', ')}</p>
            </details>
          )}

          {scale !== 1 && (
            <p className="text-[0.78rem] text-muted italic mb-2">
              Salt, spices and cooking times don&rsquo;t always scale evenly — taste as you go.
            </p>
          )}

          {/* Ingredients list */}
          <ul className="list-none mb-5">
            {recipe.ingredients.map((ing, i) => {
              const { measure, item } = ingredientLabel(ing, scale)
              // No tick box here any more: cook mode's "Get ready" checklist
              // does that job and remembers it, and a tick beside the pantry
              // dot read as "I have this", which it never meant.
              return (
                <li key={i} className="text-[0.92rem] border-b border-ink/10 last:border-0">
                  <div className="flex items-start gap-2.5 py-2">
                    <p className="flex items-start gap-2.5 flex-1 min-w-0">
                      <span className="text-accent-dk font-bold min-w-[60px] shrink-0">{measure}</span>
                      <span className="text-ink">{item}</span>
                    </p>
                    {/* Only on lines you might need to buy: a cart on all twenty
                        rows, beside oil and salt you already have, was noise. */}
                    {(!pantryEnabled || !['have', 'assumed'].includes(needByLine.get(i)?.status)) && (
                    <button
                      type="button"
                      onClick={() => {
                        addShoppingIngredient(recipeKey, recipe, ing, i, scale)
                        showToast(`Added ${shoppingName(ing.item)} to the shopping list`, 'info')
                      }}
                      aria-label={`Add ${shoppingName(ing.item)} to shopping list`}
                      title="Add just this to the shopping list"
                      className="shrink-0 grid place-items-center w-11 h-11 -my-2.5 rounded-full text-muted hover:text-accent-dk hover:bg-paper transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-ink"
                    ><Icon name="cart" size={14} /></button>
                    )}
                    <PantryMark item={ing.item} need={needByLine.get(i)} className="mt-[2px]" />
                  </div>
                </li>
              )
            })}
          </ul>

          {/* Steps */}
          <h3 className="font-display text-[1.25rem] font-semibold text-ink mb-3 pb-2 border-b border-dashed border-ink">
            Steps
          </h3>
          {scale !== 1 && <ScaledNote recipe={recipe} servings={recipe.servings ? recipe.servings * scale : null} />}
          <ol className="list-none mb-1">
            {recipe.steps.map((step, i) => (
              <li key={i} className="flex gap-3 mb-3.5 text-[0.88rem] leading-relaxed">
                <span className="w-[26px] shrink-0 flex justify-center items-start pt-[3px] text-ink" aria-hidden="true">
                  <HandNumber value={i + 1} height={18} />
                </span>
                <div className="flex-1 min-w-0">
                  <span className="text-ink">
                    {scaleStep(step, recipe.ingredients, scale, lineId).map((seg, k) => seg.scaled
                      ? <mark key={k} className="bg-sun text-ink rounded px-1">{seg.text}</mark>
                      : <span key={k}>{seg.text}</span>)}
                  </span>
                  <StepPhoto src={stepImagesOf(recipe)[i]} step={i + 1} className="mt-2" />
                </div>
              </li>
            ))}
          </ol>
          </>)}

          {/* Attribution. For CC-BY-SA catalog imports this isn't decoration —
              the license is only satisfied while the credit travels with the
              recipe wherever it's shown, see LICENSE-DATA.md. Any other
              imported/copied recipe still gets a plain "where this came from"
              credit, since that's the whole point of importing. */}
          {(recipe.sourceUrl || recipe.imageCredit) && (
            <div className="mt-4 pt-3 border-t border-dashed border-rim text-[0.72rem] text-muted leading-relaxed flex flex-col gap-1">
              {recipe.sourceUrl && (
                <p>
                  Recipe adapted from{' '}
                  <a href={recipe.sourceUrl} target="_blank" rel="noreferrer noopener" className="underline text-ink hover:text-accent-dk transition-colors"
                  >{recipe.source ?? sourceLabel(recipe.sourceUrl)}</a>
                  {recipe.license && (
                    <>
                      , used under{' '}
                      <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer noopener" className="underline text-ink hover:text-accent-dk transition-colors"
                      >CC BY-SA 4.0</a>
                    </>
                  )}.
                  {/* Photos with no credit of their own came from that same page. */}
                  {(recipe.image || stepImagesOf(recipe).some(Boolean)) && !recipe.imageCredit && (
                    <> Photos: {recipe.source ?? sourceLabel(recipe.sourceUrl)}.</>
                  )}
                </p>
              )}
              {/* The photo is a separate Wikimedia Commons file with its own author
                  and licence. A "similar" one was matched by dish name, so it is
                  not a picture of this recipe, and says so. */}
              {recipe.imageCredit && (
                <p>
                  {recipe.imageCredit.match === 'similar'
                    ? 'Photo shows a similar dish, not this exact recipe: '
                    : 'Photo from the same page: '}
                  <a href={recipe.imageCredit.fileUrl} target="_blank" rel="noreferrer noopener" className="underline text-ink hover:text-accent-dk transition-colors"
                  >{recipe.imageCredit.author}</a>, {recipe.imageCredit.license}, via Wikimedia Commons.
                </p>
              )}
            </div>
          )}

          {/* Notes & Ratings */}
          <div className="mt-5 pt-4 border-t border-dashed border-ink">
            <h3 className="font-display text-[1.25rem] font-semibold text-ink mb-3 pb-2 border-b border-dashed border-ink">
              Your Notes
            </h3>
            <div className="flex items-center gap-0.5 mb-3" role="group" aria-label="Your rating">
              {[1, 2, 3, 4, 5].map(n => (
                <button
                  key={n}
                  onClick={() => handleStarClick(n)}
                  aria-pressed={n <= rating}
                  aria-label={`Rate ${n} star${n > 1 ? 's' : ''}`}
                  className={`leading-none p-[2px] transition-transform hover:scale-[1.18] active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink rounded ${n <= rating ? 'text-star' : 'text-warm-tan'}`}
                ><Icon name="star" size={24} filled={n <= rating} /></button>
              ))}
              {rating > 0 && (
                <button
                  onClick={() => setRating(recipeKey, 0, recipe.name)}
                  className="ml-1.5 text-[0.7rem] text-muted underline hover:text-heart transition-colors"
                >clear</button>
              )}
            </div>
            <textarea
              value={noteText}
              onChange={handleNoteChange}
              maxLength={2000}
              aria-label={`Your notes on ${recipe.name}`}
              placeholder="Jot down substitutions, tips, how it turned out…"
              className="w-full min-h-[80px] border-2 border-ink rounded-xl px-3 py-2.5 text-[0.86rem] text-ink bg-paper resize-y outline-none focus:border-accent-dk transition-colors leading-relaxed placeholder:text-muted font-sans"
            />
            <div className="text-right text-[0.68rem] text-muted mt-1 h-[14px]" aria-live="polite">
              {savedHint ? 'Saved' : ''}
            </div>
          </div>

        </div>

        {/* Pinned to the bottom of the screen while the recipe scrolls — the
            one thing you came here to do, at thumb height. */}
        {!recipe.hidden && recipe.steps?.length > 0 && (
          // Offset by the backdrop's padding (p-4 / sm:p-8): sticky measures
          // from inside it, which left a strip of recipe showing underneath.
          <div className="sticky -bottom-4 sm:-bottom-8 px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] bg-card border-t-2 border-ink rounded-b-2xl">
            <button
              onClick={() => setCooking(true)}
              className="w-full min-h-[52px] bg-accent text-ink border-2.5 border-ink shadow-pop press rounded-xl font-display font-semibold text-[1.05rem] flex items-center justify-center gap-2"
            >
              <Icon name="pan" size={20} />
              {resumeAt > 0 ? `Resume cooking · step ${Math.min(resumeAt, recipe.steps.length)}` : 'Start cooking'}
            </button>
            {resumeAt > 0 && (
              <button
                onClick={() => { clearCookSession(recipeKey); setCooking(true) }}
                className="w-full min-h-[44px] mt-1 text-[0.85rem] font-bold text-muted underline underline-offset-2"
              >Start over</button>
            )}
          </div>
        )}
      </div>
    </div>
    </>
  )
}
