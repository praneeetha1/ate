import { useRef, useCallback, useState } from 'react'
import { useApp } from '../context/AppContext'
import { useDialog } from '../hooks/useDialog'
import { CATALOG_CATEGORIES } from '../utils/recipe'
import { importRecipe, looksLikeUrl, findDuplicate } from '../utils/importRecipe'
import { BY_ID, REGISTRY_NAMES, resolveIngredient } from '../utils/registry'
import { rankSuggestions } from '../utils/ingredients'
import { fileToDataUrl, dataUrlBytes, MAX_TOTAL_BYTES } from '../utils/imageFile'
import Icon from './Icon'
import { uploadRecipePhoto } from '../utils/photoUpload'
import { useAuth } from '../context/AuthContext'

const DIETARY = ['vegetarian', 'vegan', 'gluten-free', 'dairy-free']

const MAX_NAME = 200
const MAX_STEP = 1000
const MAX_ITEM = 200

const emptyIng = () => ({ amount: '', unit: '', item: '', id: '', pinned: false })

/**
 * An ingredient line as the form holds it: its registry id worked out from the
 * text, unless one was already chosen (a catalog copy, or picked by hand), in
 * which case it's pinned and typing won't change it behind your back.
 */
function withId(ing) {
  if (ing.id && BY_ID.has(ing.id)) return { ...emptyIng(), ...ing, pinned: true }
  let r = resolveIngredient(ing.item)
  // An imported line also carries the model's plain name for it. The rules get
  // first say; the name is only tried when they can't place the text.
  if (!r.known && ing.canonical) r = resolveIngredient(ing.canonical)
  return { ...emptyIng(), ...ing, id: r.known ? r.id : '', pinned: false }
}

