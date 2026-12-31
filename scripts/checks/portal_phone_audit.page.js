// portal_phone_audit.page.js: the measure of the whole Ops Portal phone audit (Fred, 2026-12-31: "do a full audit on the whole
// ops portal app, to see how it looks on the phone ... nothing overflows"). It runs IN THE PAGE, not in Node.
// How: copy it to an Ops Portal copy's public/__phone-audit.js (never committed), open that copy in the browser pane signed in,
// set the pane to a phone size, then in the page:
//   await import('/__phone-audit.js'); await __pa.all()          one page at 360, 390 and 430 px: what does not fit
//   await __pa.tour(['New job', 'Filter'])                      what opens over the page: fits? every button in reach?
// `faults` is the measure of old_apps_phone_width.mjs, word for word, with one more argument (where to look).
// It holds no client data and changes nothing: it reads the page, and presses only the openers you name.
// Steps and rules: the portal's docs/05-development.md "On a phone" and docs/06-rules.md "Look and feel".
const faults = (sheets, rootArg) => {
  const h = document.documentElement, cw = h.clientWidth, vh = h.clientHeight, root = rootArg ?? document.querySelector('main') ?? document.body, out = []
  const shown = (e) => { for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const c = getComputedStyle(n); if (c.visibility === 'hidden' || c.display === 'none' || Number(c.opacity) < 0.05) return false
    if (c.overflow !== 'visible') { const b = n.getBoundingClientRect(); if (b.width <= 1.5 && b.height <= 1.5) return false } } return true }
  const frame = (start) => { let l = -1e9, r = 1e9, t = -1e9, b = 1e9, by = null, kind = null
    for (let n = start; n && n !== h; n = n.parentElement) { const c = getComputedStyle(n), box = n.getBoundingClientRect()
      if (c.position === 'fixed') break
      if (c.overflowX !== 'visible') { const nl = box.left + n.clientLeft, nr = nl + n.clientWidth; if (nr < r) { r = nr; by = n; kind = c.overflowX } if (nl > l) l = nl }
      if (c.overflowY !== 'visible') { const nt = box.top + n.clientTop, nb = nt + n.clientHeight; if (nb < b) b = nb; if (nt > t) t = nt } }
    return { l, r, t, b, by, kind } }
  const scrolls = (k) => k === 'auto' || k === 'scroll'
  const pinned = (e) => { for (let n = e; n && n !== h; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return true; return false }
  if (h.scrollWidth > cw) out.push(`the page is ${h.scrollWidth} px wide on a ${cw} px screen`)
  const words = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n && words.length < 3000; n = walk.nextNode()) { const p = n.parentElement, text = n.nodeValue.trim(); if (!text || !p || p.closest('script, style, noscript') || !shown(p)) continue
    const own = getComputedStyle(p).overflowX !== 'visible' && p.scrollWidth > p.clientWidth + 1
    if (own && sheets && (/^\d{6}$/.test(text) || /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(text))) out.push(`"${text}" is shortened: it gets ${p.clientWidth} of ${p.scrollWidth} px`)
    const f = frame(p), rg = document.createRange(); rg.selectNodeContents(n)
    for (const fb of rg.getClientRects()) { if (fb.width < 1 || fb.height < 1) continue
      if (!own && f.by && !scrolls(f.kind) && fb.right > f.r + 1.5 && fb.left < f.r + 200) out.push(`"${text.slice(0, 40)}" is cut: ${Math.round(fb.right - f.r)} px hidden`)
      const v = { l: Math.max(fb.left, f.l), r: Math.min(fb.right, f.r), t: Math.max(fb.top, f.t), b: Math.min(fb.bottom, f.b) }
      if (v.r - v.l > 1 && v.b - v.t > 1) words.push({ ...v, p, pin: pinned(p), s: text.slice(0, 26) }) } }
  for (let i = 0; i < words.length && out.length < 40; i++) for (let j = i + 1; j < words.length; j++) { const a = words[i], b = words[j]; if (a.p === b.p || a.p.contains(b.p) || b.p.contains(a.p) || a.pin !== b.pin) continue
    const x = Math.min(a.r, b.r) - Math.max(a.l, b.l), y = Math.min(a.b, b.b) - Math.max(a.t, b.t); if (x > 2 && y > 3) out.push(`"${a.s}" is on top of "${b.s}" (${Math.round(x)} px)`) }
  for (const el of root.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=combobox], [role=switch]')) { if (!shown(el)) continue
    const b = el.getBoundingClientRect(); if (b.width < 1 || b.height < 1) continue; const f = frame(el.parentElement), name = (el.textContent.trim() || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName).replace(/\s+/g, ' ').slice(0, 30)
    if (f.by && !scrolls(f.kind) && b.right > f.r + 1.5 && b.left < f.r + 300) out.push(`"${name}" is hidden by a box: ${Math.round(b.right - f.r)} px`)
    else if (!f.by && b.right > cw + 0.5) out.push(`"${name}" is ${Math.round(b.right - cw)} px past the screen's right edge`) }
  return [...new Set(out)].slice(0, 14)
}

