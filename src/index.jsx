import { h, render } from 'preact'
import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from 'preact/hooks'

import * as C from './outline-core.js'

// The outline rules (new lines, split, join, move, clones that share their lines,
// marks, levels) live in outline-core.js, a copy of tools/more-outliner-core.js in
// the rcn repo, so this item and the full MORE page behave the same way.

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

// ─── Caret helpers ───────────────────────────────────────────────────────────

function textBefore(el) {
  const sel = window.getSelection()
  if (!sel.rangeCount) return ''
  const r = document.createRange()
  r.setStart(el, 0)
  const c = sel.getRangeAt(0)
  try { r.setEnd(c.startContainer, c.startOffset) } catch (e) { return '' }
  return r.toString()
}
function textAfter(el) {
  const sel = window.getSelection()
  if (!sel.rangeCount) return ''
  const c = sel.getRangeAt(0)
  const r = document.createRange()
  try { r.setStart(c.endContainer, c.endOffset) } catch (e) { return '' }
  r.setEnd(el, el.childNodes.length)
  return r.toString()
}
function htmlOf(range) { const d = document.createElement('div'); d.appendChild(range.cloneContents()); return d.innerHTML }
function splitHtml(el) {
  const c = window.getSelection().getRangeAt(0)
  const b = document.createRange(); b.setStart(el, 0); b.setEnd(c.startContainer, c.startOffset)
  const a = document.createRange(); a.setStart(c.endContainer, c.endOffset); a.setEnd(el, el.childNodes.length)
  return [htmlOf(b), htmlOf(a)]
}
function collapsed() { const s = window.getSelection(); return s.rangeCount && s.getRangeAt(0).collapsed }
function setCaret(el, where) {
  const sel = window.getSelection()
  const r = document.createRange()
  if (where && where.to > where.from) { C.chooseIn(el, where.from, where.to); return }   // words chosen, not just a place
  if (where === 'start') { r.setStart(el, 0); r.collapse(true) }
  else if (typeof where !== 'number') { r.selectNodeContents(el); r.collapse(false) }
  else {
    let left = where, done = false
    const walk = (node) => {
      if (done) return
      if (node.nodeType === 3) {
        if (left <= node.textContent.length) { r.setStart(node, left); done = true; return }
        left -= node.textContent.length
      } else node.childNodes.forEach(walk)
    }
    walk(el)
    if (!done) { r.selectNodeContents(el); r.collapse(false) } else r.collapse(true)
  }
  sel.removeAllRanges(); sel.addRange(r)
}
// How many letters of el come before the point (x, y) on screen: where a click lands in a line's words.
function offsetAt(el, x, y) {
  let node = null, off = 0
  if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (r) { node = r.startContainer; off = r.startOffset } }
  else if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { node = p.offsetNode; off = p.offset } }
  if (!node || !el.contains(node)) return 'end'
  const r = document.createRange()
  r.setStart(el, 0)
  try { r.setEnd(node, off) } catch (e) { return 'end' }
  return r.toString().length
}
function caretEdge(el, which) {
  const sel = window.getSelection()
  if (!sel.rangeCount) return true
  const rects = sel.getRangeAt(0).getClientRects()
  if (!rects.length) return true
  const box = el.getBoundingClientRect()
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 20
  const rc = which === 'top' ? rects[0] : rects[rects.length - 1]
  return which === 'top' ? rc.top - box.top < lh * 0.9 : box.bottom - rc.bottom < lh * 0.9
}

// ─── Single node component ───────────────────────────────────────────────────

// The outline style MORE sent with → Wiki Item (Harvard, legal 1.1, bullets…), or a rule's own label for a branch.
// Worked out for the whole outline by C.lineLabels, the same as in MORE, so mixed styles come out the same.

// Keep the cursor where it is when a box or dot on the line is clicked.
const stay = e => e.preventDefault()

// ⌥Y: highlight in the last color used, as in MORE.
const isHighlightKey = e => e.code === 'KeyY' && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey
const lastHighlight = () => { try { return C.hexOf(localStorage.getItem('more-highlight')) } catch (e) { return '' } }