/** Parses a positive-integer field, returning null for blank/invalid input. */
function positiveInt(value) {
  if (String(value).trim() === '') return null
  const n = parseInt(value, 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Create or edit a user recipe.
 *
 * Pass `recipe` to edit an existing one — user recipes previously had no update
 * path in the UI at all, despite the RLS policy permitting it.
 */
export default function CreateRecipeModal({ recipe, onClose, onCreated, onSaved }) {
  const { createUserRecipe, updateUserRecipe, userRecipes } = useApp()
  const { user } = useAuth()
  // Closing with something typed asks first. `touched` flips on any input in
  // the form or a finished import; a save closes without asking.
  const touched = useRef(false)
  const requestClose = useCallback(() => {
    if (touched.current && !window.confirm('Discard this recipe?')) return
    onClose()
  }, [onClose])
  const { titleId, backdropProps, panelProps } = useDialog({ onClose: requestClose })

  const isEdit = !!recipe

  const [name,     setName]     = useState(recipe?.name ?? '')
  // No default: the first category alphabetically is "Bread & Baking", and a
  // silent default filed every quick recipe there.
  const [category, setCategory] = useState(recipe?.category ?? '')
  const [dietary,  setDietary]  = useState(recipe?.dietary ?? [])
  const [time,     setTime]     = useState(
    recipe?.timeMinutes ?? recipe?.time_minutes ?? '' ,
  )
  const [active,   setActive]   = useState(recipe?.activeMinutes ?? recipe?.active_minutes ?? '')
  const [servings, setServings] = useState(recipe?.servings ?? '')
  const [ings,     setIngs]     = useState(
    recipe?.ingredients?.length ? recipe.ingredients.map(withId) : [emptyIng()],
  )
  const [steps,    setSteps]    = useState(recipe?.steps?.length ? [...recipe.steps] : [''])
  // One photo link per step, kept in step with `steps` through every add and
  // remove — an imported page's step photos, or none.
  const [stepImages, setStepImages] = useState(() => [...(recipe?.stepImages ?? recipe?.step_images ?? [])])
  const [image,    setImage]    = useState(recipe?.image ?? recipe?.image_url ?? '')
  const [source,   setSource]   = useState(recipe?.sourceUrl ?? recipe?.source_url ?? '')
  const [saving,   setSaving]   = useState(false)
  const [error,    setError]    = useState('')

  const [paste,     setPaste]     = useState('')
  const [importing, setImporting] = useState(false)
  const [note,      setNote]      = useState('')
  // A recipe you already have that this looks like, and whether you've said
  // "keep both". Asked, not refused: two different dals can share a name.
  const [dup,       setDup]       = useState(null)
  const [dupAck,    setDupAck]    = useState(false)

  /**
   * Fill the form from an imported recipe.
   *
   * Lands as a draft rather than saving: a model can misread a quantity, and a
   * wrong "2 tbsp" is only caught by a person looking at it. Everything stays
   * editable, and nothing is written until Save.
   */
  function applyDraft(draft) {
    touched.current = true
    setName(draft.name ?? '')
    if (draft.category) setCategory(draft.category)
    setDietary(draft.dietary ?? [])
    setTime(draft.timeMinutes ?? '')
    setActive(draft.activeMinutes ?? '')
    setServings(draft.servings ?? '')
    setIngs(draft.ingredients?.length
      ? draft.ingredients.map(withId)
      : [emptyIng()])
    setSteps(draft.steps?.length ? [...draft.steps] : [''])
    setStepImages([...(draft.stepImages ?? [])])
    setImage(draft.image ?? '')
    setSource(draft.sourceUrl ?? '')
  }

  const photoRef = useRef(null)
  const [uploading, setUploading] = useState(false)

  /** Upload a photo of the finished dish and point the recipe at it. */
  async function handlePhoto(file) {
    if (!file || uploading) return
    setUploading(true)
    setError('')
    try {
      setImage(await uploadRecipePhoto(file, user?.id))
      setNote('Photo uploaded.')
    } catch (err) {
      console.error('Photo upload failed:', err)
      setError(err.message || 'Could not upload that photo.')
    } finally {
      setUploading(false)
      if (photoRef.current) photoRef.current.value = ''
    }
  }

  const fileRef = useRef(null)

  /**
   * Import from photos.
   *
   * Plural, because one recipe often doesn't fit in one screenshot — the
   * ingredients in the first, the method in the second. They go up together
   * and come back as a single recipe rather than several.
   *
   * Each picture is redrawn smaller before it leaves the phone: a raw
   * screenshot is several megabytes once base64-encoded, which is slow on
   * mobile data and large enough to be refused outright.
   */
  async function handleImages(fileList) {
    const files = [...(fileList || [])].slice(0, 4)
    if (!files.length || importing) return

    setImporting(true)
    setError('')
    setNote('')
    try {
      const images = []
      for (const file of files) images.push(await fileToDataUrl(file))

      const total = images.reduce((n, img) => n + dataUrlBytes(img), 0)
      if (total > MAX_TOTAL_BYTES) {
        throw new Error('Those photos are too large even after shrinking — try fewer at a time.')
      }

      const { recipe: draft, warning } = await importRecipe({ images })
      applyDraft(draft)
      setNote(warning || `Read ${files.length > 1 ? `${files.length} photos` : 'that photo'}. Check it over before saving.`)
    } catch (err) {
      console.error('Importing from a photo failed:', err)
      setError(err.message || 'Could not read a recipe from that.')
    } finally {
      setImporting(false)
      // Cleared so picking the same file again still fires a change event.
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function handleImport() {
    const value = paste.trim()
    if (!value || importing) return
    setImporting(true)
    setError('')
    setNote('')
    try {
      // A link gets fetched; anything else is treated as the recipe text
      // itself, which is how a YouTube description or a pasted caption gets in.
      const { recipe: draft, warning } = await importRecipe(
        looksLikeUrl(value) ? { url: value } : { text: value },
      )
      applyDraft(draft)
      setDup(findDuplicate({ name: draft.name, sourceUrl: draft.sourceUrl }, userRecipes))
      setDupAck(false)
      setPaste('')
      setNote(warning || `Imported “${draft.name}”. Check it over before saving.`)
    } catch (err) {
      console.error('Recipe import failed:', err)
      setError(err.message || 'Could not import that recipe.')
    } finally {
      setImporting(false)
    }
  }

  function toggleDietary(d) {
    setDietary(prev => prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d])
  }

  function updateIng(i, field, val) {
    setIngs(prev => prev.map((ing, idx) => {
      if (idx !== i) return ing
      const next = { ...ing, [field]: val }
      // Re-read the match as the name changes — unless you picked one.
      // The importer's name described the old text, so it goes with it.
      if (field === 'item') next.canonical = ''
      return field === 'item' && !ing.pinned ? withId({ ...next, id: '' }) : next
    }))
  }

  /** Choose what a line counts as, or '' to leave it as a new, unmatched item. */
  const pickId = (i, id) => setIngs(prev => prev.map((ing, idx) => idx === i ? { ...ing, id, pinned: true } : ing))

  const addIng     = () => setIngs(prev => [...prev, emptyIng()])
  const removeIng  = i => setIngs(prev => prev.filter((_, idx) => idx !== i))
  const updateStep = (i, val) => setSteps(prev => prev.map((s, idx) => idx === i ? val : s))
  const addStep    = () => { setSteps(prev => [...prev, '']); setStepImages(prev => { const n = [...prev]; n[steps.length] = null; return n }) }
  const removeStep = i => {
    setSteps(prev => prev.filter((_, idx) => idx !== i))
    setStepImages(prev => prev.filter((_, idx) => idx !== i))
  }
  const removeStepImage = i => setStepImages(prev => prev.map((u, idx) => (idx === i ? null : u)))

  async function handleSave(e) {
    e.preventDefault()

    const cleanName  = name.trim()
    const cleanIngs  = ings
      .filter(ing => ing.item.trim())
      .map(ing => ({
        amount: ing.amount.trim(),
        unit:   ing.unit.trim(),
        item:   ing.item.trim().slice(0, MAX_ITEM),
        // The reviewed identity, so the pantry, search and shopping list all
        // read this line the same way. Optional and alternatives carry over
        // from a catalog copy; "optional" in the text counts too.
        ...(ing.id ? { id: ing.id } : {}),
        ...(ing.optional || /\boptional\b/i.test(ing.item) ? { optional: true } : {}),
        ...(ing.alternatives?.length ? { alternatives: ing.alternatives } : {}),
        ...(ing.alsoNeeds?.length ? { alsoNeeds: ing.alsoNeeds } : {}),
      }))
    // Steps and their photos filtered together, so dropping an empty step
    // can't shift every later photo onto the wrong instruction.
    const kept       = steps.map((s, i) => ({ text: s.trim().slice(0, MAX_STEP), image: stepImages[i] || null })).filter(p => p.text)
    const cleanSteps = kept.map(p => p.text)
    const cleanImages = kept.map(p => p.image)

    if (uploading)          { setError('Wait for the photo to finish uploading'); return }
    if (importing)          { setError('Wait for the import to finish'); return }
    if (!cleanName)         { setError('Recipe name is required'); return }
    if (!category)          { setError('Pick a category'); return }
    if (cleanName.length > MAX_NAME) { setError(`Recipe name must be ${MAX_NAME} characters or fewer`); return }
    if (!cleanIngs.length)  { setError('Add at least one ingredient'); return }
    if (!cleanSteps.length) { setError('Add at least one step'); return }

    // The number inputs have min="1", but that only blocks form submission in
    // some browsers and never blocks typed junk — so validate here too rather
    // than sending NaN to the database.
    if (!isEdit && !dupAck) {
      const d = findDuplicate({ name: cleanName, sourceUrl: source }, userRecipes)
      if (d) { setDup(d); return }
    }

    if (String(time).trim() && positiveInt(time) === null) {
      setError('Time must be a positive number of minutes'); return
    }
    if (String(active).trim() && positiveInt(active) === null) {
      setError('Hands-on time must be a positive number of minutes'); return
    }
    if (positiveInt(active) && positiveInt(time) && positiveInt(active) > positiveInt(time)) {
      setError('Hands-on time can’t be longer than the total time'); return
    }
    if (String(servings).trim() && positiveInt(servings) === null) {
      setError('Servings must be a positive number'); return
    }

    const fields = {
      name:         cleanName,
      category,
      dietary,
      ingredients:  cleanIngs,
      steps:        cleanSteps,
      // Only sent when there's a photo to keep (or to clear), so saving keeps
      // working on a database without migration 014.
      ...(cleanImages.some(Boolean) || recipe?.step_images ? { step_images: cleanImages.some(Boolean) ? cleanImages : null } : {}),
      time_minutes: positiveInt(time),
      // Only sent when there's something to say (or to clear), so saving keeps
      // working on a database that hasn't had migration 013 yet.
      ...(positiveInt(active) || recipe?.active_minutes ? { active_minutes: positiveInt(active) } : {}),
      servings:     positiveInt(servings),
      // Linked, never copied: the image stays on whoever's server published
      // it, which costs no storage and keeps the credit where it belongs.
      image_url:    image.trim() || null,
      source_url:   source.trim() || null,
    }

    setSaving(true)
    setError('')
    try {
      if (isEdit) {
        await updateUserRecipe(recipe.id, fields)
        onSaved?.()
      } else {
        const created = await createUserRecipe(fields)
        onCreated?.('u_' + created.id)
      }
      onClose()
    } catch (err) {
      console.error(isEdit ? 'Recipe update failed:' : 'Recipe creation failed:', err)
      setError(err.message || 'Could not save this recipe.')
      setSaving(false)
    }
  }

  const inputCls = 'w-full border-2 border-ink rounded-xl px-3.5 py-2.5 text-[0.88rem] text-ink bg-paper outline-none focus:border-accent-dk transition-colors placeholder:text-muted'
  const labelCls = 'text-[0.72rem] font-bold uppercase tracking-[0.08em] text-muted mb-1 block'

  return (
    <div
      className="fixed inset-0 bg-[rgba(60,35,15,0.55)] backdrop-blur-[3px] z-[600] flex items-start justify-center p-4 overflow-y-auto"
      {...backdropProps}
    >
      <div
        className="bg-card border-3 border-ink rounded-2xl shadow-warm-xl w-full max-w-[600px] mx-auto my-4"
        {...panelProps}
      >

        <div className="flex items-center justify-between px-5 py-4 border-b border-ink">
          <h2 id={titleId} className="font-display text-[1.3rem] font-semibold text-ink">
            {isEdit ? 'Edit Recipe' : 'New Recipe'}
          </h2>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close"
            className="bg-paper border-2 border-ink rounded-full w-8 h-8 text-muted flex items-center justify-center hover:bg-warm-tan hover:text-ink transition-all text-lg leading-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >×</button>
        </div>

        <form onSubmit={handleSave} onChange={() => { touched.current = true }} className="p-5 flex flex-col gap-5">

          {/* Import first, because typing a recipe in by hand is the thing
              nobody does twice. Only when creating: re-importing over a recipe
              you're editing would silently overwrite your own edits. */}
          {!isEdit && (
            <div className="border-2 border-dashed border-rim rounded-xl p-3.5 bg-paper">
              <label className={labelCls} htmlFor="recipe-import">
                Import from a link or pasted text
              </label>
              <div className="flex gap-2">
                <input
                  id="recipe-import"
                  value={paste}
                  onChange={e => { setPaste(e.target.value); setNote('') }}
                  onKeyDown={e => {
                    // Enter here means import, not submit — the form would
                    // otherwise try to save a recipe that isn't filled in yet.
                    if (e.key === 'Enter') { e.preventDefault(); handleImport() }
                  }}
                  placeholder="Paste a recipe link, or the text itself…"
                  disabled={importing}
                  className={inputCls + ' flex-1 min-w-0'}
                />
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={importing || !paste.trim()}
                  className="shrink-0 bg-accent text-ink border-2 border-ink shadow-pop press rounded-xl px-4 text-[0.8rem] font-bold hover:bg-accent-dk transition-colors disabled:opacity-50 disabled:shadow-none"
                >{importing ? 'Reading…' : 'Import'}</button>
                {/* The only route in from Instagram: their API is closed, so a
                    screenshot is the one thing you can actually get out. */}
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={importing}
                  aria-label="Import from a photo or screenshot"
                  title="Import from a photo or screenshot"
                  className="shrink-0 grid place-items-center w-[38px] bg-card text-ink border-2 border-ink rounded-xl hover:bg-paper transition-colors disabled:opacity-50"
                ><Icon name="camera" size={16} /></button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={e => handleImages(e.target.files)}
                />
              </div>
              {note && (
                <p role="status" className="text-[0.75rem] text-muted italic mt-2">{note}</p>
              )}
            </div>
          )}

          {!isEdit && dup && !dupAck && (
            <div role="alert" className="border-2 border-ink bg-sun rounded-xl px-4 py-3">
              <p className="text-[0.88rem] text-ink">
                You already have <span className="font-bold">“{dup.recipe.name}”</span>
                {dup.reason === 'link' ? ', saved from the same link.' : ' — same name.'}
              </p>
              <div className="flex gap-2 mt-2.5">
                <button
                  type="button"
                  onClick={() => { onCreated?.('u_' + dup.recipe.id); onClose() }}
                  className="min-h-[40px] px-4 rounded-xl border-2 border-ink bg-card font-bold text-[0.85rem] shadow-pop press"
                >Open yours</button>
                <button
                  type="button"
                  onClick={() => setDupAck(true)}
                  className="min-h-[40px] px-4 rounded-xl border-2 border-ink bg-accent font-bold text-[0.85rem] shadow-pop press"
                >Keep both</button>
              </div>
            </div>
          )}

          <div>
            <label className={labelCls} htmlFor="recipe-name">Recipe Name *</label>
            <input
              id="recipe-name"
              value={name}
              onChange={e => setName(e.target.value)}
              maxLength={MAX_NAME}
              placeholder="e.g. Grandma's Pasta"
              className={inputCls}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls} htmlFor="recipe-category">Category</label>
              {/* Options come from the catalog, so a user recipe always lands in
                  a real category and gets the matching tag colour. */}
              <select
                id="recipe-category"
                value={category}
                onChange={e => setCategory(e.target.value)}
                className={inputCls + ' cursor-pointer'}
              >
                <option value="">Choose…</option>
                {CATALOG_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="recipe-time">Total time (min)</label>
              <input
                id="recipe-time"
                type="number"
                min="1"
                max="20160"
                value={time}
                onChange={e => setTime(e.target.value)}
                placeholder="e.g. 30"
                className={inputCls}
              />
            </div>
          </div>
          <p className="text-[0.72rem] text-muted -mt-3">
            Total includes marinating, soaking and resting. Hands-on is just the time you&rsquo;re busy.
          </p>

          <div className="grid grid-cols-2 gap-3 items-start">
            <div>
              <label className={labelCls} htmlFor="recipe-servings">Servings</label>
              <input
                id="recipe-servings"
                type="number"
                min="1"
                max="99"
                value={servings}
                onChange={e => setServings(e.target.value)}
                placeholder="e.g. 4"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="recipe-active">Hands-on (min)</label>
              <input
                id="recipe-active"
                type="number"
                min="1"
                max="20160"
                value={active}
                onChange={e => setActive(e.target.value)}
                placeholder="optional"
                className={inputCls}
              />
            </div>
            <div className="col-span-2">
              <label className={labelCls} htmlFor="recipe-image">Photo</label>
              <div className="flex gap-2">
                <input
                  id="recipe-image"
                  type="url"
                  value={image}
                  onChange={e => setImage(e.target.value)}
                  placeholder="Filled in when you import, or upload your own"
                  className={inputCls + ' flex-1 min-w-0'}
                />
                {/* An imported recipe links the publisher's picture. This is
                    for a photo of the thing you actually cooked, which has to
                    be stored somewhere rather than linked. */}
                <button
                  type="button"
                  onClick={() => photoRef.current?.click()}
                  disabled={uploading}
                  className="shrink-0 bg-card text-ink border-2 border-ink rounded-xl px-3 text-[0.78rem] font-bold hover:bg-paper transition-colors disabled:opacity-50"
                >{uploading ? 'Uploading…' : 'Upload'}</button>
                <input
                  ref={photoRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={e => handlePhoto(e.target.files?.[0])}
                />
              </div>
              {image && (
                // A broken link is worth seeing now rather than discovering on
                // the card later, so the preview stands in for validation.
                <img
                  src={image}
                  alt=""
                  onError={e => { e.currentTarget.style.display = 'none' }}
                  onLoad={e => { e.currentTarget.style.display = '' }}
                  className="mt-2 w-full h-28 object-cover rounded-xl border-2 border-ink"
                />
              )}
            </div>
            <div>
              <span className={labelCls} id="dietary-label">Dietary</span>
              <div className="flex flex-wrap gap-1.5 mt-1" role="group" aria-labelledby="dietary-label">
                {DIETARY.map(d => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => toggleDietary(d)}
                    aria-pressed={dietary.includes(d)}
                    className={`text-[0.72rem] font-bold px-2.5 py-[4px] rounded-full border-2 transition-all ${
                      dietary.includes(d)
                        ? 'bg-accent border-ink text-ink shadow-pop'
                        : 'bg-card border-ink text-muted hover:bg-paper'
                    }`}
                  >{d}</button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <span className={labelCls}>Ingredients *</span>
            <div className="flex flex-col gap-2">
              {ings.map((ing, i) => (
                /*
                 * Two rows on a phone, one from sm up. At 390px the old single
                 * flex row pushed the ingredient input past the dialog's right
                 * edge: `flex-1` cannot shrink an input below its intrinsic
                 * width unless min-width is overridden, so the row grew wider
                 * than the dialog instead of fitting inside it.
                 */
                <div
                  key={i}
                  className="grid gap-2 items-center grid-cols-[4rem_4.5rem_1fr] sm:grid-cols-[4rem_4.5rem_1fr_auto]"
                >
                  <input
                    value={ing.amount}
                    onChange={e => updateIng(i, 'amount', e.target.value)}
                    placeholder="Amt"
                    aria-label={`Ingredient ${i + 1} amount`}
                    maxLength={16}
                    className="w-[64px] border-2 border-ink rounded-xl px-2.5 py-2 text-[0.85rem] text-ink bg-paper outline-none focus:border-accent-dk placeholder:text-muted"
                  />
                  <input
                    value={ing.unit}
                    onChange={e => updateIng(i, 'unit', e.target.value)}
                    placeholder="Unit"
                    aria-label={`Ingredient ${i + 1} unit`}
                    maxLength={24}
                    className="w-[72px] border-2 border-ink rounded-xl px-2.5 py-2 text-[0.85rem] text-ink bg-paper outline-none focus:border-accent-dk placeholder:text-muted"
                  />
                  <input
                    value={ing.item}
                    onChange={e => updateIng(i, 'item', e.target.value)}
                    placeholder="Ingredient"
                    aria-label={`Ingredient ${i + 1} name`}
                    maxLength={MAX_ITEM}
                    // min-w-0 is what actually lets it shrink; without it the
                    // input keeps its default intrinsic width and overflows.
                    className="col-span-3 row-start-2 min-w-0 sm:col-span-1 sm:col-start-3 sm:row-start-1 border-2 border-ink rounded-xl px-2.5 py-2 text-[0.85rem] text-ink bg-paper outline-none focus:border-accent-dk placeholder:text-muted"
                  />
                  {ing.item.trim() && (
                    <IngredientMatch
                      ing={ing}
                      index={i}
                      onPick={id => pickId(i, id)}
                    />
                  )}
                  {ings.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeIng(i)}
                      aria-label={`Remove ingredient ${i + 1}`}
                      // Sits beside the unit on a phone, at the end of the row
                      // from sm up. A 44px box is the accessible tap target
                      // review point 22 asks for; the glyph alone was ~20px.
                      className="col-start-3 row-start-1 justify-self-end sm:col-start-4 grid place-items-center w-11 h-11 -my-1 rounded-xl text-muted hover:text-heart focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink text-[1.1rem] transition-colors"
                    >×</button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={addIng}
                className="self-start text-[0.78rem] font-bold text-ink border-2 border-ink bg-card shadow-pop press rounded-full px-3 py-[5px] hover:bg-accent hover:text-ink transition-all mt-0.5"
              >+ Add ingredient</button>
            </div>
          </div>

          <div>
            <span className={labelCls}>Steps *</span>
            <div className="flex flex-col gap-2">
              {steps.map((step, i) => (
                <div key={i} className="flex gap-2 items-start">
                  <span
                    className="bg-accent text-ink border-2 border-ink shadow-pop press w-[22px] h-[22px] rounded-full flex items-center justify-center text-[0.72rem] font-bold shrink-0 mt-2.5"
                    aria-hidden="true"
                  >{i + 1}</span>
                  <textarea
                    value={step}
                    onChange={e => updateStep(i, e.target.value)}
                    placeholder={`Step ${i + 1}…`}
                    aria-label={`Step ${i + 1}`}
                    maxLength={MAX_STEP}
                    rows={2}
                    className="flex-1 border-2 border-ink rounded-xl px-2.5 py-2 text-[0.85rem] text-ink bg-paper outline-none focus:border-accent-dk resize-none placeholder:text-muted leading-relaxed"
                  />
                  {stepImages[i] && (
                    <div className="relative shrink-0">
                      <img
                        src={stepImages[i]}
                        alt={`Photo for step ${i + 1}`}
                        referrerPolicy="no-referrer"
                        className="w-16 h-16 object-cover rounded-xl border-2 border-ink"
                      />
                      <button
                        type="button"
                        onClick={() => removeStepImage(i)}
                        aria-label={`Remove the photo from step ${i + 1}`}
                        className="absolute -top-2 -right-2 w-7 h-7 grid place-items-center rounded-full bg-card border-2 border-ink text-[0.9rem] leading-none"
                      >×</button>
                    </div>
                  )}
                  {steps.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeStep(i)}
                      aria-label={`Remove step ${i + 1}`}
                      className="text-muted hover:text-heart text-[1.1rem] px-1 transition-colors shrink-0 mt-2"
                    >×</button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={addStep}
                className="self-start text-[0.78rem] font-bold text-ink border-2 border-ink bg-card shadow-pop press rounded-full px-3 py-[5px] hover:bg-accent hover:text-ink transition-all mt-0.5"
              >+ Add step</button>
            </div>
          </div>

          {error && (
            <p role="alert" className="text-[0.82rem] text-heart bg-danger-bg rounded-xl px-3 py-2">{error}</p>
          )}

          <div className="flex gap-3 pt-1 border-t border-ink">
            <button
              type="button"
              onClick={requestClose}
              className="flex-1 border-2 border-ink rounded-xl py-3 text-[0.9rem] font-bold text-muted hover:bg-paper transition-all"
            >Cancel</button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 bg-accent text-ink border-2 border-ink shadow-pop press rounded-xl py-3 text-[0.9rem] font-bold hover:bg-accent-dk disabled:opacity-50 transition-all"
            >{saving ? 'Saving…' : isEdit ? 'Save changes' : 'Save Recipe'}</button>
          </div>

        </form>
      </div>
    </div>
  )
}

/**
 * What a line counts as, under its row — "Counts as: urad dal".
 *
 * The pantry and shopping list match on this, not on the prose, so it's shown
 * where you can check it while typing, and changed if it's wrong. Something
 * the app has never heard of says so plainly instead of guessing.
 */
function IngredientMatch({ ing, index, onPick }) {
  const [picking, setPicking] = useState(false)
  const [q, setQ] = useState('')
  const options = rankSuggestions(REGISTRY_NAMES, q, 6)

  if (picking) {
    return (
      <div className="col-span-3 sm:col-span-4 border-2 border-ink rounded-xl bg-card p-2 flex flex-col gap-1.5">
        <input
          autoFocus
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Search ingredients…"
          aria-label={`What ingredient ${index + 1} counts as`}
          className="w-full border-2 border-ink rounded-lg px-2.5 py-2 text-[0.85rem] bg-paper outline-none focus:border-accent-dk"
        />
        <div className="flex flex-wrap gap-1.5">
          {options.map(o => (
            <button key={o} type="button" onClick={() => { onPick(o); setPicking(false) }}
              className="min-h-[36px] px-3 rounded-full border-2 border-ink bg-paper text-[0.8rem] font-bold hover:bg-accent">{o}</button>
          ))}
          <button type="button" onClick={() => { onPick(''); setPicking(false) }}
            className="min-h-[36px] px-3 text-[0.8rem] font-bold text-muted underline">Keep as a new item</button>
        </div>
      </div>
    )
  }
  return (
    <p className="col-span-3 sm:col-span-4 -mt-1 text-[0.75rem] text-muted flex items-center gap-1.5 flex-wrap">
      {ing.id
        ? <>Counts as <span className="font-bold text-ink">{ing.id}</span></>
        : <>Not in the ingredient list yet</>}
      <button type="button" onClick={() => setPicking(true)}
        className="min-h-[32px] px-1 font-bold text-accent-dk underline underline-offset-2">
        {ing.id ? 'Change' : 'Pick a match'}
      </button>
    </p>
  )
}