const more = () => {
  const h = document.documentElement, cw = h.clientWidth, out = { sideways: [], zoom: [], tiny: [], small: 0 }
  const shown = (e) => { const b = e.getBoundingClientRect(); if (b.width < 1 || b.height < 1) return false; for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const c = getComputedStyle(n); if (c.visibility === 'hidden' || c.display === 'none' || Number(c.opacity) < 0.05) return false } return true }
  const name = (el) => (el.getAttribute('aria-label') || el.textContent.trim() || el.getAttribute('placeholder') || el.tagName).replace(/\s+/g, ' ').slice(0, 28)
  for (const el of document.querySelectorAll('body *')) { const c = getComputedStyle(el)
    if ((c.overflowX === 'auto' || c.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 8 && shown(el)) out.sideways.push(`${name(el).slice(0, 22)}: ${el.scrollWidth} in ${el.clientWidth}`) }
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select')) { if (!shown(el)) continue
    const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 16) out.zoom.push(`${name(el)}: ${fs}px`) }
  for (const el of document.querySelectorAll('button, a[href], [role=button], [role=tab], [role=switch], [role=checkbox], [role=combobox], select, input:not([type=hidden])')) { if (!shown(el)) continue
    const b = el.getBoundingClientRect(); if (b.bottom < 0 || b.top > 6000) continue
    if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue // a link inside a sentence
    if (b.height < 28 || b.width < 28) out.tiny.push(`${name(el)}: ${Math.round(b.width)}x${Math.round(b.height)}`)
    else if (b.height < 36) out.small += 1 }
  out.nTiny = out.tiny.length; out.nZoom = out.zoom.length; out.nSide = out.sideways.length
  out.sideways = [...new Set(out.sideways)].slice(0, 6); out.zoom = [...new Set(out.zoom)].slice(0, 6); out.tiny = [...new Set(out.tiny)].slice(0, 8)
  out.cw = cw; out.iw = innerWidth; out.sw = h.scrollWidth; out.ph = h.scrollHeight
  return out
}

// Wait until the page has stopped changing: no loading bars, the same words three looks in a row. At most `max` ms.
const settle = async (max = 14000) => { const t0 = Date.now(); let last = -1, same = 0
  while (Date.now() - t0 < max) { await new Promise((r) => setTimeout(r, 450))
    const busy = document.querySelectorAll('[aria-busy="true"], .animate-pulse, [data-loading="true"]').length
    const len = document.body.innerText.length
    if (!busy && len === last && len > 200) { same += 1; if (same >= 3) break } else same = 0
    last = len }
  await document.fonts.ready
  return Date.now() - t0 }