function Node({ node, x }) {
  const label = x.labels[node.id] || { text: '' }
  const status = C.statusOf(node.status)
  const boxes = x.boxCounts[node.id]
  const colors = x.colorCounts[node.id]
  const isExpanded = x.expanded[node.id] !== false
  const hasChildren = node.children && node.children.length > 0
  const isEditing = x.editingId === node.id
  const isSelected = !isEditing && x.selected.includes(node.id)
  const isClone = node.cloneId !== null && node.cloneId !== undefined
  return (
    <div class="rcn-node">
      <div
        class={'rcn-node-row' + (isSelected ? ' rcn-node-selected' : '') + (node.mark ? ' rcn-node-marked' : '') + (node.check === 'done' ? ' rcn-node-done' : '')}
        tabIndex={isSelected ? 0 : -1}
        data-row-id={node.id}
        onMouseDown={e => { if (!isEditing && (e.shiftKey || e.metaKey || e.ctrlKey)) e.preventDefault() }}
        onClick={e => {
          e.stopPropagation()
          if (isEditing) return
          if (e.target.closest('.rcn-node-text a[href]')) return   // a click on a link opens it
          if (e.shiftKey || e.metaKey || e.ctrlKey) { x.onSelect(node.id, e.shiftKey ? 'range' : 'toggle'); return }
          // A click on the words puts the cursor where it landed; a click beside them picks the whole line.
          const words = e.target.closest('.rcn-node-text')
          // Words chosen by dragging stay chosen.
          if (words && node.text) x.onEditAt(node.id, C.rangeIn(words) || offsetAt(words, e.clientX, e.clientY))
          else if (words) x.onEditAt(node.id, 'end')
          else x.onSelect(node.id, 'one')
        }}
        onKeyDown={e => x.onRowKeyDown(e)}
      >
        <span
          class={'rcn-toggle' + (hasChildren ? '' : ' rcn-toggle-leaf')}
          onClick={e => { e.stopPropagation(); if (hasChildren) x.onToggle(node.id); else x.onSelect(node.id, 'one') }}
        >
          {hasChildren ? (isExpanded ? '▾' : '▸') : '·'}
        </span>
        {label.text && <span class="rcn-label">{label.text}</span>}
        {node.check && <input type="checkbox" class="rcn-box" tabIndex={-1} checked={node.check === 'done'} aria-label={C.plain(node.text) || 'blank line'}
          title="Click to check or uncheck (⌥X)" onMouseDown={stay} onClick={e => e.stopPropagation()} onChange={() => x.onLine('check', node.id)} />}
        {status && <button type="button" class="rcn-dot" tabIndex={-1} style={{ background: status.color, color: status.ink }} aria-label={x.statusWord(status.id)}
          title={x.statusWord(status.id) + '. Click for the next color (⌥S).'} onMouseDown={stay} onClick={e => { e.stopPropagation(); x.onLine('status', node.id) }}>{status.sign}</button>}
        {node.mark && <span class="rcn-mark" title="Marked">✔</span>}
        {isClone && <span class="rcn-clone" title="A clone: every copy shares these words and the lines under them. ⌥J goes to the next copy.">⚡</span>}

        {isEditing ? (
          <span
            key={'edit-' + node.id}
            ref={x.editRef}
            class="rcn-node-edit"
            contenteditable
            data-edit-id={node.id}
            dangerouslySetInnerHTML={{ __html: node.text }}
            onKeyDown={e => x.onEditKeyDown(e, node)}
            onBlur={e => x.onBlurEdit(node.id, e.currentTarget.innerHTML)}
          />
        ) : (
          <span
            key={'text-' + node.id}
            class="rcn-node-text"
            dangerouslySetInnerHTML={{ __html: node.text || '<em style="color:#aaa">empty</em>' }}
          />
        )}
        {colors && C.STATUSES.filter(s => colors[s.id]).map(s => <span key={s.id} class="rcn-count" style={{ color: s.text }} title={colors[s.id] + ' under this line: ' + x.statusWord(s.id)}>{s.sign} {colors[s.id]}</span>)}
        {boxes && <span class={'rcn-count rcn-count-boxes' + (boxes.done === boxes.total ? ' rcn-count-all' : '')} title="Boxes checked under this line">{boxes.done} of {boxes.total}</span>}
      </div>

      {x.commentEdit === node.id ? (
        <textarea
          class="rcn-comment rcn-comment-edit"
          data-comment-id={node.id}
          rows={Math.max(1, (node.comment || '').split('\n').length)}
          placeholder="Comment"
          ref={el => { if (el && !el.dataset.opened) { el.dataset.opened = '1'; el.value = node.comment || ''; el.focus(); el.selectionStart = el.selectionEnd = el.value.length } }}
          onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); e.currentTarget.blur() } else if (isHighlightKey(e)) { e.preventDefault(); x.onHighlight() } }}
          onInput={e => { e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = e.currentTarget.scrollHeight + 'px' }}
          onBlur={e => x.onCommentDone(node.id, e.currentTarget.value)}
          onClick={e => e.stopPropagation()}
        />
      ) : x.showComments && node.comment && !node.commentHidden && (
        <div class="rcn-comment" data-comment-id={node.id} title="Click to change the comment" onClick={e => { e.stopPropagation(); if (!C.rangeIn(e.currentTarget)) x.onCommentEdit(node.id) }}
          dangerouslySetInnerHTML={{ __html: C.paintHtml(C.escapeHtml(node.comment), node.commentMarks) }} />
      )}

      {hasChildren && isExpanded && (
        <div class="rcn-children">
          {node.children.map(child => <Node key={child.id} node={child} x={x} />)}
        </div>
      )}
    </div>
  )
}

// ─── Size ────────────────────────────────────────────────────────────────────
// Default: as wide as the page, as tall as the outline. Dragged: { w, h }, either one may be missing.
// Each reader's size stays in their own browser; it is never written to the page.

const MIN_W = 260, MIN_H = 160
const sizeKey = id => 'rcn-outliner-size-' + id
const savedSize = id => { try { return JSON.parse(localStorage.getItem(sizeKey(id))) || {} } catch (e) { return {} } }
const keepSize = (id, size) => { try { if (size.w || size.h) localStorage.setItem(sizeKey(id), JSON.stringify(size)); else localStorage.removeItem(sizeKey(id)) } catch (e) {} }
const widest = () => Math.max(MIN_W, window.innerWidth - 80)

// An outline dragged wider than the wiki page widens the page with it (the widest outline on the page decides).
function fitPage(root) {
  const page = root && root.closest('.page')
  if (!page) return
  page.style.removeProperty('width')
  const need = Math.max(0, ...[...page.querySelectorAll('.rcn-outliner-root[data-width]')].map(r => {
    const column = r.parentElement.getBoundingClientRect().width
    return +r.dataset.width > column ? page.offsetWidth + +r.dataset.width - column : 0
  }))
  if (need) page.style.width = Math.ceil(need) + 'px'
}

// ─── Main plugin component ───────────────────────────────────────────────────

const MORE_URL = window.location.hostname === 'localhost'
  ? 'http://localhost:8765/tools/more-outliner.html'
  : 'https://marc.relocalizecreativity.net/assets/Drag/more-outliner.html'
const WINDOW_NAME = 'rcn-outliner'
// Items just made from the + menu, which open with the cursor in their first line.
const startTyping = new Set()