window.__pa = {
  faults, more, settle,
  // What floats over the page: each window, sheet or menu with its box, whether it is taller or wider than the screen,
  // and every button or field in it that no finger can bring in sight (no box around it scrolls).
  floats() { const vw = document.documentElement.clientWidth, vh = innerHeight
    const all = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-radix-popper-content-wrapper] > *')].filter((d) => { const b = d.getBoundingClientRect(); return b.width > 0 && d.getAttribute('data-state') !== 'closed' })
    const tops = all.filter((d) => !all.some((o) => o !== d && o.contains(d)))
    return tops.map((d) => { const b = d.getBoundingClientRect(), out = { what: (d.getAttribute('role') || 'box') + ': ' + (d.innerText || '').trim().split('\n')[0].slice(0, 40), box: [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] }
      if (b.left < -0.5 || b.right > vw + 0.5) out.wide = 'past the screen by ' + Math.round(Math.max(-b.left, b.right - vw))
      if (b.top < -0.5 || b.bottom > vh + 0.5) out.tall = 'past the screen by ' + Math.round(Math.max(-b.top, b.bottom - vh))
      const lost = []
      for (const el of d.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=switch], [role=checkbox], [role=combobox], [role=menuitem], [role=option]')) { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue
        if (r.bottom <= vh + 0.5 && r.top >= -0.5 && r.right <= vw + 0.5 && r.left >= -0.5) continue
        let can = false; for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) { const c = getComputedStyle(n)
          if ((/(auto|scroll)/.test(c.overflowY) && n.scrollHeight > n.clientHeight + 1) || (/(auto|scroll)/.test(c.overflowX) && n.scrollWidth > n.clientWidth + 1)) { can = true; break } }
        if (!can) lost.push((el.textContent.trim() || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName).replace(/\s+/g, ' ').slice(0, 24)) }
      if (lost.length) out.outOfReach = lost.length + ': ' + [...new Set(lost)].slice(0, 5).join(' ; ')
      const f = faults(false, d); if (f.length) out.faults = f.slice(0, 5)
      const z = [...d.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select')].filter((el) => el.getBoundingClientRect().width > 0 && parseFloat(getComputedStyle(el).fontSize) < 16).length; if (z) out.zoomFields = z
      return out }) },
  // while the pane is not on screen no frame comes, so nothing that slides or fades ever arrives: switch that off
  still() { if (document.getElementById('pa-still')) return; const st = document.createElement('style'); st.id = 'pa-still'; st.textContent = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important}'; document.head.appendChild(st)
    const m = new Map(); let n = 1; window.requestAnimationFrame = (cb) => { const i = n++; m.set(i, setTimeout(() => { m.delete(i); cb(performance.now()) }, 16)); return i }; window.cancelAnimationFrame = (i) => { clearTimeout(m.get(i)); m.delete(i) } },
  // press something the way a finger or a mouse does (menus open on the press, not on the click)
  press(el) { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', view: window })) },
  find(text, root = document) { const all = [...root.querySelectorAll('button, a[href], [role=button], [role=tab], [role=menuitem], [role=combobox]')].filter((e) => e.getBoundingClientRect().width > 0)
    return all.find((e) => e.textContent.trim() === text || e.getAttribute('aria-label') === text) || all.find((e) => e.textContent.trim().startsWith(text)) },
  // open something by its words and say what floats then; an opener is never looked for inside a window that is already open
  async open(text, wait = 1100) { const within = [...document.querySelectorAll('[role=menu]')].filter((m) => m.getBoundingClientRect().width > 0).pop()
    const el = (within && this.find(text, within)) || [...document.querySelectorAll('button, a[href], [role=button], [role=tab], [role=combobox]')].filter((e) => e.getBoundingClientRect().width > 0 && !e.closest('[role=dialog], [role=alertdialog]')).find((e) => e.textContent.trim() === text || e.getAttribute('aria-label') === text || e.textContent.trim().startsWith(text))
    if (!el) return { missing: text }
    this.still(); el.scrollIntoView({ block: 'center' }); const before = this.floats().length; el.click(); await new Promise((r) => setTimeout(r, 450))
    if (this.floats().length === before) el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', view: window })) // a menu opens on the press
    await new Promise((r) => setTimeout(r, wait)); scrollTo(0, 0)
    return this.floats() },
  async tour(names) { const out = {}; for (const name of names) { await this.shut(); const path = Array.isArray(name) ? name : [name]; let got
      for (const step of path) got = await this.open(step, 1300)
      out[path.join(' > ')] = Array.isArray(got) ? got.map((g) => { const o = { box: g.box.join(',') }; for (const k of ['wide', 'tall', 'outOfReach', 'faults', 'zoomFields']) if (g[k]) o[k] = g[k]; return g.what.slice(0, 30) + ' ' + JSON.stringify(o) }) : got }
    await this.shut(); return out },
  async shut() { for (let i = 0; i < 4; i++) { const open = this.floats().length; if (!open) break
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 500)) }
    return this.floats().map((x) => x.what) },
  // The same page at other widths, in a box of that width beside the screen (its own copy of the app, same sign-in):
  // 360 first, then the box is made 430 wide without loading again. Short answers only.
  async narrow(widths = [360, 430]) { const f = document.createElement('iframe'); f.src = location.href
    f.style.cssText = 'position:fixed;left:-3000px;top:0;border:0;height:780px;width:' + widths[0] + 'px'
    document.body.appendChild(f); const out = []
    try { await new Promise((ok, no) => { f.onload = ok; setTimeout(() => no(new Error('the box did not load')), 20000) })
      const w = f.contentWindow; await w.eval("import('/__phone-audit.js')")
      for (const [i, width] of widths.entries()) { if (i) { f.style.width = width + 'px'; await new Promise((r) => setTimeout(r, 700)) }
        out.push(await w.__pa.look({ brief: true, settle: i === 0 })) } }
    catch (e) { out.push({ error: String(e.message || e).slice(0, 120) }) } finally { f.remove() }
    return out },
  // one page, three widths: the look at this width, then the two others
  async all(opt = {}) { const r = await this.look(opt); const others = await this.narrow(); scrollTo(0, 0)
    // short: only what is worth reading
    const o = { at: r.at, ph: r.ph }
    if (r.sw !== r.w) o.wide = r.sw + ' on ' + r.w
    for (const k of ['faults', 'inTop', 'over', 'sideways', 'zoom']) if (r[k].length) o[k] = r[k]
    if (r.nTiny) o.tiny = r.nTiny + ': ' + r.tiny.slice(0, opt.tiny ?? 3).join(' ; ')
    if (opt.tabs) o.tabs = r.tabs
    if (opt.links) o.links = r.links
    others.forEach((x, i) => { const bad = x.error || (x.sw !== x.w ? x.sw + ' on ' + x.w : '') ; const fl = [...(x.faults || []), ...(x.inTop || []), ...(x.over || [])]
      if (bad || fl.length) o['at' + [360, 430][i]] = [bad, ...fl].filter(Boolean) })
    return o },
  // one look: everything that does not fit, in a few lines
  async look(opt = {}) { const waited = opt.settle === false ? 0 : await settle(opt.max)
    const f = faults(Boolean(opt.sheets)), m = more()
    // what floats over the page (a window, a drawer, a menu) sits outside <main>: measure inside the top one too
    const tops = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].filter((d) => d.getBoundingClientRect().width > 0 && d.getAttribute('data-state') !== 'closed')
    const inTop = tops.length ? faults(false, tops[tops.length - 1]) : []
    const floats = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-vaul-drawer]')].filter((d) => d.getBoundingClientRect().width > 0)
    const over = floats.map((d) => { const b = d.getBoundingClientRect(); return `${d.getAttribute('role') || 'drawer'} ${Math.round(b.left)}..${Math.round(b.right)} x ${Math.round(b.top)}..${Math.round(b.bottom)}${b.right > m.cw + 0.5 || b.left < -0.5 ? ' WIDER THAN THE SCREEN' : ''}${b.bottom > innerHeight + 0.5 ? ' taller than the screen' : ''}` })
    if (opt.brief) return { w: m.cw, sw: m.sw, faults: f, inTop, over: over.filter((o) => /WIDER|taller/.test(o)), nSide: m.nSide }
    return { at: location.pathname + location.search, w: m.cw, iw: m.iw, sw: m.sw, ph: m.ph, waited, faults: f, sideways: m.sideways, inTop, zoom: m.zoom, nZoom: m.nZoom, tiny: m.tiny, nTiny: m.nTiny, small: m.small, over, tabs: [...document.querySelectorAll('[role=tab]')].filter((x) => x.getBoundingClientRect().width > 0).map((x) => x.textContent.trim().slice(0, 18)).slice(0, 14), links: [...new Set([...document.querySelectorAll('main a[href^="/"]')].map((a) => a.getAttribute('href')).filter((x) => /\d/.test(x)))].slice(0, 5) } },
}