function OutlinerPlugin({ item, $item }) {
  const [outline, setOutline] = useState(() => C.normalize(item.outline))
  const [title, setTitle] = useState(() => item.outlineTitle || '')
  const [outlineStyle, setOutlineStyle] = useState(() => item.outlineStyle || 'default')
  const [docRules, setDocRules] = useState(() => item.docRules || [])
  const [statusWords, setStatusWords] = useState(() => item.statusWords || {})   // this outline's own words for the colors, typed in MORE
  // item.startFolded: the top lines open closed, and one click shows everything under a line
  const [expanded, setExpanded] = useState(() => item.startFolded ? Object.fromEntries((item.outline || []).filter(n => n.children && n.children.length).map(n => [n.id, false])) : {})
  const [selected, setSelected] = useState([])
  const [editingId, setEditingId] = useState(() => startTyping.has(item.id) && item.outline && item.outline[0] ? item.outline[0].id : null)
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState('')
  // Comments: the line whose comment is being written, and whether comments show at all (this view only).
  const [commentEdit, setCommentEdit] = useState(null)
  const [showComments, setShowComments] = useState(true)
  const [hlColor, setHlColor] = useState(() => lastHighlight() || C.HIGHLIGHTS[0][1])
  const [hlOpen, setHlOpen] = useState(false)
  const hlTarget = useRef(null)
  const [size, setSize] = useState(() => savedSize(item.id))
  const [full, setFull] = useState(false)          // never kept: a page should not open covered
  const editRef = useRef(null)
  const containerRef = useRef(null)
  const saveTimer = useRef(null)
  const $itemRef = useRef($item)
  const anchorRef = useRef(null)
  const endRef = useRef(null)
  const focusReq = useRef(null) // { edit: id, caret } or { select: id }
  if (startTyping.has(item.id) && editingId != null && !focusReq.current) {
    startTyping.delete(item.id)
    focusReq.current = { edit: editingId, caret: 'end' }
  }
  const keyRef = useRef(null)

  const say = (m) => { setNotice(m); setTimeout(() => setNotice(''), 3500) }

  // After each change, put the cursor or the picked line where it belongs —
  // straight after the update, before the next key can arrive.
  useLayoutEffect(() => {
    // A request waits until its line is on screen (a click and a double-click
    // can both be in flight).
    const req = focusReq.current
    if (!req) return
    if (req.edit != null) {
      const el = editRef.current
      if (!el || el.dataset.editId !== String(req.edit)) return
      focusReq.current = null
      el.focus()
      setCaret(el, req.caret === undefined ? 'end' : req.caret)
    } else if (req.select != null) {
      // Look in the item as it is on the page: the wiki can draw an item more than once,
      // and an earlier drawing's container is no longer on the page.
      const sel = `[data-row-id="${window.CSS.escape(String(req.select))}"]`
      const scopes = [containerRef.current, $item && $item[0]].filter(Boolean)
      const row = scopes.map(el => el.querySelector(sel)).find(r => r && r.isConnected)
      if (!row) return
      focusReq.current = null
      row.focus()
      // the line that was being typed in can take the focus with it as it closes
      // and the wiki focuses its page after a click on it, so take the keys back if they went elsewhere.
      const back = () => {
        const a = document.activeElement
        if (row.isConnected && (!a || a === document.body || !row.closest('.rcn-outliner-root').contains(a))
            && (!a || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) row.focus()
      }
      setTimeout(back, 0); setTimeout(back, 120)
    }
  })

  // Debounced save via FedWiki's native pageHandler.put
  const persist = useCallback(() => {
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      try {
        const $page = $itemRef.current.parents('.page:first')
        wiki.pageHandler.put($page, { type: 'edit', id: item.id, item: item })
      } catch (e) {
        console.warn('[rcn-outliner] save failed:', e)
      }
    }, 600)
  }, [item])

  const commit = (next) => {
    if (!next || next === outline) return
    setOutline(next)
    item.outline = next
    item.outlineTitle = title
    setDirty(true)
    persist()
  }

  const editLine = (id, caret) => { setSelected([id]); setEditingId(id); focusReq.current = { edit: id, caret } }
  const pickLines = (ids, end) => { setEditingId(null); setSelected(ids); focusReq.current = { select: end != null ? end : ids[ids.length - 1] } }

  // The outline as it stands, with the line being typed in saved into it.
  const current = () => {
    if (editingId != null && editRef.current) return C.setText(outline, editingId, editRef.current.innerHTML)
    return outline
  }
  const targets = () => editingId != null ? [editingId] : selected
  const caretNow = () => editRef.current ? textBefore(editRef.current).length : 'end'

  const vis = () => C.visibleIds(outline, expanded)

  // Commands shared by typing and picked lines.
  const run = (cmd, only) => {
    const ids = only || targets()
    if (!ids.length) { if (cmd === 'box' || cmd === 'status') say('Click a line first.'); return }
    const base = current()
    const keep = () => { if (editingId != null) focusReq.current = { edit: editingId, caret: caretNow() }; else if (!only) focusReq.current = { select: endRef.current || ids[ids.length - 1] } }
    switch (cmd) {
      case 'indent': keep(); commit(C.indent(base, ids)); setExpanded(e => { const n = { ...e }; ids.forEach(id => { const h = C.find(base, id); if (h && h.index > 0) n[h.siblings[h.index - 1].id] = true }); return n }); break
      case 'outdent': keep(); commit(C.outdent(base, ids)); break
      case 'up': keep(); commit(C.move(base, ids, 'up')); break
      case 'down': keep(); commit(C.move(base, ids, 'down')); break
      case 'promote': keep(); commit(C.promote(base, ids)); break
      case 'comment': {
        // ⌥C, as in MORE: a line with a comment hides or shows it; a line without one gets an empty one to write in.
        const h = C.find(base, ids[0])
        if (!h) break
        if (h.node.comment) { keep(); commit(C.setFields(base, ids[0], { commentHidden: !h.node.commentHidden })); if (!showComments) setShowComments(true) }
        else { commit(base); setEditingId(null); setSelected([ids[0]]); setShowComments(true); setCommentEdit(ids[0]) }
        break
      }
      case 'mark': { keep(); const h = C.find(base, ids[0]); commit(C.setMarks(base, ids, h ? !h.node.mark : true)); break }
      // Check boxes and status colors, as in MORE: ⌥B puts a box on or takes it off, ⌥X checks it, ⌥S goes to the next color.
      case 'box': {
        const h = C.find(base, ids[0]); if (!h) break
        keep(); commit(h.node.check ? C.setChecks(base, ids, null) : C.setChecks(base, ids.filter(id => { const n = C.find(base, id); return n && !n.node.check }), 'open'))
        break
      }
      case 'check': { const h = C.find(base, ids[0]); if (!h) break; keep(); commit(C.setChecks(base, ids, h.node.check === 'open' ? 'done' : 'open')); break }
      case 'status': { const h = C.find(base, ids[0]); if (!h) break; keep(); commit(C.setStatus(base, ids, C.nextStatus(h.node.status))); break }
      case 'clone': { const r = C.cloneLines(base, ids); if (r.refused) say('A clone cannot go inside a copy of itself.'); else { keep(); commit(r.tree); say('Clone made: change one copy and every copy changes.') } break }
      case 'unclone': keep(); commit(C.unclone(base, ids)); break
      case 'nextClone': {
        const n = C.nextClone(base, ids[0])
        if (!n) { say('This line is not a clone.'); break }
        commit(base); setExpanded(e => C.reveal(base, e, [n])); editingId != null ? editLine(n, 'end') : pickLines([n])
        break
      }
      case 'toggle': keep(); commit(base); setExpanded(e => { const n = { ...e }; ids.forEach(id => { n[id] = e[id] === false }); return n }); break
      case 'remove': {
        const v = vis(), i = v.indexOf(C.topmost(base, ids)[0])
        const next = C.remove(base, ids)
        commit(next)
        const stay = v.slice(0, Math.max(0, i)).reverse().find(id => C.find(next, id))
        if (stay) pickLines([stay]); else { setSelected([]); setEditingId(null) }
        break
      }
      default: break
    }
  }

  // ── Highlight: words chosen in a line or a comment, or else the picked lines ──
  const highlightTarget = () => {
    const root = containerRef.current, box = document.activeElement
    if (box && root && root.contains(box) && box.matches('textarea.rcn-comment-edit')) {
      const from = box.selectionStart, to = box.selectionEnd
      return to > from ? { kind: 'comment', id: commentEdit, from, to } : null
    }
    if (editingId != null && editRef.current) {
      const r = C.rangeIn(editRef.current)
      return r ? { kind: 'line', id: editingId, ...r } : null
    }
    const sel = window.getSelection(), at = sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null
    const el = at && (at.nodeType === 1 ? at : at.parentElement), host = el && el.closest('.rcn-comment[data-comment-id]')
    const r = host && root && root.contains(host) && C.rangeIn(host)
    if (r) return { kind: 'comment', id: host.dataset.commentId, ...r }
    return selected.length ? { kind: 'lines', ids: selected.slice() } : null
  }
  // color null takes the highlight off. toggle: the same color a second time takes it off too.
  const highlight = (color, target, toggle) => {
    const t = target || highlightTarget()
    if (!t) { say('Choose some words first, or press Esc to pick the whole line.'); return }
    if (color) { setHlColor(color); try { localStorage.setItem('more-highlight', color) } catch (e) {} }
    let base = current()
    const box = document.activeElement
    if (t.kind === 'comment' && box && box.matches('textarea.rcn-comment-edit')) {
      // Keep what was just typed, then close the comment so the highlight shows.
      base = C.setFields(base, commentEdit, { comment: box.value.replace(/\s+$/, ''), commentHidden: false })
      setCommentEdit(null)
    }
    if (t.kind === 'line' && editingId === t.id && box === editRef.current) focusReq.current = { edit: t.id, caret: { from: t.from, to: t.to } }
    if (t.kind === 'lines' && !(box && box.matches('input'))) focusReq.current = { select: endRef.current != null && t.ids.includes(endRef.current) ? endRef.current : t.ids[t.ids.length - 1] }
    commit(C.highlightIn(base, t, color, toggle))
  }
  const pickHighlight = (color) => { highlight(color); setHlOpen(false) }

  // ⌥ keys (Option on a Mac, Alt elsewhere): the MORE commands
  const altKeys = (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey) return false
    if (isHighlightKey(e)) { highlight(hlColor, null, true); return true }
    const digit = /^Digit(\d)$/.exec(e.code)
    if (digit) { setExpanded(C.expandToLevel(outline, +digit[1])); return true }
    const map = { KeyP: 'promote', KeyM: 'mark', KeyK: 'clone', KeyJ: 'nextClone', KeyU: 'unclone', Period: 'toggle', KeyC: 'comment', KeyB: 'box', KeyX: 'check', KeyS: 'status' }
    if (map[e.code]) { run(map[e.code]); return true }
    return false
  }
  const modMove = (e) => e.shiftKey && (IS_MAC ? e.metaKey : e.ctrlKey)

  // Keys while typing in a line
  const onEditKeyDown = (e, node) => {
    const el = editRef.current
    if (!el) return
    e.stopPropagation()
    if (e.key === 'Tab') return // the window handler below takes Tab
    if (altKeys(e)) { e.preventDefault(); return }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && modMove(e)) { e.preventDefault(); run(e.key === 'ArrowUp' ? 'up' : 'down'); return }
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); document.execCommand('insertLineBreak'); return }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      const [b, a] = splitHtml(el)
      const r = C.split(C.setText(outline, node.id, el.innerHTML), node.id, b, a, expanded)
      commit(r.tree)
      if (r.above) editLine(node.id, 'start'); else editLine(r.id, 'start')
      return
    }
    if (e.key === 'Backspace' && collapsed() && textBefore(el) === '') {
      const empty = !C.plain(el.innerHTML).trim()
      if (empty && !node.children.length) {
        e.preventDefault()
        const v = vis(), i = v.indexOf(node.id)
        commit(C.remove(outline, [node.id]))
        if (i > 0) editLine(v[i - 1], 'end'); else { setEditingId(null); setSelected([]) }
        return
      }
      const r = C.joinUp(C.setText(outline, node.id, el.innerHTML), node.id, expanded)
      if (r) { e.preventDefault(); commit(r.tree); editLine(r.id, r.caret) }
      return
    }
    if (e.key === 'Delete' && collapsed() && textAfter(el) === '') {
      const at = C.plain(el.innerHTML).length
      const r = C.joinDown(C.setText(outline, node.id, el.innerHTML), node.id, expanded)
      if (r) { e.preventDefault(); commit(r.tree); editLine(r.id, at) }
      return
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const up = e.key === 'ArrowUp'
      if (!(e.metaKey || caretEdge(el, up ? 'top' : 'bottom'))) return
      const v = vis(), i = v.indexOf(node.id), j = up ? i - 1 : i + 1
      if (e.shiftKey) {
        e.preventDefault(); commit(C.setText(outline, node.id, el.innerHTML))
        const row = el.closest('.rcn-node-row')
        if (row) row.focus()
        anchorRef.current = node.id
        const other = j >= 0 && j < v.length ? v[j] : node.id
        endRef.current = other
        pickLines(other === node.id ? [node.id] : (up ? [other, node.id] : [node.id, other]), other)
        return
      }
      if (j < 0 || j >= v.length) return
      e.preventDefault()
      commit(C.setText(outline, node.id, el.innerHTML))
      editLine(v[j], up ? 'end' : 'start')
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      commit(C.setText(outline, node.id, el.innerHTML))
      const row = el.closest('.rcn-node-row')
      if (row) row.focus() // hand the keys to the line itself before its typing box closes
      anchorRef.current = node.id; endRef.current = node.id
      pickLines([node.id])
    }
  }

  // Keys while whole lines are picked
  const onRowKeyDown = (e) => {
    if (editingId != null || !selected.length) return
    if (e.key === 'Tab') return
    e.stopPropagation()
    if (altKeys(e)) { e.preventDefault(); return }
    const v = vis()
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && modMove(e)) { e.preventDefault(); run(e.key === 'ArrowUp' ? 'up' : 'down'); return }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const end = endRef.current != null && selected.includes(endRef.current) ? endRef.current : selected[selected.length - 1]
      const j = Math.min(v.length - 1, Math.max(0, v.indexOf(end) + (e.key === 'ArrowUp' ? -1 : 1)))
      endRef.current = v[j]
      if (e.shiftKey) {
        const a = v.indexOf(anchorRef.current != null && v.includes(anchorRef.current) ? anchorRef.current : selected[0])
        pickLines(v.slice(Math.min(a, j), Math.max(a, j) + 1), v[j])
      } else { anchorRef.current = v[j]; pickLines([v[j]]) }
      return
    }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); editLine(selected[0], 'end'); return }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); run('remove'); return }
    if (e.key === 'Escape') { e.preventDefault(); setSelected([]); return }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // typing on a picked line starts editing it, adding to its end
      e.preventDefault()
      const ch = e.key
      editLine(selected[0], 'end')
      setTimeout(() => document.execCommand('insertText', false, ch), 0)
    }
  }

  keyRef.current = { run, editingId, selected, containerRef, outline }

  // Window-level capture handler: Tab must be caught before the browser moves focus.
  useEffect(() => {
    const onCapture = (e) => {
      if (e.key !== 'Tab') return
      const k = keyRef.current
      const active = document.activeElement
      if (!k.containerRef.current || !k.containerRef.current.contains(active)) return
      if (active && active.tagName === 'TEXTAREA') return  // Tab inside a comment stays there
      if (k.editingId == null && !k.selected.length) return
      e.preventDefault()
      e.stopImmediatePropagation()
      k.run(e.shiftKey ? 'outdent' : 'indent')
    }
    window.addEventListener('keydown', onCapture, { capture: true })
    return () => window.removeEventListener('keydown', onCapture, { capture: true })
  }, [])

  const onSelect = (id, how) => {
    const v = vis()
    if (how === 'range' && anchorRef.current != null && v.includes(anchorRef.current)) {
      const a = v.indexOf(anchorRef.current), b = v.indexOf(id)
      pickLines(v.slice(Math.min(a, b), Math.max(a, b) + 1), id)
    } else if (how === 'toggle') {
      const next = selected.includes(id) ? selected.filter(s => s !== id) : selected.concat([id])
      anchorRef.current = id
      pickLines(next.length ? next : [id], id)
    } else { anchorRef.current = id; pickLines([id], id) }
    endRef.current = id
  }

  // + Comment: open the line's comment to write in: a new empty one, or the one it has (shown again if hidden).
  const addComment = () => {
    const ids = targets()
    if (!ids.length) { say('Click a line first, then + Comment.'); return }
    const base = current()
    const h = C.find(base, ids[0])
    if (!h) return
    commit(h.node.commentHidden ? C.setFields(base, ids[0], { commentHidden: false }) : base)
    setEditingId(null); setSelected([ids[0]]); setShowComments(true); setCommentEdit(ids[0])
  }

  const onBlurEdit = (id, html) => {
    // leaving the line (clicking elsewhere): keep the words, stop editing.
    // keyRef holds the newest state, so a blur that comes from our own key
    // handling (the line was split, joined or moved) is ignored.
    const k = keyRef.current
    if (k.editingId !== id) return
    const hit = C.find(k.outline, id)
    if (!hit || hit.node.text === html) { setTimeout(() => { if (!(editRef.current && document.activeElement === editRef.current)) setEditingId(cur => cur === id ? null : cur) }, 0); return }
    const next = C.setText(k.outline, id, html)
    setTimeout(() => {
      if (editRef.current && document.activeElement === editRef.current) return
      setEditingId(cur => cur === id ? null : cur)
    }, 0)
    commit(next)
  }

  const handleAddRoot = () => {
    const r = C.newLineAtEnd(current(), '')
    commit(r.tree)
    editLine(r.id, 'end')
  }

  // Listen for round-trip from MORE popup
  // Every outline on the page hears MORE, so each checks that the save is for it: the item MORE was opened from.
  // A page and its forked copy can show the same item; then it is the one whose MORE button was clicked.
  const isForMe = (itemId) => {
    const p = window._rcnOutlinerPending
    if (itemId && itemId !== item.id) return false
    if (!p) return true
    if (p.item.id !== item.id) return !!itemId
    const from = p.$item && p.$item[0]
    return !from || !from.isConnected || from === $itemRef.current[0]
  }
  useEffect(() => {
    const handler = (event) => {
      if (!event.data || event.data.toolType !== 'rcn-outliner') return
      if (event.data.action === 'saveOutline') {
        if (!isForMe(event.data.itemId)) return
        const newOutline = C.normalize(event.data.outline || [])
        const newTitle = event.data.title || ''
        setOutline(newOutline)
        setTitle(newTitle)
        item.outline = newOutline
        item.outlineTitle = newTitle
        if (event.data.style) { item.outlineStyle = event.data.style; setOutlineStyle(event.data.style) }
        if (Array.isArray(event.data.docRules)) {
          if (event.data.docRules.length) item.docRules = event.data.docRules; else delete item.docRules
          setDocRules(event.data.docRules)
        }
        if (event.data.statusWords) {
          if (Object.keys(event.data.statusWords).length) item.statusWords = event.data.statusWords; else delete item.statusWords
          setStatusWords(event.data.statusWords)
        }
        persist()
      }
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [item, persist])

  const openInMore = useCallback(() => {
    const popup = window.open(MORE_URL, WINDOW_NAME, 'popup,height=820,width=1440')
    if (popup) popup.focus()
    // MORE fires outlinerReady; the global listener below answers it with this item.
    window._rcnOutlinerPending = { item, $item: $itemRef.current }
  }, [item])

  const width = size.w ? Math.min(size.w, widest()) : 0
  useLayoutEffect(() => { fitPage(containerRef.current) }, [width])
  // Full uses the browser's top layer, so nothing on the wiki page can cover it or cut it off.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!full || !el) return
    if (el.showPopover) { el.setAttribute('popover', 'manual'); try { el.showPopover() } catch (e) {} }
    // Esc first leaves the words, then the picked line; with nothing picked it leaves Full.
    const onKey = e => { if (e.key === 'Escape' && !e.defaultPrevented) setFull(false) }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); el.removeAttribute('popover') }
  }, [full])
  const changeSize = (next) => { setSize(next); keepSize(item.id, next) }
  const startResize = (e) => {
    if (e.button) return
    e.preventDefault(); e.stopPropagation()
    const grip = e.currentTarget, box = containerRef.current.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY
    let next = size
    grip.setPointerCapture(e.pointerId)
    const move = m => {
      const dx = m.clientX - x0, dy = m.clientY - y0
      // Only the side that was really dragged is fixed: a wider outline still grows as lines are added.
      next = { ...size }
      if (size.w || Math.abs(dx) > 6) next.w = Math.round(Math.min(widest(), Math.max(MIN_W, box.width + dx)))
      if (size.h || Math.abs(dy) > 6) next.h = Math.round(Math.max(MIN_H, box.height + dy))
      setSize(next)
    }
    const end = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end); changeSize(next) }
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end)
  }
  const resizeKey = (e) => {
    const by = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key]
    if (!by) return
    e.preventDefault(); e.stopPropagation()
    const box = containerRef.current.getBoundingClientRect(), next = { ...size }
    if (by[0]) next.w = Math.round(Math.min(widest(), Math.max(MIN_W, box.width + by[0])))
    if (by[1]) next.h = Math.round(Math.max(MIN_H, box.height + by[1]))
    changeSize(next)
  }

  const isEmpty = !outline || outline.length === 0
  const rules = useMemo(() => C.effectiveRules(outline || [], docRules), [outline, docRules])
  const labels = useMemo(() => C.lineLabels(outline || [], rules, outlineStyle), [outline, rules, outlineStyle])
  const boxCounts = useMemo(() => C.checkCounts(outline || []), [outline])
  const colorCounts = useMemo(() => C.statusCounts(outline || []).lines, [outline])
  const x = { labels, boxCounts, colorCounts, statusWord: id => C.statusWord(id, statusWords), onLine: (cmd, id) => run(cmd, [id]), expanded, selected, editingId, editRef, onToggle: id => setExpanded(e => ({ ...e, [id]: e[id] === false })),
    onSelect, onEdit: id => editLine(id, 'end'),
    onEditAt: (id, caret) => { anchorRef.current = id; endRef.current = id; editLine(id, caret) },
    commentEdit, showComments, onHighlight: () => highlight(hlColor, null, true),
    onCommentEdit: id => { if (editingId != null && editRef.current) commit(C.setText(outline, editingId, editRef.current.innerHTML)); setEditingId(null); setCommentEdit(id) },
    onCommentDone: (id, text) => {
      setCommentEdit(null)
      const t = text.replace(/\s+$/, '')
      const now = keyRef.current.outline                   // the newest outline: a highlight may just have gone into it
      const h = C.find(now, id)
      if (h && (h.node.comment || '') !== t) commit(C.setFields(now, id, { comment: t, commentHidden: false }))
    },
    onEditKeyDown, onRowKeyDown, onBlurEdit }

  return (
    <div class={'rcn-outliner-root' + (full ? ' rcn-full' : size.h ? ' rcn-tall' : '')} ref={containerRef} data-width={width || undefined}
      style={{ width: !full && width ? width + 'px' : '', height: !full && size.h ? size.h + 'px' : '' }}>
      <div class="rcn-outliner-toolbar">
        <span class="rcn-outliner-title">{title || 'Outline'}</span>
        {notice && <span class="rcn-notice">{notice}</span>}
        <span class="rcn-size" role="group" aria-label="Size">
          <button class="rcn-tb-btn" aria-pressed={full} title={full ? 'Go back to the size before (Esc)' : 'Fill the browser window. Esc goes back.'} onMouseDown={stay} onClick={() => setFull(f => !f)}>Full</button>
          <button class="rcn-tb-btn" aria-pressed={!full && !size.w && !size.h} title="As wide as the page and as tall as the outline. To choose your own size, drag the bottom right corner." onMouseDown={stay} onClick={() => { setFull(false); changeSize({}) }}>Default</button>
        </span>
        <button class="rcn-tb-btn" onClick={openInMore} title="Open full MORE Outliner">MORE ↗</button>
      </div>

      {isEmpty ? (
        <div class="rcn-outliner-empty">
          <p>No outline yet.</p>
          <button class="rcn-tb-btn" onClick={handleAddRoot}>+ Add first item</button>
        </div>
      ) : (
        <div class="rcn-outliner-tree">
          {outline.map(node => <Node key={node.id} node={node} x={x} />)}
        </div>
      )}

      <div class="rcn-outliner-footer">
        <button class="rcn-tb-btn" onClick={handleAddRoot}>+ Root</button>
        <button class="rcn-tb-btn" title="Write a comment on the line you are in or have picked (⌥C)"
          onMouseDown={e => e.preventDefault() /* keep the line you are in */}
          onClick={addComment}>+ Comment</button>
        <button class="rcn-tb-btn" title="Put a check box on the line you are in or the lines picked, or take it off (⌥B)" onMouseDown={stay} onClick={() => run('box')}>☐ Box</button>
        <button class="rcn-tb-btn" title={'Color: ' + C.STATUSES.map(s => x.statusWord(s.id)).join(', ') + ', then none (⌥S). Type your own words for the colors in MORE.'} onMouseDown={stay} onClick={() => run('status')}>● Color</button>
        <span class="rcn-hl">
          <button class="rcn-tb-btn rcn-hl-main" aria-label="Highlight" title="Highlight the chosen words, or the picked lines, in this color (⌥Y). Again takes it off." onMouseDown={stay} onClick={() => highlight(hlColor, null, true)}><span style={C.markCss(hlColor)}>H</span> Highlight</button>
          <button class="rcn-tb-btn rcn-hl-more" aria-label="Highlight colors" aria-expanded={hlOpen} title="Highlight colors" onMouseDown={stay} onClick={() => setHlOpen(v => !v)}>▾</button>
        </span>
        <button class="rcn-tb-btn" onClick={() => setShowComments(v => !v)} title="Show or hide every comment in this outline (⌥C hides or shows one, or adds one)">{showComments ? 'Hide comments' : 'Show comments'}</button>
        <span class="rcn-keys-hint" title={'Return new line · Shift+Return break inside · Tab / Shift+Tab in / out · ' + (IS_MAC ? '⌘⇧↑↓' : 'Ctrl+Shift+↑↓') + ' move · Backspace at the start joins · Click the words to type there · Esc picks the whole line, Shift+↑↓ or Shift-click picks more · ⌥. open/close · ⌥1–9 levels · ⌥P promote · ⌥C comment (add, hide, show) · click a comment to change it · ⌥M mark · ⌥B check box · ⌥X check it · ⌥S color · ⌥Y highlight · ⌥K clone · ⌥J next copy'}>⌨ keys</span>
        {dirty && <span class="rcn-saved-badge">✓</span>}
      </div>
      {hlOpen && (
        <div class="rcn-hl-colors" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setHlOpen(false) } }}>
          <div class="rcn-hl-standard">
            {C.HIGHLIGHTS.map(([name, color]) => <button key={color} class={color === hlColor ? 'rcn-hl-on' : ''} style={{ background: color }} onMouseDown={stay} onClick={() => pickHighlight(color)}>{name}</button>)}
          </div>
          <div class="rcn-hl-grid">
            {C.HL_PALETTE.map(color => <button key={color} class={color === hlColor ? 'rcn-hl-on' : ''} style={{ background: color }} aria-label={'Highlight ' + color} title={color} onMouseDown={stay} onClick={() => pickHighlight(color)} />)}
          </div>
          <div class="rcn-hl-last">
            <label>Any color <input type="color" value={hlColor} title="Choose any color" onMouseDown={() => { hlTarget.current = highlightTarget() }} onInput={e => highlight(e.currentTarget.value, hlTarget.current)} /></label>
            <button class="rcn-tb-btn" onMouseDown={stay} onClick={() => pickHighlight(null)}>No highlight</button>
          </div>
        </div>
      )}
      {!full && <div class="rcn-grip" role="button" tabIndex={0} aria-label="Drag to change the size, or use the arrow keys" title="Drag to change the size"
        onPointerDown={startResize} onMouseDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()} onKeyDown={resizeKey} />}
    </div>
  )
}

// ─── CSS ─────────────────────────────────────────────────────────────────────

const CSS = `
.rcn-outliner-root {
  font-family: system-ui, sans-serif;
  font-size: 13px;
  padding: 24px 6px 6px;
  background: #f9f9f9;
  border-top: 2px solid #c8d8e0;
  min-height: 60px;
  box-sizing: border-box;
  position: relative;
}
/* A height of its own: the lines scroll, and the buttons above and below stay in sight. */
.rcn-tall, .rcn-full { display: flex; flex-direction: column; overflow: auto; }
.rcn-tall > *, .rcn-full > * { flex-shrink: 0; }
.rcn-tall > .rcn-outliner-tree, .rcn-full > .rcn-outliner-tree { flex: 1 1 0; min-height: 60px; overflow: auto; }
.rcn-full { position: fixed; inset: 0; z-index: 10000; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 14px 18px; border: none; color: inherit; }
.rcn-size { display: inline-flex; }
.rcn-size button:first-child { border-radius: 3px 0 0 3px; border-right: none; }
.rcn-size button:last-child { border-radius: 0 3px 3px 0; }
.rcn-size button[aria-pressed="true"] { background: #dbeafe; font-weight: 700; }
.rcn-grip { position: absolute; right: 0; bottom: 0; width: 18px; height: 18px; cursor: nwse-resize; touch-action: none; background: linear-gradient(135deg, transparent 50%, #6090c8 50%, #6090c8 58%, transparent 58%, transparent 68%, #6090c8 68%, #6090c8 76%, transparent 76%, transparent 86%, #6090c8 86%, #6090c8 94%, transparent 94%); }
.rcn-tall > .rcn-grip { position: sticky; align-self: flex-end; margin: -12px -6px -6px 0; }
.rcn-grip:focus-visible { outline: 2px solid #6090c8; }
.rcn-outliner-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}
.rcn-outliner-title {
  flex: 1;
  font-weight: bold;
  font-size: 12px;
  color: #444;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rcn-tb-btn {
  font-size: 11px;
  padding: 2px 7px;
  border: 1px solid #bbb;
  background: #fff;
  border-radius: 3px;
  cursor: pointer;
  white-space: nowrap;
}
.rcn-tb-btn:hover { background: #e8f0fe; border-color: #6090c8; }
.rcn-outliner-empty {
  text-align: center;
  color: #888;
  padding: 10px 0;
}
.rcn-outliner-tree {
  padding: 2px 0;
}
.rcn-node { line-height: 1.6; }
.rcn-node-row {
  display: flex;
  align-items: baseline;
  gap: 3px;
  padding: 1px 0;
}
.rcn-toggle {
  cursor: pointer;
  user-select: none;
  color: #888;
  font-size: 11px;
  min-width: 14px;
  flex-shrink: 0;
}
.rcn-toggle-leaf { cursor: default; color: #ccc; }
.rcn-label { flex-shrink: 0; color: #555; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rcn-node-row:focus { outline: none; }
.rcn-node-selected { background: rgba(100,150,220,0.15); border-radius: 3px; }
.rcn-node-text {
  flex: 1;
  cursor: text;
  word-break: break-word;
}
.rcn-node-text:hover { background: rgba(100,150,220,0.07); border-radius: 2px; }
.rcn-node-edit {
  flex: 1;
  outline: none;
  background: #fff;
  border: 1px solid #6090c8;
  border-radius: 3px;
  padding: 0 3px;
  min-width: 40px;
  word-break: break-word;
}
/* A child line starts where its parent's words start (triangle 14px + gap 3px = 17px), as in MORE 3. */
/* A comment (written in MORE) shows under its line, as in MORE: grey, italic, with a rule at the left. */
.rcn-comment-edit { display: block; width: calc(100% - 17px); box-sizing: border-box; font: inherit; font-style: italic; color: #444; background: #fff; border: 1px solid #6090c8; border-left: 2px solid #6090c8; border-radius: 3px; resize: none; outline: none; }
.rcn-comment { cursor: text; }
.rcn-comment { margin: 0 0 3px 17px; padding: 1px 6px; border-left: 2px solid #c8c8c8; color: #666; font-style: italic; white-space: pre-wrap; word-break: break-word; }
.rcn-children { margin-left: 6px; border-left: 1px solid #e0e0e0; padding-left: 10px; }
.rcn-outliner-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  padding: 4px 14px 0 0;
  border-top: 1px solid #e0e0e0;
}
.rcn-saved-badge { font-size: 11px; color: #4a9; }
.rcn-node-marked .rcn-node-text { background: rgba(250, 204, 21, 0.2); }
.rcn-mark { color: #15803d; font-size: 11px; font-weight: bold; }
/* Check boxes and status colors look as they do in MORE. */
.rcn-box { flex-shrink: 0; width: 13px; height: 13px; margin: 0 3px 0 0; align-self: flex-start; position: relative; top: 4px; accent-color: #15803d; cursor: pointer; }
.rcn-dot { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; margin: 0 3px 0 0; align-self: flex-start; position: relative; top: 3px; padding: 0; border: 1px solid rgba(0,0,0,0.35); border-radius: 50%; font: 700 9px/1 system-ui, sans-serif; cursor: pointer; }
.rcn-count { flex-shrink: 0; align-self: flex-start; margin: 2px 0 0 3px; padding: 0 5px; border: 1px solid currentColor; border-radius: 9px; font-size: 10px; line-height: 14px; font-weight: 600; white-space: nowrap; }
.rcn-count-boxes { color: #666; border-color: #bbb; font-weight: 400; }
.rcn-count-all { color: #15803d; border-color: #15803d; font-weight: 600; }
.rcn-node-done .rcn-node-text { color: #666; }
/* Highlights and their colors, as in MORE. */
.rcn-outliner-root mark { color: inherit; }
.rcn-hl { display: inline-flex; }
.rcn-hl-main { border-radius: 3px 0 0 3px; border-right: none; }
.rcn-hl-main span { padding: 0 4px; font-weight: 700; }
.rcn-hl-more { border-radius: 0 3px 3px 0; padding: 2px 5px; }
.rcn-hl-colors { width: 226px; margin-top: 6px; padding: 7px; background: #fff; border: 1px solid #6090c8; border-radius: 3px; font-size: 11px; color: #111; }
.rcn-hl-standard { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin-bottom: 6px; }
.rcn-hl-standard button { border: 2px solid transparent; border-radius: 3px; font: inherit; font-weight: 600; padding: 3px; color: #111; cursor: pointer; }
.rcn-hl-grid { display: grid; grid-template-columns: repeat(10, 1fr); gap: 3px; }
.rcn-hl-grid button { height: 18px; padding: 0; border: 2px solid transparent; border-radius: 3px; cursor: pointer; }
.rcn-hl-standard button:hover, .rcn-hl-grid button:hover, .rcn-hl-colors .rcn-hl-on { border-color: #1e293b; }
.rcn-hl-last { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; }
.rcn-hl-last label { display: flex; align-items: center; gap: 5px; }
.rcn-hl-last input { width: 34px; height: 20px; padding: 0; }
.rcn-clone { color: #7c3aed; font-size: 11px; }
.rcn-notice { font-size: 11px; color: #92400e; background: #fff7ed; padding: 0 5px; border-radius: 3px; }
.rcn-keys-hint { font-size: 11px; color: #888; cursor: help; margin-left: auto; }
`

// ─── Plugin API ───────────────────────────────────────────────────────────────

let styleInjected = false
function injectStyle() {
  if (styleInjected) return
  styleInjected = true
  const s = document.createElement('style')
  s.textContent = CSS
  document.head.appendChild(s)
}


// ⓘ — this plugin's About page in one click. FedWiki opens it with Cmd/Ctrl-I,
// but only from the item's text editor, which people seldom open when the real
// work happens elsewhere. Redraws empty the item, so the mark puts itself back.
function aboutMark ($item, type) {
  const el = $item.get(0)
  if (!el || el.__aboutMark) return
  el.__aboutMark = true
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
  const add = () => {
    if (el.querySelector(':scope > .rcn-about')) return
    const a = document.createElement('a')
    a.className = 'rcn-about'
    a.href = '/view/about-' + type + '-plugin'
    a.title = 'About this plugin'
    a.textContent = 'ⓘ'
    a.style.cssText = 'position:absolute;top:0;right:-18px;z-index:1000;font:15px/1 system-ui,sans-serif;color:#64748b;text-decoration:none;cursor:pointer;background:rgba(255,255,255,.75);border-radius:50%;padding:1px 2px'
    a.addEventListener('click', e => {
      e.preventDefault()
      e.stopPropagation()
      wiki.doInternalLink('about ' + type + ' plugin', $item.parents('.page:first'))
    })
    a.addEventListener('dblclick', e => e.stopPropagation())
    el.appendChild(a)
  }
  add()
  new MutationObserver(add).observe(el, { childList: true })
}

if (typeof window !== 'undefined') {
  window.plugins = window.plugins || {}
  const outlinerPlugin = {
    emit($item, item) {
      injectStyle()
      const container = document.createElement('div')
      $item[0].appendChild(container)
      render(
        <OutlinerPlugin item={item} $item={$item} />,
        container
      )
    },
    // Choosing Rcnoutliner from the + menu. Without an editor FedWiki opens an empty text
    // box, and an item left empty is deleted when you click away, so a new outline vanished.
    // Now the outline is made at once, with one empty line to type in. The factory item is
    // already in the page's history, so this is an edit (factory to rcnoutliner).
    editor($item, item) {
      item.type = 'rcnoutliner'
      item.text = item.text || ''
      item.outline = [C.blank()]
      startTyping.add(item.id)
      const $page = $item.parents('.page:first')
      $item.empty()
      wiki.doPlugin($item, item)
      wiki.pageHandler.put($page, { type: 'edit', id: item.id, item })
    },
    bind($item, item) {
      aboutMark($item, 'rcnoutliner')
      $item.on('click', e => e.stopPropagation())
      $item.on('dblclick', e => e.stopPropagation())
      // Stop Tab/Enter/Backspace from reaching FedWiki's document-level handlers
      $item.on('keydown', e => {
        if ($item.find('.rcn-node-edit, .rcn-node-selected, .rcn-comment-edit').length > 0) e.stopPropagation()
      })
    }
  }
  window.plugins['rcnoutliner'] = outlinerPlugin
  window.plugins['rcn-outliner'] = outlinerPlugin

  // Global message handler: outlinerReady handshake + showResult (→ Wiki Ghost)
  if (!window.rcnOutlinerListener) {
    window.rcnOutlinerListener = true
    window.addEventListener('message', event => {
      if (!event.data || event.data.toolType !== 'rcn-outliner') return
      const data = event.data
      if (data.action === 'outlinerReady') {
        const pending = window._rcnOutlinerPending
        if (pending && pending.item && pending.item.outline) {
          event.source.postMessage({
            action: 'loadOutline',
            outline: pending.item.outline,
            title: pending.item.outlineTitle || '',
            style: pending.item.outlineStyle || '',
            docRules: pending.item.docRules || null,
            statusWords: pending.item.statusWords || null,
            itemId: pending.item.id
          }, '*')
        }
      } else if (data.action === 'showResult') {
        wiki.showResult(wiki.newPage(data.page), { $page: data.keepLineup ? null : undefined })
      }
    })
  }
}
