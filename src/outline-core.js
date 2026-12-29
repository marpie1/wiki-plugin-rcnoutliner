/*
 * more-outliner-core.js — the outline rules shared by MORE Outliner
 * (tools/more-outliner.html) and the wiki plugin (wiki-plugin-rcnoutliner).
 *
 * This file is the master. `node tools/paste-more-core.js` pastes it into
 * more-outliner.html between the BEGIN/END more-outliner-core marker lines and
 * copies it into the plugin's src/. Edit here, never the pasted copies.
 *
 * An outline is an array of lines. A line is
 *   { id, text (HTML), comment, cloneId, cid, children, mark, fold, commentHidden, rules, loops, via, type, src, alt, width }
 * Every operation takes an outline and returns a new one; the old one is never changed,
 * so undo can keep it.
 *
 * Clones work the MORE way: every line with the same cloneId shows the same text,
 * comment AND sub-lines. Each copy has its own ids (so each can be opened, closed and
 * picked on its own); the lines under the copies are matched by `cid`.
 *
 * Marc Pierson and Claude Opus 5.5, December 2026. MIT licence.
 */
(function (root) {
  'use strict';

  var counter = 0;
  function uid() {
    counter = (counter + 1) % 1679616;
    return 'n' + Date.now().toString(36) + counter.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function blank(text) {
    return { id: uid(), text: text || '', comment: '', cloneId: null, children: [] };
  }

  // Copy objects and arrays; strings (pictures as data URIs) are shared, not copied.
  function copy(v) {
    if (Array.isArray(v)) return v.map(copy);
    if (v && typeof v === 'object') {
      var o = {};
      for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = copy(v[k]);
      return o;
    }
    return v;
  }

  function normalize(nodes) {
    return (nodes || []).map(function (n) {
      var o = Object.assign({ comment: '', cloneId: null }, n);
      if (o.id === undefined || o.id === null) o.id = uid();
      o.children = normalize(n.children);
      return o;
    });
  }

  // ── Looking things up ────────────────────────────────────────────────────

  // fn(node, parent, index, depth, ancestors); return false to skip a line's sub-lines
  function walk(nodes, fn, parent, depth, ancestors) {
    depth = depth || 0; ancestors = ancestors || [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (fn(n, parent || null, i, depth, ancestors) === false) continue;
      if (n.children && n.children.length) walk(n.children, fn, n, depth + 1, ancestors.concat([n]));
    }
  }

  function find(nodes, id) {
    var hit = null;
    walk(nodes, function (n, parent, index, depth, ancestors) {
      if (hit) return false;
      if (n.id === id) { hit = { node: n, parent: parent, index: index, depth: depth, ancestors: ancestors, siblings: parent ? parent.children : nodes }; return false; }
    });
    return hit;
  }

  function siblingsOf(nodes, parent) { return parent ? parent.children : nodes; }

  function isOpen(expanded, n) { return !expanded || expanded[n.id] !== false; }

  // The lines on screen, top to bottom: ids in order.
  function visibleIds(nodes, expanded) {
    var out = [];
    walk(nodes, function (n) { out.push(n.id); if (!isOpen(expanded, n)) return false; });
    return out;
  }

  function allIds(nodes) { var out = []; walk(nodes, function (n) { out.push(n.id); }); return out; }

  // Of the chosen ids, keep those with no chosen line above them, in outline order.
  function topmost(nodes, ids) {
    var want = {}; ids.forEach(function (id) { want[id] = true; });
    var out = [];
    walk(nodes, function (n) { if (want[n.id]) { out.push(n.id); return false; } });
    return out;
  }

  function plain(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }

  function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // ── Clones ───────────────────────────────────────────────────────────────

  function cloneGroups(nodes) {
    var g = {};
    walk(nodes, function (n) { if (n.cloneId != null) (g[n.cloneId] = g[n.cloneId] || []).push(n.id); });
    return g;
  }

  // A copy may not sit under another copy of itself: it would hold itself forever.
  function clonesNestedOK(nodes) {
    var ok = true;
    walk(nodes, function (n, p, i, d, ancestors) {
      if (!ok) return false;
      if (n.cloneId != null && ancestors.some(function (a) { return a.cloneId === n.cloneId; })) ok = false;
    });
    return ok;
  }

  function ensureCids(n) { if (!n.cid) n.cid = n.id; (n.children || []).forEach(ensureCids); }

  // Make every other copy in source's group look like source, keeping their own ids,
  // open/closed state and marks where a line under them matches by cid.
  function syncFrom(nodes, sourceId) {
    var src = find(nodes, sourceId);
    if (!src || src.node.cloneId == null) return;
    var s = src.node;
    (s.children || []).forEach(ensureCids);
    walk(nodes, function (t) {
      if (t === s || t.cloneId !== s.cloneId) return;
      var byCid = {};
      walk(t.children || [], function (x) { if (x.cid) byCid[x.cid] = x; });
      var rebuild = function (list) {
        return list.map(function (c) {
          var old = byCid[c.cid];
          var o = copy(c);
          o.id = old ? old.id : uid();
          o.mark = old ? old.mark : false;
          o.children = rebuild(c.children || []);
          return o;
        });
      };
      t.text = s.text; t.comment = s.comment; t.fold = s.fold; t.commentHidden = s.commentHidden; t.rules = copy(s.rules); if (s.ownLabel) t.ownLabel = copy(s.ownLabel); else delete t.ownLabel; t.check = s.check; t.commentMarks = copy(s.commentMarks); t.status = s.status;
      if (s.loops && s.loops.length) t.loops = copy(s.loops); else delete t.loops;
      if (s.type) { t.type = s.type; t.src = s.src; t.alt = s.alt; t.width = s.width; }
      t.children = rebuild(s.children || []);
      return false;
    });
  }

  // After an edit: for each touched line, every copy-line it sits in (itself included)
  // passes the change to its other copies. Inner copies first, then outer ones.
  function syncTouched(nodes, touched) {
    var done = {};
    (touched || []).forEach(function (id) {
      if (id == null) return;
      var hit = find(nodes, id);
      if (!hit) return;
      var chain = hit.ancestors.concat([hit.node]).filter(function (a) { return a.cloneId != null; }).reverse();
      chain.forEach(function (a) {
        var key = a.cloneId + '|' + id;
        if (done[key]) return; done[key] = true;
        syncFrom(nodes, a.id);
      });
    });
    return nodes;
  }

  // Every structural change ends here: copy changes pass along, and a change that would
  // put a copy inside itself is refused (the old outline comes back unchanged).
  function finish(before, after, touched) {
    if (!clonesNestedOK(after)) return before;
    return syncTouched(after, touched);
  }

  // ── Text ─────────────────────────────────────────────────────────────────

  function setFields(nodes, id, fields) {
    var t = copy(nodes), hit = find(t, id);
    if (!hit) return nodes;
    if (fields.comment !== undefined && hit.node.commentMarks) hit.node.commentMarks = moveMarks(hit.node.commentMarks, hit.node.comment, fields.comment);
    Object.assign(hit.node, fields);
    return syncTouched(t, [id]);
  }

  function setText(nodes, id, html) { return setFields(nodes, id, { text: html }); }
  function setComment(nodes, id, text) { return setFields(nodes, id, { comment: text }); }

  // ── Highlights ───────────────────────────────────────────────────────────
  //
  // In a line's words a highlight is <mark style="background-color:#rrggbb">. A comment
  // is plain text, so its highlights sit beside it: node.commentMarks = [{ from, to, color }],
  // counted in characters, in order, never overlapping. They move as the comment is edited.

  function paintMarks(marks, from, to, color) {
    var out = [];
    (marks || []).forEach(function (m) {
      if (m.from < from) out.push({ from: m.from, to: Math.min(m.to, from), color: m.color });
      if (m.to > to) out.push({ from: Math.max(m.from, to), to: m.to, color: m.color });
    });
    if (color && to > from) out.push({ from: from, to: to, color: color });
    out.sort(function (a, b) { return a.from - b.from; });
    return out.reduce(function (list, m) {
      var last = list[list.length - 1];
      if (last && last.to === m.from && last.color === m.color) last.to = m.to; else list.push(m);
      return list;
    }, []);
  }

  // The comment went from `was` to `now`: keep each highlight on its own words.
  function moveMarks(marks, was, now) {
    if (!marks || !marks.length) return undefined;
    was = String(was || ''); now = String(now || '');
    if (was === now) return copy(marks);
    var p = 0, s = 0, at = was ? now.indexOf(was) : -1;
    var out;
    if (at >= 0) out = marks.map(function (m) { return { from: m.from + at, to: m.to + at, color: m.color }; });
    else {
      while (p < was.length && p < now.length && was[p] === now[p]) p++;
      while (s < was.length - p && s < now.length - p && was[was.length - 1 - s] === now[now.length - 1 - s]) s++;
      var end = was.length - s, newEnd = now.length - s, by = newEnd - end;
      out = marks.map(function (m) {
        return { from: m.from >= end ? m.from + by : m.from <= p ? m.from : newEnd, to: m.to <= p ? m.to : m.to >= end ? m.to + by : p, color: m.color };
      });
    }
    out = out.filter(function (m) { return m.to > m.from; });
    return out.length ? out : undefined;
  }

  function setCommentHighlight(nodes, id, from, to, color) {
    var hit = find(nodes, id);
    if (!hit) return nodes;
    var marks = paintMarks(hit.node.commentMarks, from, to, color);
    return setFields(nodes, id, { commentMarks: marks.length ? marks : undefined });
  }

  function dropHighlight(html) { return String(html || '').replace(/<\/?mark\b[^>]*>/gi, ''); }

  // The rest of the highlight rules work on a page's own elements, so they need a browser.

  var HIGHLIGHTS = [['Yellow', '#fff176'], ['Green', '#c5e1a5'], ['Blue', '#b3e5fc'], ['Pink', '#f8bbd0'], ['Orange', '#ffcc80'], ['Purple', '#e1bee7']];
  function hslHex(h, s, l) {
    return '#' + [0, 8, 4].map(function (n) {
      var k = (n + h / 30) % 12;
      return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
    }).join('');
  }
  // The full palette: ten colors across, five strengths down, pale to deep.
  var HL_PALETTE = [];
  [0.9, 0.8, 0.68, 0.5, 0.33].forEach(function (l) { [0, 25, 42, 56, 85, 140, 178, 208, 265, 320].forEach(function (h) { HL_PALETTE.push(hslHex(h, 0.9, l)); }); });

  function hexOf(css) {
    var m = String(css || '').match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?/);
    if (m) return m[4] !== undefined && parseFloat(m[4]) === 0 ? '' : '#' + [m[1], m[2], m[3]].map(function (v) { return (+v).toString(16).padStart(2, '0'); }).join('');
    return /^#[0-9a-f]{6}$/i.test(css) ? css.toLowerCase() : '';
  }
  // On a deep color the words turn white, so they can still be read.
  function markCss(color) {
    var c = [1, 3, 5].map(function (i) { return parseInt(color.slice(i, i + 2), 16) / 255; }).map(function (v) { return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 'background-color:' + color + (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] < 0.18 ? ';color:#ffffff' : '');
  }
  function textNodesOf(el) { var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), out = []; while (w.nextNode()) out.push(w.currentNode); return out; }

  // The highlights in an element, counted in characters: [{ from, to, color }]
  function readMarks(el) {
    var at = 0, marks = [];
    textNodesOf(el).forEach(function (t) {
      var color = '';
      for (var p = t.parentNode; p && p !== el && !color; p = p.parentNode) color = hexOf(p.style && p.style.backgroundColor);
      if (color) marks = paintMarks(marks, at, at + t.length, color);
      at += t.length;
    });
    return marks;
  }
  // Put exactly these highlights on an element's words. Bold, links and the rest stay as they are.
  function writeMarks(el, marks) {
    Array.from(el.querySelectorAll('mark, [style*="background"]')).forEach(function (m) {
      if (m.tagName !== 'MARK') { m.style.removeProperty('background-color'); m.style.removeProperty('background'); if (!m.getAttribute('style')) m.removeAttribute('style'); }
      if (m.tagName === 'MARK' || (m.tagName === 'SPAN' && !m.attributes.length)) m.replaceWith.apply(m, Array.from(m.childNodes));
    });
    el.normalize();
    var at = 0;
    textNodesOf(el).forEach(function (t) {
      var start = at, end = at += t.length;
      marks.filter(function (m) { return m.from < end && m.to > start; }).reverse().forEach(function (m) {   // from the back, so the front keeps its place
        var a = Math.max(m.from, start) - start, b = Math.min(m.to, end) - start;
        var piece = a > 0 ? t.splitText(a) : t;
        if (b - a < piece.length) piece.splitText(b - a);
        var mark = document.createElement('mark');
        mark.setAttribute('style', markCss(m.color));
        piece.replaceWith(mark); mark.appendChild(piece);
      });
    });
  }
  function paintHtml(html, marks) {
    if (!marks || !marks.length) return html;
    var d = document.createElement('div');
    d.innerHTML = html; writeMarks(d, marks);
    return d.innerHTML;
  }
  // The chosen words inside an element, counted in characters; null when none are chosen there.
  function rangeIn(el) {
    var sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    var r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
    var b = document.createRange(); b.selectNodeContents(el); b.setEnd(r.startContainer, r.startOffset);
    var from = b.toString().length, to = from + r.toString().length;
    return to > from ? { from: from, to: to } : null;
  }
  function chooseIn(el, from, to) {
    var r = document.createRange(), at = 0, begun = false, nodes = textNodesOf(el);
    for (var i = 0; i < nodes.length; i++) {
      var t = nodes[i];
      if (!begun && from < at + t.length) { r.setStart(t, from - at); begun = true; }
      if (begun && to <= at + t.length) { r.setEnd(t, to - at); break; }
      at += t.length;
    }
    if (begun) { var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
  }

  // Highlight what was chosen. t: { kind: 'line' or 'comment', id, from, to } for words, or
  // { kind: 'lines', ids } for whole lines. color null takes the highlight off; with toggle,
  // the same color a second time takes it off too. Nothing to highlight: the same outline back.
  function highlightIn(nodes, t, color, toggle) {
    var allIn = function (marks, from, to) { return marks.some(function (m) { return m.from <= from && m.to >= to && m.color === color; }); };
    // An id read off the page is text; an old outline can have numbers for ids.
    var get = function (id) { var hit = null; walk(nodes, function (n) { if (String(n.id) === String(id)) hit = n; }); return hit; };
    if (t.kind === 'comment') {
      var c = get(t.id);
      if (!c) return nodes;
      return setCommentHighlight(nodes, c.id, t.from, t.to, !color || (toggle && allIn(c.commentMarks || [], t.from, t.to)) ? null : color);
    }
    var lines = (t.kind === 'line' ? [t.id] : t.ids).map(get).filter(function (n) { return n && n.type !== 'image'; }).map(function (n) {
      var d = document.createElement('div'); d.innerHTML = n.text || '';
      return { id: n.id, d: d, marks: readMarks(d), from: t.kind === 'line' ? t.from : 0, to: t.kind === 'line' ? t.to : d.textContent.length };
    }).filter(function (l) { return l.to > l.from; });
    var off = !color || (toggle && lines.every(function (l) { return allIn(l.marks, l.from, l.to); }));
    return lines.reduce(function (next, l) {
      writeMarks(l.d, paintMarks(l.marks, l.from, l.to, off ? null : color));
      return setText(next, l.id, l.d.innerHTML);
    }, nodes);
  }

  // ── New lines, split and join ────────────────────────────────────────────

  // Return: the new line goes under an open line that has sub-lines (as its first),
  // otherwise just below it at the same level.
  function sameLabel(line, from) { if (from && from.ownLabel) line.ownLabel = copy(from.ownLabel); }

  function newLineAfter(nodes, id, expanded, text) {
    var t = copy(nodes), hit = find(t, id), nl = blank(text);
    if (!hit) return { tree: nodes, id: null };
    var n = hit.node, touched;
    if (n.children && n.children.length && isOpen(expanded, n) && n.type !== 'image') {
      sameLabel(nl, n.children[0]);
      n.children.unshift(nl); touched = [n.id];
    } else {
      if (n.check) nl.check = 'open';        // the next line of a checklist has a box too
      sameLabel(nl, n);                      // and the next line of a list styled by hand carries on
      hit.siblings.splice(hit.index + 1, 0, nl); touched = [hit.parent ? hit.parent.id : null];
    }
    return { tree: finish(nodes, t, touched), id: nl.id };
  }

  function newLineBefore(nodes, id, text) {
    var t = copy(nodes), hit = find(t, id), nl = blank(text);
    if (!hit) return { tree: nodes, id: null };
    if (hit.node.check) nl.check = 'open';
    sameLabel(nl, hit.node);
    hit.siblings.splice(hit.index, 0, nl);
    return { tree: finish(nodes, t, [hit.parent ? hit.parent.id : null]), id: nl.id };
  }

  function newLineAtEnd(nodes, text) {
    var nl = blank(text);
    return { tree: copy(nodes).concat([nl]), id: nl.id };
  }

  function addChild(nodes, id, text) {
    var t = copy(nodes), hit = find(t, id), nl = blank(text);
    if (!hit) return { tree: nodes, id: null };
    var lastKid = hit.node.children[hit.node.children.length - 1];
    if (lastKid && lastKid.check) nl.check = 'open';
    sameLabel(nl, lastKid);
    hit.node.children.push(nl);
    return { tree: finish(nodes, t, [id]), id: nl.id };
  }

  // Return in the middle of a line: the words after the cursor go to the new line.
  // Return at the very start of a line with words: a blank line goes in above.
  function split(nodes, id, beforeHtml, afterHtml, expanded) {
    var b = clean(beforeHtml), a = clean(afterHtml);
    if (!plain(b).trim() && !/<img/i.test(b) && (plain(a).trim() || /<img/i.test(a))) {
      var r0 = newLineBefore(nodes, id, '');
      return { tree: r0.tree, id: id, above: r0.id, caret: 'start' };
    }
    var t1 = setText(nodes, id, b);
    var r = newLineAfter(t1, id, expanded, a);
    return { tree: r.tree, id: r.id, caret: 'start' };
  }

  function clean(html) {
    var s = String(html || '');
    return /^(\s|<br\s*\/?>)*$/i.test(s) ? '' : s.replace(/(<br\s*\/?>)+$/i, '');
  }

  // Join a line onto the line above it on screen (Backspace at the start of a line).
  // Its sub-lines take its place, so nothing is lost. Returns the caret position
  // (in characters) where the two texts meet.
  function joinUp(nodes, id, expanded) {
    var vis = visibleIds(nodes, expanded), i = vis.indexOf(id);
    if (i <= 0) return null;
    var prevId = vis[i - 1];
    var t = copy(nodes), hit = find(t, id), prev = find(t, prevId);
    if (!hit || !prev || hit.node.type === 'image' || prev.node.type === 'image') return null;
    var at = plain(String(prev.node.text || '').replace(/<br\s*\/?>/gi, '')).length;
    prev.node.text = joinHtml(prev.node.text, hit.node.text);
    if (!prev.node.comment && hit.node.comment) { prev.node.comment = hit.node.comment; prev.node.commentMarks = hit.node.commentMarks; }
    joinLoops(t, hit.node, prev.node);
    var kids = hit.node.children || [];
    hit.siblings.splice.apply(hit.siblings, [hit.index, 1].concat(kids));
    return { tree: finish(nodes, t, [prevId, hit.parent ? hit.parent.id : null]), id: prevId, caret: at };
  }

  function joinHtml(a, b) {
    var x = clean(a), y = clean(b);
    if (!x) return y; if (!y) return x;
    return x + y;
  }

  // Delete at the end of a line: the line below on screen joins this one.
  function joinDown(nodes, id, expanded) {
    var vis = visibleIds(nodes, expanded), i = vis.indexOf(id);
    if (i < 0 || i >= vis.length - 1) return null;
    var r = joinUp(nodes, vis[i + 1], expanded);
    return r;
  }

  // ── Moving lines ─────────────────────────────────────────────────────────

  function remove(nodes, ids) {
    var t = copy(nodes), touched = [];
    topmost(t, ids).forEach(function (id) {
      var hit = find(t, id); if (!hit) return;
      hit.siblings.splice(hit.index, 1);
      touched.push(hit.parent ? hit.parent.id : null);
    });
    return finish(nodes, t, touched);
  }

  // Tab: each chosen line goes in under the line above it at its level.
  function indent(nodes, ids) {
    var t = copy(nodes), touched = [];
    topmost(t, ids).forEach(function (id) {
      var hit = find(t, id);
      if (!hit || hit.index === 0) return;
      var prev = hit.siblings[hit.index - 1];
      if (prev.type === 'image') return;
      hit.siblings.splice(hit.index, 1);
      prev.children.push(hit.node);
      touched.push(prev.id, hit.parent ? hit.parent.id : null);
    });
    return finish(nodes, t, touched);
  }

  // Shift+Tab: each chosen line comes out to sit just below the line it was under.
  function outdent(nodes, ids) {
    var t = copy(nodes), touched = [];
    topmost(t, ids).reverse().forEach(function (id) {
      var hit = find(t, id);
      if (!hit || !hit.parent) return;
      var p = find(t, hit.parent.id);
      hit.siblings.splice(hit.index, 1);
      p.siblings.splice(p.index + 1, 0, hit.node);
      touched.push(hit.parent.id, p.parent ? p.parent.id : null);
    });
    return finish(nodes, t, touched);
  }

  // Move chosen lines one place up or down among the lines at their level.
  function move(nodes, ids, dir) {
    var t = copy(nodes), touched = [], list = topmost(t, ids);
    if (dir === 'down') list.reverse();
    var chosen = {}; list.forEach(function (id) { chosen[id] = true; });
    list.forEach(function (id) {
      var hit = find(t, id); if (!hit) return;
      var j = dir === 'up' ? hit.index - 1 : hit.index + 1;
      if (j < 0 || j >= hit.siblings.length || chosen[hit.siblings[j].id]) return;
      var s = hit.siblings, tmp = s[j]; s[j] = s[hit.index]; s[hit.index] = tmp;
      touched.push(hit.parent ? hit.parent.id : null);
    });
    return finish(nodes, t, touched);
  }

  // Promote: a line's sub-lines come up to its own level, just below it.
  function promote(nodes, ids) {
    var t = copy(nodes), touched = [];
    topmost(t, ids).reverse().forEach(function (id) {
      var hit = find(t, id);
      if (!hit || !hit.node.children.length) return;
      var kids = hit.node.children; hit.node.children = [];
      hit.siblings.splice.apply(hit.siblings, [hit.index + 1, 0].concat(kids));
      touched.push(id, hit.parent ? hit.parent.id : null);
    });
    return finish(nodes, t, touched);
  }

  // Put lines next to a target line. where: before | after | first (first sub-line) | last (last sub-line)
  function place(t, items, targetId, where) {
    var hit = find(t, targetId);
    if (!hit) return null;
    if (where === 'first') { hit.node.children.unshift.apply(hit.node.children, items); return targetId; }
    if (where === 'last') { hit.node.children.push.apply(hit.node.children, items); return targetId; }
    var at = where === 'after' ? hit.index + 1 : hit.index;
    hit.siblings.splice.apply(hit.siblings, [at, 0].concat(items));
    return hit.parent ? hit.parent.id : null;
  }

  function moveTo(nodes, ids, targetId, where) {
    var t = copy(nodes), list = topmost(t, ids).filter(function (id) { return id !== targetId; });
    var tgt = find(t, targetId);
    if (!tgt) return nodes;
    // a line cannot go inside itself
    if (tgt.ancestors.some(function (a) { return list.indexOf(a.id) >= 0; })) return nodes;
    var touched = [], items = [];
    list.forEach(function (id) {
      var hit = find(t, id); if (!hit) return;
      hit.siblings.splice(hit.index, 1);
      touched.push(hit.parent ? hit.parent.id : null);
      items.push(hit.node);
    });
    if (!items.length) return nodes;
    touched.push(place(t, items, targetId, where));
    return finish(nodes, t, touched);
  }

  // Put new lines (already made) next to a target line.
  function insertAt(nodes, items, targetId, where) {
    var t = copy(nodes);
    var touched = [place(t, copy(items), targetId, where || 'after')];
    return finish(nodes, t, touched);
  }

  function moveToEnd(nodes, ids) {
    var t = copy(nodes), touched = [], items = [];
    topmost(t, ids).forEach(function (id) {
      var hit = find(t, id); if (!hit) return;
      hit.siblings.splice(hit.index, 1);
      touched.push(hit.parent ? hit.parent.id : null);
      items.push(hit.node);
    });
    return finish(nodes, t.concat(items), touched);
  }

  // A plain copy: new ids everywhere, no clone ties, no marks.
  function freshCopy(n) {
    var o = copy(n), now = {};
    walk([o], function (x) { var was = x.id; x.id = uid(); now[String(was)] = x.id; x.cloneId = null; delete x.cid; x.mark = false; });
    // a loop note that stays inside the copied lines points to the copy; one that leaves them still points where it did
    walk([o], function (x) { (x.loops || []).forEach(function (l) { l.id = uid(); if (now[String(l.to)]) l.to = now[String(l.to)]; }); if (x.via && now[String(x.via.from)]) x.via.from = now[String(x.via.from)]; });
    return o;
  }

  function copyTo(nodes, ids, targetId, where) {
    var t = copy(nodes), items = topmost(t, ids).map(function (id) { return freshCopy(find(t, id).node); });
    if (!items.length) return { tree: nodes, ids: [] };
    var touched = [place(t, items, targetId, where)];
    return { tree: finish(nodes, t, touched), ids: items.map(function (x) { return x.id; }) };
  }

  // A new copy of a line, tied to it: text and sub-lines stay the same in both.
  function newInstance(t, n, nextCloneId) {
    if (n.cloneId == null) n.cloneId = nextCloneId();
    ensureCids(n);
    var o = copy(n);
    o.id = uid(); o.mark = false;
    walk(o.children, function (x) { x.id = uid(); x.mark = false; });
    return o;
  }

  function nextCloneIdFor(nodes) {
    var max = 0;
    walk(nodes, function (n) { var v = parseInt(String(n.cloneId).replace(/\D/g, ''), 10); if (v > max) max = v; });
    return function () { return ++max; };
  }

  // Clone: each chosen line gets a tied copy just below it (or at a target, for Gather).
  function cloneLines(nodes, ids, targetId, where) {
    var t = copy(nodes), next = nextCloneIdFor(t), made = [], touched = [];
    var list = topmost(t, ids);
    if (targetId == null) {
      list.slice().reverse().forEach(function (id) {
        var hit = find(t, id); if (!hit) return;
        var o = newInstance(t, hit.node, next);
        hit.siblings.splice(hit.index + 1, 0, o);
        made.unshift(o.id); touched.push(hit.parent ? hit.parent.id : null);
      });
    } else {
      var items = list.map(function (id) { var o = newInstance(t, find(t, id).node, next); made.push(o.id); return o; });
      if (!items.length) return { tree: nodes, ids: [] };
      touched.push(place(t, items, targetId, where));
    }
    var out = finish(nodes, t, touched);
    return { tree: out, ids: out === nodes ? [] : made, refused: out === nodes };
  }

  // The next copy of a line's clone group, in outline order (wraps round).
  function nextClone(nodes, id) {
    var hit = find(nodes, id);
    if (!hit || hit.node.cloneId == null) return null;
    var ids = cloneGroups(nodes)[hit.node.cloneId] || [];
    if (ids.length < 2) return null;
    return ids[(ids.indexOf(id) + 1) % ids.length];
  }

  // Unclone: this line keeps its text and sub-lines but no longer follows the others.
  function unclone(nodes, ids) {
    var t = copy(nodes);
    ids.forEach(function (id) {
      var hit = find(t, id); if (!hit) return;
      hit.node.cloneId = null;
      walk(hit.node.children, function (x) { delete x.cid; });
    });
    // a group left with one copy is no longer a clone
    var g = cloneGroups(t);
    walk(t, function (n) { if (n.cloneId != null && g[n.cloneId].length < 2) n.cloneId = null; });
    return t;
  }

  // ── Open and closed ──────────────────────────────────────────────────────

  // Show levels: lines above level n open, the rest closed. n = 0 opens everything.
  function expandToLevel(nodes, n) {
    var e = {};
    walk(nodes, function (x, p, i, depth) {
      if (x.children && x.children.length) e[x.id] = n === 0 ? true : depth < n - 1;
    });
    return e;
  }

  // Open every line above the given ones, so they can be seen.
  function reveal(nodes, expanded, ids) {
    var e = Object.assign({}, expanded);
    ids.forEach(function (id) { var hit = find(nodes, id); if (hit) hit.ancestors.forEach(function (a) { e[a.id] = true; }); });
    return e;
  }

  // ── Check boxes ──────────────────────────────────────────────────────────
  //
  // node.check is 'open' (an empty box), 'done' (a checked one) or not there (no box).
  // Separate from marks: Gather and Find's Mark All never touch it. Clones share it.

  function canCheck(n) { return n.type !== 'image' && !(n.wiki && n.wiki.as === 'kept'); }

  // state: 'open', 'done' or null (takes the box away)
  function setChecks(nodes, ids, state) {
    var t = copy(nodes), want = {}, touched = [];
    ids.forEach(function (id) { want[id] = true; });
    walk(t, function (n) {
      if (!want[n.id] || !canCheck(n)) return;
      if (state) n.check = state; else delete n.check;
      touched.push(n.id);
    });
    return touched.length ? syncTouched(t, touched) : nodes;
  }

  // The lines under the given ones that have nothing under them: the ones a checklist is made of.
  function endLines(nodes, ids) {
    var out = [];
    topmost(nodes, ids).forEach(function (id) {
      walk(find(nodes, id).node.children || [], function (n) { if (!(n.children && n.children.length) && canCheck(n)) out.push(n.id); });
    });
    return out;
  }

  // For every line with boxes somewhere under it: { done, total }, not counting its own box.
  function checkCounts(nodes) {
    var out = {};
    var count = function (list) {
      var sum = { done: 0, total: 0 };
      list.forEach(function (n) {
        var under = count(n.children || []);
        if (under.total) out[n.id] = under;
        sum.done += under.done + (n.check === 'done' ? 1 : 0);
        sum.total += under.total + (n.check ? 1 : 0);
      });
      return sum;
    };
    count(nodes);
    return out;
  }

  function boxSign(n) { return n.check === 'done' ? '☑ ' : n.check ? '☐ ' : ''; }   // in drawings, headings and print
  function boxText(n) { return n.check === 'done' ? '[x] ' : n.check ? '[ ] ' : ''; }   // in text and Markdown lists

  // ── Status ───────────────────────────────────────────────────────────────
  //
  // node.status is one of these, or not there. Each outline can have its own words for
  // them (statusWords); the ids and colours stay. The sign inside the dot says the same
  // as the colour, for anyone who cannot tell the colours apart. Clones share it.
  var STATUSES = [
    { id: 'stop',    word: 'Stop',    color: '#b91c1c', ink: '#ffffff', text: '#b91c1c', sign: '✕', dot: '🔴' },
    { id: 'caution', word: 'Caution', color: '#facc15', ink: '#000000', text: '#854d0e', sign: '!', dot: '🟡' },
    { id: 'go',      word: 'Go',      color: '#15803d', ink: '#ffffff', text: '#15803d', sign: '▶', dot: '🟢' },
    { id: 'unsure',  word: 'Unsure',  color: '#1d4ed8', ink: '#ffffff', text: '#1d4ed8', sign: '?', dot: '🔵' }
  ];
  function statusOf(id) { return STATUSES.filter(function (s) { return s.id === id; })[0] || null; }
  function statusWord(id, words) { var s = statusOf(id); return s ? String((words && words[id]) || '').trim() || s.word : ''; }

  // status: an id from the list, or null (takes it away)
  function setStatus(nodes, ids, status) {
    var t = copy(nodes), want = {}, touched = [];
    ids.forEach(function (id) { want[id] = true; });
    walk(t, function (n) {
      if (!want[n.id] || !canCheck(n)) return;
      if (statusOf(status)) n.status = status; else delete n.status;
      touched.push(n.id);
    });
    return touched.length ? syncTouched(t, touched) : nodes;
  }

  // The next one round: red, yellow, green, blue, none.
  function nextStatus(status) {
    var i = STATUSES.map(function (s) { return s.id; }).indexOf(status);
    return i + 1 < STATUSES.length ? STATUSES[i + 1].id : null;
  }

  // For every line with statuses somewhere under it: { stop: 2, go: 5 }, not counting its own. all: the whole outline.
  function statusCounts(nodes) {
    var out = { lines: {}, all: {} };
    var add = function (to, from) { Object.keys(from).forEach(function (k) { to[k] = (to[k] || 0) + from[k]; }); };
    var count = function (list) {
      var sum = {};
      list.forEach(function (n) {
        var under = count(n.children || []);
        if (Object.keys(under).length) out.lines[n.id] = under;
        add(sum, under);
        if (statusOf(n.status)) sum[n.status] = (sum[n.status] || 0) + 1;
      });
      return sum;
    };
    out.all = count(nodes);
    return out;
  }

  // The ids to leave out when only one status is shown: not that status, and nothing of that status under them.
  function hiddenByStatus(nodes, status) {
    var out = [];
    var look = function (n) {
      var keep = n.status === status;
      (n.children || []).forEach(function (c) { if (look(c)) keep = true; });
      if (!keep) out.push(n.id);
      return keep;
    };
    nodes.forEach(look);
    return out;
  }

  // "Status key: 🔴 Stop · 🟢 Go" for the statuses used, so the colours are not left to speak alone.
  function statusKey(nodes, words) {
    var used = statusCounts(nodes).all, has = false;
    walk(nodes, function (n) { if (/^Status key:/.test(plain(n.text))) has = true; });
    var list = STATUSES.filter(function (s) { return used[s.id]; });
    return list.length && !has ? 'Status key: ' + list.map(function (s) { return s.dot + ' ' + statusWord(s.id, words); }).join(' · ') : '';
  }

  // The signs a line starts with, in headings and drawings (lineSign) and in text and lists (lineText).
  function statusSign(n) { var s = statusOf(n.status); return s ? s.dot + ' ' : ''; }
  function signed(n) { return !!(n.check || statusOf(n.status)); }
  function lineSign(n) { return boxSign(n) + statusSign(n); }
  function lineText(n) { return boxText(n) + statusSign(n); }
  // "🔴 words" -> { status: 'stop', words: 'words' }
  function readStatus(words) {
    for (var i = 0; i < STATUSES.length; i++) {
      var d = STATUSES[i].dot;
      if (words.indexOf(d + ' ') === 0) return { status: STATUSES[i].id, words: words.slice(d.length).replace(/^\s+/, '') };
    }
    return { status: null, words: words };
  }

  // ── Mark and Gather ──────────────────────────────────────────────────────

  function setMarks(nodes, ids, on) {
    var t = copy(nodes), want = {}; ids.forEach(function (id) { want[id] = true; });
    walk(t, function (n) { if (want[n.id]) n.mark = on === undefined ? !n.mark : !!on; });
    return t;
  }

  function clearMarks(nodes) { var t = copy(nodes); walk(t, function (n) { n.mark = false; }); return t; }

  function markedIds(nodes) { var out = []; walk(nodes, function (n) { if (n.mark) out.push(n.id); }); return out; }

  // Gather: the marked lines come together under one line, as a move, a copy or clones.
  // Marks are cleared afterwards.
  function gather(nodes, targetId, how) {
    var marked = markedIds(nodes).filter(function (id) { return id !== targetId; });
    var tgt = find(nodes, targetId);
    if (!tgt) return { tree: nodes, count: 0 };
    // never gather a line into a line under it
    var above = {}; tgt.ancestors.forEach(function (a) { above[a.id] = true; });
    marked = topmost(nodes, marked).filter(function (id) { return !above[id]; });
    if (!marked.length) return { tree: nodes, count: 0 };
    var out;
    if (how === 'copy') out = copyTo(nodes, marked, targetId, 'last').tree;
    else if (how === 'clone') {
      var r = cloneLines(nodes, marked, targetId, 'last');
      if (r.refused) return { tree: nodes, count: 0, refused: true };
      out = r.tree;
    } else out = moveTo(nodes, marked, targetId, 'last');
    return { tree: clearMarks(out), count: marked.length };
  }

  // ── Find and Replace ─────────────────────────────────────────────────────

  function regexFor(query, caseSensitive) {
    var q = String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(q, caseSensitive ? 'g' : 'gi');
  }

  function matches(nodes, query, opts) {
    opts = opts || {};
    if (!String(query || '').trim()) return [];
    var re = regexFor(query, opts.caseSensitive), out = [];
    walk(nodes, function (n) {
      if (n.type === 'image') return;
      re.lastIndex = 0; var a = re.test(plain(n.text));
      re.lastIndex = 0; var b = opts.commentsToo !== false && re.test(n.comment || '');
      if (a || b) out.push(n.id);
    });
    return out;
  }

  // Replace inside the words only, never inside the formatting tags.
  function replaceInHtml(html, query, replacement, caseSensitive) {
    var re = regexFor(escapeHtml(query), caseSensitive), n = 0, rep = escapeHtml(replacement);
    var out = String(html || '').split(/(<[^>]+>)/).map(function (part) {
      if (part.charAt(0) === '<') return part;
      return part.replace(re, function () { n++; return rep; });
    }).join('');
    return { html: out, count: n };
  }

  // ids: only these lines (null = every line). Returns { tree, count }.
  function replace(nodes, query, replacement, opts) {
    opts = opts || {};
    if (!String(query || '')) return { tree: nodes, count: 0 };
    var t = copy(nodes), total = 0, touched = [], only = null;
    if (opts.ids) { only = {}; opts.ids.forEach(function (id) { only[id] = true; }); }
    walk(t, function (n) {
      if (n.type === 'image' || (only && !only[n.id])) return;
      var r = replaceInHtml(n.text, query, replacement, opts.caseSensitive);
      var c = 0;
      if (opts.commentsToo !== false && n.comment) {
        var re = regexFor(query, opts.caseSensitive);
        // one at a time, so that each highlight stays on its own words
        var from = 0, m;
        while ((re.lastIndex = from, m = re.exec(n.comment))) {
          var end = m.index + m[0].length, by = replacement.length - m[0].length, start = m.index;
          n.comment = n.comment.slice(0, start) + replacement + n.comment.slice(end);
          if (n.commentMarks) n.commentMarks = n.commentMarks.map(function (k) {
            return { from: k.from >= end ? k.from + by : k.from <= start ? k.from : start, to: k.to <= start ? k.to : k.to >= end ? k.to + by : start + replacement.length, color: k.color };
          }).filter(function (k) { return k.to > k.from; });
          c++; from = start + replacement.length;
        }
      }
      if (r.count || c) { n.text = r.html; total += r.count + c; touched.push(n.id); }
    });
    return { tree: total ? syncTouched(t, touched) : nodes, count: total };
  }

  // ── Rules (formatting by level) ──────────────────────────────────────────
  //
  // A rule hangs on a line (node.rules) or on the whole outline (docRules) and
  // covers levels `from`..`to` below it: 1 = the lines just under it. Fields:
  //   bold, italic, underline (true/false/undefined), color ('#rrggbb'),
  //   size ('small'|'normal'|'large'|'larger'), label (numbering style or 'none'),
  //   space (extra space above, in px).
  // The nearest rule wins: a rule on a closer line beats one further up, and on one
  // line the first rule that covers the level wins.

  var RULE_FIELDS = ['bold', 'italic', 'underline', 'color', 'size', 'label', 'space'];

  function ruleCovers(r, level) {
    var from = +r.from || 1, to = r.to === '' || r.to == null ? Infinity : +r.to;
    return level >= from && level <= to;
  }

  // Returns { id: { bold, italic, ... } } for every line that some rule touches.
  function effectiveRules(nodes, docRules) {
    var out = {};
    walk(nodes, function (n, p, i, depth, ancestors) {
      var style = {}, chain = [{ rules: docRules || [], depth: -1 }].concat(ancestors.map(function (a, k) { return { rules: a.rules || [], depth: k }; }));
      for (var c = 0; c < chain.length; c++) {
        var level = depth - chain[c].depth;
        for (var r = 0; r < chain[c].rules.length; r++) {
          var rule = chain[c].rules[r];
          if (!ruleCovers(rule, level)) continue;
          RULE_FIELDS.forEach(function (f) {
            if (rule[f] !== undefined && rule[f] !== '' && rule[f] !== null) {
              // later chain entries are nearer, so they overwrite; within one line the first wins
              if (!style['_' + f + c]) {
                style[f] = rule[f]; style['_' + f + c] = true;
                if (f === 'label') style.from = c ? { id: ancestors[c - 1].id, level: level } : null;   // which line set it, and how far under it this is
              }
            }
          });
        }
      }
      var clean = {}, any = false;
      RULE_FIELDS.forEach(function (f) { if (style[f] !== undefined) { clean[f] = style[f]; any = true; } });
      if (style.from) clean.labelFrom = style.from;
      if (any) out[n.id] = clean;
    });
    return out;
  }

  function setRules(nodes, id, rules) { return setFields(nodes, id, { rules: rules }); }

  // ── Numbering ────────────────────────────────────────────────────────────

  // Outline styles mixed in one outline. style: the whole outline's; rules: from effectiveRules.
  // Gives { id: { style, text, depth } } for every line. A style set on a line starts from its own
  // beginning under that line (I, or 1) unless the line itself has the same style; then it carries on.
  // A line picked by hand (node.ownLabel = { style, group }) counts only with the lines picked with it,
  // and the lines around it count as if it were not there.
  function lineLabels(nodes, rules, style) {
    var out = {};
    var go = function (list, depth, parent) {
      var rest = 0, groups = {};
      list.forEach(function (n) {
        var r = rules[n.id] || {}, st = r.label || style || 'default', d = depth, i, own = n.ownLabel;
        if (own && own.style !== st) {
          st = own.style;
          i = groups[own.group] = (groups[own.group] === undefined ? 0 : groups[own.group] + 1);
          d = parent && parent.style === st ? parent.depth + 1 : 0;
        } else {
          i = rest++;
          if (r.labelFrom) {
            var owner = out[r.labelFrom.id];
            d = r.labelFrom.level - 1 + (owner && owner.style === st ? owner.depth + 1 : 0);
          }
        }
        var prefix = st === 'numbered' && parent && parent.style === st && parent.text ? parent.text + '.' : '';
        out[n.id] = { style: st, depth: d, text: st === 'default' || st === 'none' ? '' : marker(st, d, i, prefix) };
        go(n.children || [], depth + 1, out[n.id]);
      });
    };
    go(nodes, 0, null);
    return out;
  }

  // One outline style on exactly these lines, wherever they are (label null: take it off).
  // under: everything under each of them too. Lines picked together count together; lines put
  // right beside others already picked, in the same style, join them.
  function labelLines(nodes, ids, label, under) {
    var t = copy(nodes), picked = {}, group = uid();
    if (under) ids = topmost(t, ids);
    ids.forEach(function (id) { picked[id] = true; });
    if (label) ids.some(function (id) {
      var hit = find(t, id); if (!hit) return false;
      return [hit.siblings[hit.index - 1], hit.siblings[hit.index + 1]].some(function (s) {
        if (s && !picked[s.id] && s.ownLabel && s.ownLabel.style === label) { group = s.ownLabel.group; return true; }
        return false;
      });
    });
    ids.forEach(function (id) {
      var hit = find(t, id); if (!hit) return;
      if (label) hit.node.ownLabel = { style: label, group: group }; else delete hit.node.ownLabel;
      if (!under) return;
      walk(hit.node.children || [], function (n) { delete n.ownLabel; if (n.rules) n.rules = withLabel(n.rules, 1, null, null); });
      hit.node.rules = withLabel(hit.node.rules, 1, null, label);
    });
    return syncTouched(t, ids);
  }

  // Put one outline style into a set of rules, for levels from..to (to null: all the way down),
  // or take it out (label null). Bold, size and the rest of each rule stay.
  function withLabel(rules, from, to, label) {
    var same = function (r) { return to == null || ((+r.from || 1) === from && +r.to === to); };
    var out = (rules || []).map(function (r) {
      var o = Object.assign({}, r);
      if (same(o)) delete o.label;
      return o;
    }).filter(function (r) { return RULE_FIELDS.some(function (f) { return r[f] !== undefined && r[f] !== ''; }); });
    if (!label) return out;
    var mine = { from: from, label: label };
    if (to != null) mine.to = to;
    return [mine].concat(out);
  }

  // The style a set of rules gives to exactly these levels, or null.
  function labelAt(rules, from, to) {
    var r = (rules || []).filter(function (x) { return x.label && (+x.from || 1) === from && (to == null ? x.to == null || x.to === '' : +x.to === to); })[0];
    return r ? r.label : null;
  }

  // Every line's own outline style taken off; the rest of its rules stay.
  function clearLineLabels(nodes) {
    var t = copy(nodes);
    walk(t, function (n) { delete n.ownLabel; if (n.rules && n.rules.some(function (r) { return r.label; })) n.rules = withLabel(n.rules, 1, null, null); });
    return t;
  }

  function toRoman(n, upper) {
    var vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
    var syms = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I'];
    var r = '';
    vals.forEach(function (v, i) { while (n >= v) { r += syms[i]; n -= v; } });
    return upper === false ? r.toLowerCase() : r;
  }

  function marker(style, depth, index, prefix) {
    if (style === 'numbered') return (prefix || '') + (index + 1);
    if (style === 'numeric') return (index + 1) + '.';
    if (style === 'harvard') {
      var d = depth % 5;
      if (d === 0) return toRoman(index + 1) + '.';
      if (d === 1) return String.fromCharCode(65 + index % 26) + '.';
      if (d === 2) return (index + 1) + '.';
      if (d === 3) return String.fromCharCode(97 + index % 26) + '.';
      return toRoman(index + 1, false) + '.';
    }
    if (style === 'bullets') return ['•', '◦', '▪', '▫', '–'][depth % 5];
    if (style === 'leaders') return ['→', '◆', '✦', '✧', '✔'][depth % 5];
    return '';
  }

  // ── Choosing what to print or export ─────────────────────────────────────
  //
  // scope: { ids: [..] (only these lines and what is under them), fromLevel, toLevel
  //          (1 = top lines), openOnly + expanded (only what is open on screen) }
  // Lines above fromLevel are dropped and their sub-lines move up.
  function scoped(nodes, scope) {
    scope = scope || {};
    var base = nodes;
    if (scope.ids && scope.ids.length) base = topmost(nodes, scope.ids).map(function (id) { return find(nodes, id).node; });
    var from = Math.max(1, +scope.fromLevel || 1), to = scope.toLevel ? +scope.toLevel : Infinity;
    var cut = function (list, level) {
      var out = [];
      list.forEach(function (n) {
        var kids = (n.children || []);
        if (scope.openOnly && scope.expanded && scope.expanded[n.id] === false) kids = [];
        if (level < from) { out = out.concat(cut(kids, level + 1)); return; }
        var o = Object.assign({}, n);
        o.children = level >= to ? [] : cut(kids, level + 1);
        out.push(o);
      });
      return out;
    };
    return cut(base, 1);
  }

  // ── Reading other outlines ───────────────────────────────────────────────

  // Indented text: tabs or spaces show the level; "- ", "* ", "• " and "1. " are dropped.
  function fromIndentedText(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').filter(function (l) { return l.trim(); });
    if (!lines.length) return [];
    var widths = lines.map(function (l) { var m = l.match(/^[\t ]*/)[0]; return m.replace(/\t/g, '    ').length; });
    var steps = widths.filter(function (w) { return w > 0; });
    var unit = steps.length ? steps.reduce(function (a, b) { return Math.min(a, b); }) : 1;
    var rootList = [], stack = [{ level: -1, children: rootList }];
    lines.forEach(function (l, i) {
      var level = Math.round(widths[i] / unit);
      var words = l.trim().replace(/^([-*•+]|\d+[.)])\s+/, '');
      var box = words.match(/^\[([ xX])\]\s+/);
      if (box) words = words.slice(box[0].length);
      var st = readStatus(words);
      var n = blank(escapeHtml(st.words));
      if (st.status) n.status = st.status;
      if (box) n.check = box[1] === ' ' ? 'open' : 'done';
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      stack[stack.length - 1].children.push(n);
      stack.push({ level: level, children: n.children });
    });
    return rootList;
  }

  function toIndentedText(nodes, depth) {
    depth = depth || 0;
    var out = '';
    nodes.forEach(function (n) {
      out += '\t'.repeat(depth) + lineText(n) + (n.type === 'image' ? '[picture: ' + (n.alt || '') + ']' : plain(n.text)) + '\n';
      out += toIndentedText(n.children || [], depth + 1);
    });
    return out;
  }

  // OPML: needs a DOMParser (the browser has one). Comments come from _note.
  function fromOPML(xml, DOMParserImpl) {
    var P = DOMParserImpl || (typeof DOMParser !== 'undefined' ? DOMParser : null);
    if (!P) throw new Error('No XML reader here');
    var doc = new P().parseFromString(xml, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('This file is not OPML that can be read');
    var body = doc.getElementsByTagName('body')[0];
    if (!body) throw new Error('This OPML file has no body');
    var groups = {};
    var read = function (el) {
      var out = [];
      for (var i = 0; i < el.childNodes.length; i++) {
        var c = el.childNodes[i];
        if (c.nodeType !== 1 || c.nodeName.toLowerCase() !== 'outline') continue;
        var n = blank(escapeHtml(c.getAttribute('text') || c.getAttribute('title') || ''));
        n.comment = c.getAttribute('_note') || '';
        var st = c.getAttribute('_status');   // OmniOutliner's name for it
        if (st === 'checked' || st === 'unchecked') n.check = st === 'checked' ? 'done' : 'open';
        if (statusOf(c.getAttribute('_rcnStatus'))) n.status = c.getAttribute('_rcnStatus');
        var cl = c.getAttribute('_cloneId');
        if (cl) { n.cloneId = cl; groups[cl] = (groups[cl] || 0) + 1; }
        n.children = read(c);
        out.push(n);
      }
      return out;
    };
    var titleEl = doc.getElementsByTagName('title')[0];
    var lines = read(body);
    // copies come back as separate lines; tie them again by cid so they stay in step
    var firstByGroup = {};
    walk(lines, function (n) {
      if (n.cloneId == null) return;
      if (groups[n.cloneId] < 2) { n.cloneId = null; return; }
      if (!firstByGroup[n.cloneId]) { firstByGroup[n.cloneId] = n; ensureCids(n); }
      return false;
    });
    Object.keys(firstByGroup).forEach(function (g) { syncFrom(lines, firstByGroup[g].id); });
    return { title: titleEl ? titleEl.textContent : '', outline: lines };
  }

  function escapeXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;').replace(/\n/g, '&#10;');
  }

  function toOPML(nodes, title) {
    var build = function (list, depth) {
      return list.map(function (n) {
        var pad = '  '.repeat(depth + 2);
        var text = n.type === 'image' ? '[picture: ' + (n.alt || '') + ']' : plain(String(n.text || '').replace(/<br\s*\/?>/gi, '\n'));
        var x = pad + '<outline text="' + escapeXml(text) + '"';
        if (n.comment && n.comment.trim()) x += ' _note="' + escapeXml(n.comment) + '"';
        if (n.check) x += ' _status="' + (n.check === 'done' ? 'checked' : 'unchecked') + '"';
        if (statusOf(n.status)) x += ' _rcnStatus="' + n.status + '"';
        if (n.cloneId != null) x += ' _cloneId="' + escapeXml(n.cloneId) + '"';
        if (n.children && n.children.length) return x + '>\n' + build(n.children, depth + 1) + pad + '</outline>\n';
        return x + '/>\n';
      }).join('');
    };
    var now = new Date().toUTCString();
    return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head>\n    <title>' + escapeXml(title || 'Outline') + '</title>\n    <dateCreated>' + now + '</dateCreated>\n    <dateModified>' + now + '</dateModified>\n  </head>\n  <body>\n' + build(nodes, 0) + '  </body>\n</opml>\n';
  }

  // ── Loop notes (an experiment, Dec 2026) ─────────────────────────────────
  //
  // An outline is a tree, so it has no place for an arrow that leads back up, or across to
  // another branch. A loop note keeps that arrow on the line it starts from:
  //   node.loops = [{ id, to, was, words, sign, name, kind }]
  //   to     the id of the line it leads to, so renaming that line does no harm
  //   was    that line's words when last chosen, for when the line has been deleted
  //   words  the arrow, as a sentence
  //   sign   '+' more leads to more, '-' more leads to less, '' not said
  //   note   more about the arrow, such as its source (brought in from the Graph Tool)
  //   sign   can also be '?', a sign the drawing says is an open question
  //   kind   'grows' on itself, 'steady' holds itself steady, '' not said (loops only)
  // Clones share their loop notes: what a line leads to is true wherever the line stands.

  // The line a note leads to. If it was one copy of a clone and has gone, the same line under another copy.
  function loopTarget(nodes, l) {
    var id = String(l.to), exact = null, twin = null;
    walk(nodes, function (n) { if (String(n.id) === id) exact = exact || n; else if (n.cid != null && String(n.cid) === id) twin = twin || n; });
    return exact || twin;
  }

  // One key for a line and all its clones, so they count as the same thing.
  function sameLineKeys(nodes) {
    var keys = {};
    walk(nodes, function (n, p, i, d, anc) {
      keys[n.id] = n.cloneId != null ? 'c' + n.cloneId
        : n.cid != null && anc.some(function (a) { return a.cloneId != null; }) ? 'k' + n.cid : 'i' + n.id;
    });
    return keys;
  }

  // Every loop note, worked out in one pass:
  //   { from: { lineId: [{ note, target, words, isLoop }] }, into: { lineId: [{ id, words, isLoop }] } }
  // isLoop: following the outline down, and the other notes, the target leads to this line again.
  function loopMap(nodes) {
    var from = {}, into = {}, all = [];
    walk(nodes, function (n) { (n.loops || []).forEach(function (l) { all.push({ line: n, note: l, target: loopTarget(nodes, l) }); }); });
    if (!all.length) return { from: from, into: into, count: 0 };
    var keys = sameLineKeys(nodes), next = {};
    var arrow = function (a, b) { (next[a] = next[a] || {})[b] = true; };
    walk(nodes, function (n, p) { if (p) arrow(keys[p.id], keys[n.id]); });
    all.forEach(function (x) { if (x.target) arrow(keys[x.line.id], keys[x.target.id]); });
    var leads = function (a, b) {
      var seen = {}, todo = [a];
      while (todo.length) { var k = todo.pop(); if (k === b) return true; if (seen[k]) continue; seen[k] = true; todo = todo.concat(Object.keys(next[k] || {})); }
      return false;
    };
    all.forEach(function (x) {
      var isLoop = !!x.target && leads(keys[x.target.id], keys[x.line.id]);
      (from[x.line.id] = from[x.line.id] || []).push({ note: x.note, target: x.target, isLoop: isLoop, words: x.target ? plain(x.target.text).trim() || '(blank)' : x.note.was || '' });
      if (x.target) (into[x.target.id] = into[x.target.id] || []).push({ id: x.line.id, isLoop: isLoop, words: plain(x.line.text).trim() || '(blank)' });
    });
    return { from: from, into: into, count: all.length };
  }

  function loopLead(l) { return l.isLoop ? '↩ Leads back to' : '↪ Also leads to'; }
  function loopSignWords(sign) { return sign === '+' ? 'More leads to more' : sign === '-' ? 'More leads to less' : sign === '?' ? 'Not yet known whether more leads to more or to less' : ''; }
  function loopKindWords(l) {
    var name = String(l.note.name || '').trim(), kind = l.isLoop ? l.note.kind : '';
    var says = kind === 'grows' ? 'grows on itself' : kind === 'steady' ? 'holds itself steady' : '';
    if (!l.isLoop) return '';
    return name && says ? 'Loop “' + name + '” ' + says : name ? 'Loop “' + name + '”' : says ? 'This loop ' + says : '';
  }
  // The whole note as plain words, for print, Markdown, wiki pages and hover notes.
  function loopSentence(l) {
    var end = function (s) { s = String(s || '').trim(); return !s ? '' : /[.!?…]["”’')]*$/.test(s) ? s : s + '.'; };
    var first = loopLead(l) + ' “' + l.words + '”' + (l.target ? '' : ' (that line has been deleted)');
    return [end(first), end(l.note.words), end(loopSignWords(l.note.sign)), end(loopKindWords(l)), end(l.note.note)].filter(Boolean).join(' ');
  }

  // The arrow from the line above to this one, when it says more than "goes under":
  //   node.via = { from, words, sign, note }
  // from is the id of the line above. Move the line under another one and the words no longer
  // hold, so they are not shown or drawn; move it back and they return.
  function viaOf(n, parent) {
    var v = n.via;
    return v && parent && (String(v.from) === String(parent.id) || (parent.cid != null && String(v.from) === String(parent.cid))) ? v : null;
  }
  function viaMap(nodes) {
    var out = {};
    walk(nodes, function (n, p) { var v = viaOf(n, p); if (v) out[n.id] = v; });
    return out;
  }
  function viaWords(v) {
    return [v.words, loopSignWords(v.sign), v.note].map(function (s) { return String(s || '').trim(); }).filter(Boolean)
      .map(function (s) { return /[.!?…]["”’')]*$/.test(s) ? s : s + '.'; }).join(' ');
  }
  function setVia(nodes, id, fields) {
    var hit = find(nodes, id); if (!hit || !hit.parent) return nodes;
    return setFields(nodes, id, { via: fields ? Object.assign({ words: '', sign: '', note: '' }, viaOf(hit.node, hit.parent) || {}, fields, { from: hit.parent.id }) : undefined });
  }

  function addLoop(nodes, id, toId) {
    var hit = find(nodes, id), to = find(nodes, toId);
    if (!hit || !to || id === toId) return { tree: nodes, id: null };
    var l = { id: uid(), to: toId, was: plain(to.node.text).trim(), words: '', sign: '', name: '', kind: '' };
    return { tree: setFields(nodes, id, { loops: (hit.node.loops || []).concat([l]) }), id: l.id };
  }
  function setLoop(nodes, id, loopId, fields) {
    var hit = find(nodes, id); if (!hit) return nodes;
    if (fields.to !== undefined) { var to = find(nodes, fields.to); if (!to || fields.to === id) return nodes; fields = Object.assign({}, fields, { was: plain(to.node.text).trim() }); }
    return setFields(nodes, id, { loops: (hit.node.loops || []).map(function (l) { return l.id === loopId ? Object.assign({}, l, fields) : l; }) });
  }
  function removeLoop(nodes, id, loopId) {
    var hit = find(nodes, id); if (!hit) return nodes;
    return setFields(nodes, id, { loops: (hit.node.loops || []).filter(function (l) { return l.id !== loopId; }) });
  }
  // Two lines become one: the joined line keeps both lines' notes, and notes that led to the one that went lead to it.
  function joinLoops(t, gone, stays) {
    if (gone.loops && gone.loops.length) stays.loops = (stays.loops || []).concat(gone.loops);
    walk(t, function (n) { (n.loops || []).forEach(function (l) { if (String(l.to) === String(gone.id)) l.to = stays.id; }); });
    if (stays.loops) stays.loops = stays.loops.filter(function (l) { return String(l.to) !== String(stays.id); });
  }

  // For exports that know only comments: each loop note added to its line's comment as words.
  // whole: the full outline, when only part of it is going out.
  function loopsAsComments(nodes, whole) {
    var map = loopMap(whole || nodes), vias = viaMap(whole || nodes);
    if (!map.count && !Object.keys(vias).length) return nodes;
    var t = copy(nodes);
    walk(t, function (n) {
      var list = map.from[n.id] || [], via = vias[n.id] ? viaWords(vias[n.id]) : '';
      delete n.loops; delete n.via;
      if (!list.length && !via) return;
      var was = String(n.comment || '');
      n.comment = [via ? '↓ ' + via : '', was.trim()].concat(list.map(loopSentence)).filter(Boolean).join('\n');
      if (n.commentMarks) n.commentMarks = moveMarks(moveMarks(n.commentMarks, was, was.trim()), was.trim(), n.comment);
    });
    return t;
  }

  // The loop notes as arrows on the tree chart. Each one goes round the outside, on the nearer
  // side, so it does not run through the boxes. Returns how many could not be drawn.
  function drawLoops(nodes, loops, shown, drawnFrom, edges, size) {
    var groups = {}, order = [], left = 0, keys = sameLineKeys(nodes), out = { L: 0, R: 0 };
    drawnFrom.forEach(function (id) {
      loops.from[id].forEach(function (l) { if (!groups[l.note.id]) { groups[l.note.id] = []; order.push(l.note.id); } groups[l.note.id].push({ from: id, l: l }); });
    });
    var known = {};
    Object.keys(loops.from).forEach(function (id) { loops.from[id].forEach(function (l) { known[l.note.id] = true; }); });
    left = Object.keys(known).filter(function (k) { return !groups[k]; }).length;
    order.forEach(function (k) {
      // Clones share a note: one arrow is enough. Take the copy that stands under the line it leads
      // back to, and if the very line is not in the drawing, a clone of it that is.
      var best = null;
      groups[k].forEach(function (g) {
        if (!g.l.target) return;
        var up = find(nodes, g.from).ancestors.filter(function (a) { return keys[a.id] === keys[g.l.target.id] || (a.cid != null && String(a.cid) === String(g.l.note.to)); })[0];
        var to = up && shown[up.id] ? up.id : shown[g.l.target.id] ? g.l.target.id
          : Object.keys(shown).filter(function (id) { return keys[id] !== undefined && keys[id] === keys[g.l.target.id]; })[0];
        if (to != null && (!best || (up && !best.up))) best = { from: g.from, to: to, up: !!up, l: g.l };
      });
      if (!best) { left++; return; }
      var a = shown[best.from], b = shown[best.to], l = best.l, mid = (a.x + b.x) / 2;
      var min = -size.W / 2, max = (Math.max(1, size.slots) - 1) * (size.W + size.GAP) + size.W / 2;
      var side = mid * 2 < min + max ? 'L' : 'R', step = 90 + 80 * out[side]++;
      var pass = side === 'L' ? min - step : max + step;            // where the middle of the arrow goes
      var words = String(l.note.words || '').trim();
      edges.push({
        id: 'loop' + edges.length, type: l.isLoop ? 'lg_loop' : 'lg_also', src: String(best.from), tgt: String(best.to),
        label: words || (l.isLoop ? 'leads back to' : 'also leads to'), polarity: /^[-+?]$/.test(l.note.sign) ? l.note.sign : 'none',
        color: l.isLoop ? '#b45309' : '#0f766e', width: 2.5, dash: 'solid', fontSize: 12, fontColor: '#000000',
        curved: true, cpxUser: Math.round(2 * pass - mid), cpyUser: Math.round((a.y + b.y) / 2), note: loopSentence(l), props: {}
      });
    });
    return left;
  }

  // ── From the Graph Tool: a drawing read as an outline ────────────────────
  //
  // graphInfo(g) says what is in the drawing, for the person to choose how to read it.
  // fromGraph(g, { start }) makes the lines. Each box is one line. Following the arrows from the
  // starting box, a box goes under the one that leads to it, and that arrow's words go on the
  // line (via). An arrow to a box that already has its line becomes a loop note. Going all the
  // way down before going across means every loop is closed by an arrow back up to a line above.
  // A drawing with boxes inside boxes (Parts), or one MORE drew itself, keeps its own levels.
  function readGraph(g) {
    var boxes = {}, list = [], arrows = [], lost = { boxes: 0, arrows: 0 };
    (g.nodes || []).forEach(function (n) {
      if (!n || n.id == null || boxes[n.id]) { lost.boxes++; return; }
      boxes[n.id] = n; list.push(n);
    });
    (g.edges || []).forEach(function (e, i) {
      if (!e || !boxes[e.src] || !boxes[e.tgt]) { lost.arrows++; return; }
      arrows.push({ e: e, i: i, src: String(e.src), tgt: String(e.tgt) });
    });
    var fromMore = !!(boxes.__title && boxes.__title.type === 'lg_title');
    var up = {};      // the level the drawing itself gives: box -> { of, arrow }
    if (fromMore) arrows.forEach(function (a) { if ((a.e.type === 'lg_under' || a.e.type === 'lg_leads') && !up[a.tgt]) { up[a.tgt] = { of: a.src, a: a }; a.level = true; } });
    else list.forEach(function (n) { if (n.parent != null && String(n.parent) !== String(n.id) && boxes[n.parent]) up[n.id] = { of: String(n.parent), a: null }; });
    // a chain that comes back to itself is broken where it was found
    Object.keys(up).forEach(function (id) {
      var c = up[id].of, k = 0;
      while (c && k++ < 5000) { if (c === id) { if (up[id].a) up[id].a.level = false; delete up[id]; break; } c = up[c] && up[c].of; }
    });
    return { boxes: boxes, list: list, arrows: arrows, lost: lost, up: up, levels: Object.keys(up).length > 0, fromMore: fromMore };
  }
  var byPlace = function (a, b) { return (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0); };
  function boxWords(n) {
    var s = String((n.props && n.props.allWords) || n.label || '').replace(/\s*\n\s*/g, ' ').trim();
    if (n.type === 'lg_clone') s = s.replace(/^⚡ /, '');
    return s;
  }
  // The boxes to start from: first the one that leads to the most others (then the larger, then
  // the higher), then the same again among those not reached yet.
  function startOrder(r, first) {
    var next = {}, seen = {}, order = [];
    r.arrows.forEach(function (a) { (next[a.src] = next[a.src] || []).push(a.tgt); });
    var reach = function (id, into) { var todo = [id], n = 0; while (todo.length) { var k = todo.pop(); if (into[k]) continue; into[k] = true; n++; todo = todo.concat(next[k] || []); } return n; };
    if (first != null && r.boxes[first]) { order.push(String(first)); reach(String(first), seen); }
    var ranked = r.list.map(function (n) { return { n: n, id: String(n.id), far: reach(String(n.id), {}), size: (n.w || 0) * (n.h || 0) }; })
      .sort(function (a, b) { return b.far - a.far || b.size - a.size || byPlace(a.n, b.n); });
    ranked.forEach(function (x) { if (!seen[x.id]) { order.push(x.id); reach(x.id, seen); } });
    return order;
  }
  function graphInfo(g) {
    var r = readGraph(g), order = r.levels ? [] : startOrder(r, null);
    return {
      title: String(g.modelName || '').replace(/\s+/g, ' ').trim(), boxes: r.list.length - (r.fromMore ? 1 : 0), arrows: r.arrows.length,
      loops: Object.keys(g.cldLoopNames || {}).length, levels: r.levels, fromMore: r.fromMore, start: order[0] || null,
      starts: r.list.slice().sort(byPlace).map(function (n) { return { id: String(n.id), words: boxWords(n) || '(blank)' }; })
    };
  }

  function fromGraph(g, opts) {
    opts = opts || {};
    var r = readGraph(g), lines = {}, tops = [], seen = {}, back = [];
    var sign = function (e) { return /^[-+?]$/.test(e.polarity) ? e.polarity : ''; };
    var words = function (e) { return String(e.label || '').replace(/\s*\n\s*/g, ' ').trim(); };
    var noteOf = function (e) { return String(e.note || '').trim(); };
    r.list.forEach(function (n) {
      var text = boxWords(n), box = null, st = { status: null, words: text };
      if (r.fromMore) {
        var m = /^([☐☑])\s*/.exec(text); if (m) { box = m[1] === '☑' ? 'done' : 'open'; text = text.slice(m[0].length); }
        st = readStatus(text);
      }
      var o = blank(escapeHtml(st.words)); o.id = String(n.id);
      o.comment = String(n.note || '').trim();
      if (r.fromMore) o.comment = o.comment.replace(/\n?A clone: changes to it show in every copy\.$/, '');
      if (box) o.check = box;
      if (st.status) o.status = st.status;
      lines[o.id] = o;
    });
    var under = function (id, of, a) {
      lines[of].children.push(lines[id]);
      if (a && a.e.type !== 'lg_under') lines[id].via = { from: of, words: words(a.e), sign: sign(a.e), note: noteOf(a.e) };
    };
    if (r.levels || r.fromMore) {
      r.list.slice().sort(byPlace).forEach(function (n) {
        var id = String(n.id), u = r.up[id];
        if (r.fromMore && id === '__title') return;
        if (u && !(r.fromMore && u.of === '__title')) under(id, u.of, u.a); else tops.push(lines[id]);
      });
      r.arrows.forEach(function (a) { if (!a.level) back.push(a); });
    } else {
      var out = {};
      r.arrows.forEach(function (a) { (out[a.src] = out[a.src] || []).push(a); });
      Object.keys(out).forEach(function (k) { out[k].sort(function (a, b) { return byPlace(r.boxes[a.tgt], r.boxes[b.tgt]) || a.i - b.i; }); });
      startOrder(r, opts.start).forEach(function (s) {
        if (seen[s]) return;
        seen[s] = true; tops.push(lines[s]);
        var stack = [{ id: s, k: 0 }];
        while (stack.length) {
          var at = stack[stack.length - 1], a = (out[at.id] || [])[at.k++];
          if (!a) { stack.pop(); continue; }
          if (seen[a.tgt]) { back.push(a); continue; }
          seen[a.tgt] = true; under(a.tgt, at.id, a); stack.push({ id: a.tgt, k: 0 });
        }
      });
    }
    // Boxes with no arrows at all come last, together.
    if (!r.levels && !r.fromMore) {
      var touched = {}; r.arrows.forEach(function (a) { touched[a.src] = touched[a.tgt] = true; });
      var alone = tops.filter(function (n) { return !touched[n.id]; });
      if (alone.length > 1 && alone.length < tops.length) {
        tops = tops.filter(function (n) { return touched[n.id]; });
        var box = blank('Not connected to anything in the drawing'); box.children = alone; tops.push(box);
      }
    }
    // What is left: the arrows back up, or across.
    var names = g.cldLoopNames || {}, parent = {}, viaSign = {};
    walk(tops, function (n, p) { parent[n.id] = p ? p.id : null; viaSign[n.id] = viaOf(n, p) ? n.via.sign : ''; });
    back.forEach(function (a) {
      var l = { id: uid(), to: a.tgt, was: plain(lines[a.tgt].text), words: words(a.e), sign: sign(a.e), name: '', kind: '', note: noteOf(a.e) };
      if (r.fromMore && a.e.type !== 'lg_under' && /^(↩|↪)/.test(l.note)) l.note = '';      // MORE wrote that note itself
      if (r.fromMore && (l.words === 'leads back to' || l.words === 'also leads to')) l.words = '';
      // Round the loop: from the line it leads to, down to this one. With every sign known, what it does is known.
      var path = [], c = a.src, signs = [l.sign];
      while (c != null && c !== a.tgt) { path.push(c); signs.push(viaSign[c]); c = parent[c]; }
      if (c === a.tgt) {
        path.push(c);
        l.name = String(names[path.slice().sort().join(',')] || '');
        if (signs.every(function (s) { return s === '+' || s === '-'; })) l.kind = signs.filter(function (s) { return s === '-'; }).length % 2 ? 'steady' : 'grows';
      }
      (lines[a.src].loops = lines[a.src].loops || []).push(l);
    });
    // The loops the drawing names, each with its way round: in the outline itself a loop is spread over several lines.
    var named = Object.keys(names).filter(function (k) { return String(names[k] || '').trim(); });
    var at = {}, count = 0; walk(tops, function (n) { at[n.id] = count++; });      // each loop starts at its first line in the outline
    var loopLines = named.map(function (k) {
      var n = blank(escapeHtml(String(names[k]).trim()));
      var way = k.split(',').every(function (id) { return lines[id]; }) ? roundTrip(k.split(',').sort(function (a, b) { return at[a] - at[b]; }), r.arrows) : null;
      n.notDrawn = true;
      if (way) n.children = way.map(function (id) { var c = blank(lines[id].text); c.notDrawn = true; return c; });
      else n.comment = 'The drawing names this loop, but its arrows no longer go all the way round.';
      if (way) n.comment = 'The last line leads back to the first.';
      return n;
    });
    if (loopLines.length) { var all = blank('Loops named in the drawing'); all.notDrawn = true; all.children = loopLines; tops.push(all); }
    var about = String(g.modelNote || '').trim();
    if (about && !r.fromMore) { var note = blank('About the drawing'); note.comment = about; note.notDrawn = true; tops.push(note); }
    return { title: String(g.modelName || '').replace(/\s+/g, ' ').trim().replace(/ — tree chart$/, ''), outline: tops, boxes: Object.keys(lines).length - (r.fromMore ? 1 : 0), notes: back.length, lost: r.lost };
  }
  // The boxes of a loop in the order the arrows go round them, or null.
  function roundTrip(ids, arrows) {
    if (!ids.length) return null;
    var inside = {}, next = {}, tries = 0;
    ids.forEach(function (id) { inside[id] = true; });
    arrows.forEach(function (a) { if (inside[a.src] && inside[a.tgt]) (next[a.src] = next[a.src] || []).push(a.tgt); });
    var go = function (path, used) {
      if (++tries > 20000) return null;
      var last = path[path.length - 1], to = next[last] || [];
      if (path.length === ids.length) return to.indexOf(path[0]) >= 0 ? path : null;
      for (var i = 0; i < to.length; i++) {
        if (used[to[i]]) continue;
        used[to[i]] = true;
        var found = go(path.concat([to[i]]), used);
        if (found) return found;
        used[to[i]] = false;
      }
      return null;
    };
    var used = {}; used[ids[0]] = true;
    return go([ids[0]], used);
  }
  // New ids for lines being added to an outline that may already use the same ones.
  function freshIds(list) {
    var t = copy(list), now = {};
    walk(t, function (x) { var was = String(x.id); x.id = uid(); now[was] = x.id; });
    walk(t, function (x) {
      (x.loops || []).forEach(function (l) { l.id = uid(); if (now[String(l.to)]) l.to = now[String(l.to)]; });
      if (x.via && now[String(x.via.from)]) x.via.from = now[String(x.via.from)];
    });
    return t;
  }

  // ── Send to Graph Tool: the outline drawn as a tree chart ───────────────
  //
  // Top line at the top, each line's sub-lines in a row below it. Closed lines keep
  // their sub-lines out of the drawing, so it matches what is open on screen.
  function toGraph(nodes, title, opts) {
    opts = opts || {};
    var expanded = opts.expanded || null;
    var W = 170, H = 58, GAP = 26, ROW = 120;
    var out = [], edges = [], en = 0, slot = 0;
    var loops = loopMap(opts.whole || nodes), vias = viaMap(opts.whole || nodes), shown = {}, drawnFrom = [];
    var label = function (n) {
      var s = n.type === 'image' ? '[picture] ' + (n.alt || '') : plain(n.text).trim();
      if (!s) s = '(blank)';
      s = lineSign(n) + s;
      return s.length > 90 ? s.slice(0, 88) + '…' : s;
    };
    var place = function (n, depth, parentId) {
      var kids = (n.children || []).filter(function () { return isOpen(expanded, n); });
      var xs = [];
      kids.forEach(function (k) { xs.push(place(k, depth + 1, n.id)); });
      var x = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : (slot++) * (W + GAP);
      shown[n.id] = { x: x, y: (depth + 1) * ROW, node: n };
      if (loops.from[n.id]) drawnFrom.push(n.id);
      var isClone = n.cloneId != null;
      out.push({
        id: String(n.id), type: isClone ? 'lg_clone' : 'lg_line', label: (isClone ? '⚡ ' : '') + label(n),
        x: Math.round(x), y: (depth + 1) * ROW, w: W, h: H, shape: 'rounded',
        color: n.mark ? '#fef3c7' : '#ffffff', fontColor: '#000000', borderColor: isClone ? '#7c3aed' : '#475569',
        borderWidth: 2, borderDash: isClone ? 'dashed' : 'solid', fontSize: 12, icon: '',
        note: (n.comment || '') + (isClone ? (n.comment ? '\n' : '') + 'A clone: changes to it show in every copy.' : ''),
        props: Object.assign({ outlineId: String(n.id), level: depth + 1 }, plain(n.text).trim().length > 80 ? { allWords: plain(n.text).trim() } : {})
      });
      var v = parentId != null ? vias[n.id] : null;
      if (v) edges.push({ id: 'e' + (++en), type: 'lg_leads', src: String(parentId), tgt: String(n.id), label: String(v.words || '').trim(), polarity: /^[-+?]$/.test(v.sign) ? v.sign : 'none', color: '#1d4ed8', width: 2, dash: 'solid', fontSize: 12, fontColor: '#000000', curved: false, note: String(v.note || ''), props: {} });
      else if (parentId != null) edges.push({ id: 'e' + (++en), type: 'lg_under', src: String(parentId), tgt: String(n.id), label: '', polarity: 'none', color: '#64748b', width: 1.5, dash: 'solid', fontSize: 10, fontColor: '#000000', curved: false, note: '', props: {} });
      return x;
    };
    var top = { id: '__title', text: escapeHtml(title || 'Outline'), children: nodes };
    // the list of loops and the drawing's own note, brought in from a drawing, are not boxes in it
    nodes = nodes.filter(function (n) { return !n.notDrawn; });
    // the title is the root box of the chart
    var xs = nodes.map(function (n) { return place(n, 1, '__title'); });
    var rx = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : 0;
    out.push({ id: '__title', type: 'lg_title', label: plain(top.text), x: Math.round(rx), y: ROW, w: W + 40, h: H + 6, shape: 'rect', color: '#fff7ed', fontColor: '#000000', borderColor: '#c2410c', borderWidth: 3, borderDash: 'solid', fontSize: 14, icon: '', note: 'The outline this tree chart was drawn from.', props: {} });
    var left = drawLoops(nodes, loops, shown, drawnFrom, edges, { W: W, slots: slot, GAP: GAP });
    var legend = [
      { id: 'lg_title', kind: 'node', label: 'The outline', icon: '', color: '#fff7ed', borderColor: '#c2410c', borderWidth: 3 },
      { id: 'lg_line', kind: 'node', label: 'A line of the outline', icon: '', color: '#ffffff', borderColor: '#475569', borderWidth: 2 },
      { id: 'lg_clone', kind: 'node', label: 'A clone (⚡): the same line in more than one place', icon: '', color: '#ffffff', borderColor: '#7c3aed', borderWidth: 2 },
      { id: 'lg_under', kind: 'edge', label: 'has under it', color: '#64748b', width: 1.5, dash: 'solid' },
      { id: 'lg_leads', kind: 'edge', label: 'leads to', color: '#1d4ed8', width: 2, dash: 'solid' },
      { id: 'lg_loop', kind: 'edge', label: 'leads back to (makes a loop)', color: '#b45309', width: 2.5, dash: 'solid' },
      { id: 'lg_also', kind: 'edge', label: 'also leads to', color: '#0f766e', width: 2.5, dash: 'solid' }
    ];
    return {
      version: '1.0', mode: 'select', modelName: plain(title || 'Outline') + ' — tree chart',
      modelNote: 'Drawn from MORE Outliner. Each line points to the lines under it. Lines closed in the outline were left out.' + (opts.hoisted ? ' Only the hoisted branch is drawn.' : '') +
        (left ? ' ' + left + ' loop note' + (left === 1 ? ' is' : 's are') + ' not drawn, because a line at one end is closed or not part of this drawing.' : ''),
      canvasBg: '#ffffff', legendVisible: true, nodes: out, edges: edges,
      legendEntries: legend.filter(function (r) { return out.some(function (n) { return n.type === r.id; }) || edges.some(function (e) { return e.type === r.id; }); })
    };
  }

  // ── FedWiki pages ⇄ outlines ────────────────────────────────────────────
  //
  // fromFedWikiPage(page, opts) turns a wiki page (its JSON: title + story) into lines:
  //   headings (# ## ###) become lines, and what follows a heading goes under it;
  //   a paragraph that opens in bold ("**Section 1: Purpose** text") becomes a line
  //     of the bold words with the rest under it, and the paragraphs after it go under
  //     it too, until the next heading, bold opening or rule (---) (opts.leads: false turns this off);
  //   a list goes under the paragraph just before it, one line per point, sub-points under points;
  //   a quote ("> ...") right after a line becomes that line's comment;
  //   any other item (a drawing, a picture, html, code...) is kept whole on a line of
  //     its own, "[type] first words", and goes back to the wiki unchanged.
  // Each line remembers where it came from (node.wiki). toFedWikiPage(lines, title)
  // writes a page back: a line nobody changed gives back its item exactly, with its
  // item id; a changed or new line is written fresh as markdown. So a page taken out
  // and put back unchanged comes back the same, and lines made in the outliner become
  // headings, paragraphs and lists:
  //   a line with lines under it becomes a heading (## then ###, opts.headingLevels deep);
  //   deeper, it becomes a paragraph, and lines under it that have nothing under them
  //     become one list;
  //   a comment becomes a quote ("> ") after its line; a blank line in a comment starts a new quote.

  function wikiSlug(name) { return String(name).replace(/\s/g, '-').replace(/[^A-Za-z0-9-]/g, '').toLowerCase(); }

  function wikiItemId() {
    var s = ''; for (var i = 0; i < 16; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)];
    return s;
  }

  function decodeEntities(s) {
    return String(s).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); }).replace(/&amp;/g, '&');
  }

  // Words from the wiki → the small HTML a line holds (strong, em, code, a).
  function wikiInlineToHtml(md, type, site) {
    var keep = [], hold = function (h) { keep.push(h); return '\u0001' + (keep.length - 1) + '\u0002'; };
    var link = function (name) {
      return hold('<a class="wiki" href="' + (site || '') + '/view/' + wikiSlug(name) + '" target="_blank">' + escapeHtml(name) + '</a>');
    };
    var s = String(md || '');
    s = s.replace(/\[\[([^\]]+)\]\]/g, function (m, name) { return link(name); });
    if (type === 'paragraph') {
      s = s.replace(/\[(https?:\/\/\S+) ([^\]]+)\]/g, function (m, url, words) { return hold('<a href="' + escapeHtml(url) + '" target="_blank">' + escapeHtml(words) + '</a>'); });
      s = escapeHtml(s);
    } else {
      s = s.replace(/`([^`]+)`/g, function (m, c) { return hold('<code>' + escapeHtml(c) + '</code>'); });
      s = s.replace(/\[([^\]]+)\]\((\S+?)\)/g, function (m, words, url) { return hold('<a href="' + escapeHtml(url) + '" target="_blank">' + escapeHtml(words) + '</a>'); });
      s = s.replace(/_{3,}/g, function (m) { return hold(m); });          // blanks to fill in, not italics
      s = escapeHtml(s);
      s = s.replace(/\*\*(?=\S)([\s\S]+?)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/(^|[^\w])__(?=\S)([\s\S]+?)__(?!\w)/g, '$1<strong>$2</strong>');
      s = s.replace(/(^|[^\w*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?![\w*])/g, '$1<em>$2</em>');
      s = s.replace(/(^|[^\w])_(?=\S)([\s\S]*?\S)_(?!\w)/g, '$1<em>$2</em>');
    }
    s = s.replace(/\n/g, '<br>');
    return s.replace(/\u0001(\d+)\u0002/g, function (m, i) { return keep[+i]; });
  }

  // A line's HTML → words for the wiki (markdown, or a paragraph item's own marks).
  function htmlToWikiInline(html, type) {
    var md = type !== 'paragraph';
    var s = String(html || '');
    s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p)>\s*<(div|p)[^>]*>/gi, '\n');
    s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, function (m, attrs, inner) {
      var words = decodeEntities(inner.replace(/<[^>]+>/g, ''));
      var href = decodeEntities((attrs.match(/href\s*=\s*"([^"]*)"/i) || attrs.match(/href\s*=\s*'([^']*)'/i) || [])[1] || '');
      var slugWords = wikiSlug(words);
      if (/class\s*=\s*["']?[^"']*\bwiki\b/i.test(attrs) || (slugWords && new RegExp('/view/' + slugWords + '$').test(href))) return '\u0001[[' + words + ']]\u0002';
      if (!href || href === words) return '\u0001' + words + '\u0002';
      return '\u0001' + (md ? '[' + words + '](' + href + ')' : '[' + href + ' ' + words + ']') + '\u0002';
    });
    if (md) {
      s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, function (m, t, inner) { return inner.trim() ? '**' + inner + '**' : inner; });
      s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, function (m, t, inner) { return inner.trim() ? '_' + inner + '_' : inner; });
      s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
    }
    s = s.replace(/<[^>]+>/g, '');
    return decodeEntities(s).replace(/[\u0001\u0002]/g, '').replace(/[ \t]+\n/g, '\n').trim();
  }

  // The words a line shows for an item that goes back unchanged.
  function keptItemLine(item) {
    var words = plain(item.text || item.caption || '').replace(/\s+/g, ' ').trim();
    if (words.length > 80) words = words.slice(0, 78) + '…';
    return escapeHtml('[' + item.type + ']' + (words ? ' ' + words : ''));
  }

  var LIST_LINE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

  function fromFedWikiPage(page, opts) {
    opts = opts || {};
    var site = opts.site || '', leads = opts.leads !== false;
    var root = [], stack = [{ level: 0, children: root }];
    var lead = null, last = null, prevPara = null, hrBefore = null;
    var here = function () { return lead ? lead.children : stack[stack.length - 1].children; };
    var line = function (html, wiki) {
      var n = blank(html); n.wiki = wiki;
      if (hrBefore) { n.wiki.hrBefore = hrBefore; hrBefore = null; }
      return n;
    };
    var extras = {};   // fields an item carries besides type, id and text (attribution: true...)
    (page.story || []).forEach(function (item) {
      var more = {}, any = false;
      Object.keys(item).forEach(function (k) { if (k !== 'type' && k !== 'id' && k !== 'text') { more[k] = copy(item[k]); any = true; } });
      if (any && item.id) extras[item.id] = more;
    });
    (page.story || []).forEach(function (item) {
      var type = item.type, text = String(item.text || '');
      if (type === 'factory') return;
      if (type !== 'markdown' && type !== 'paragraph') {
        var k = line(keptItemLine(item), { as: 'kept', id: item.id, item: copy(item) });
        here().push(k); last = k; prevPara = null;
        return;
      }
      var t = text.replace(/\r\n?/g, '\n').trim();
      var lines = t.split('\n');
      if (type === 'markdown' && /^(-{3,}|\*{3,}|_{3,})$/.test(t)) { hrBefore = { id: item.id, src: text }; lead = null; return; }
      if (type === 'markdown' && lines.every(function (l) { return /^>/.test(l); })) {
        var body = lines.map(function (l) { return l.replace(/^>\s?/, ''); }).join('\n').trim();
        var words = body.replace(/^_([\s\S]*)_$/, '$1');
        if (last && !hrBefore) {
          words = words.replace(/\[\[([^\]]+)\]\]/g, '$1');   // a comment is plain words: link names without brackets
          last.comment = last.comment ? last.comment + '\n\n' + words : words;
          if (!last.wiki.notes) last.wiki.notesAt = last.children.length;   // notes after a list stay after it
          last.wiki.notes = (last.wiki.notes || []).concat([{ id: item.id, src: text }]);
          last.wiki.noteMade = last.comment;
        } else {
          var q = line(wikiInlineToHtml(words, type, site), { as: 'quote', id: item.id, src: text });
          q.wiki.made = q.text; here().push(q); last = q; prevPara = null;
        }
        return;
      }
      var h = type === 'markdown' && lines.length === 1 && t.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        var level = h[1].length;
        while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
        var hn = line(wikiInlineToHtml(h[2], type, site), { as: 'heading', level: level, id: item.id, src: text });
        hn.wiki.made = hn.text;
        stack[stack.length - 1].children.push(hn);
        stack.push({ level: level, children: hn.children });
        lead = null; last = hn; prevPara = null;
        return;
      }
      if (type === 'markdown' && t && lines.every(function (l) { return !l.trim() || LIST_LINE.test(l); })) {
        var target = prevPara ? prevPara.children : here();
        var made = [], levels = [{ depth: -1, children: target }], num = 0;
        lines.filter(function (l) { return l.trim(); }).forEach(function (l) {
          var m = l.match(LIST_LINE), depth = m[1].replace(/\t/g, '    ').length;
          var ordered = /\d/.test(m[2]);
          while (levels.length > 1 && levels[levels.length - 1].depth >= depth) levels.pop();
          var box = m[3].match(/^\[([ xX])\]\s+/), stat = readStatus(box ? m[3].slice(box[0].length) : m[3]), point = stat.words;
          var n = blank((ordered ? escapeHtml(m[2]) + ' ' : '') + wikiInlineToHtml(point, type, site));
          if (box) n.check = box[1] === ' ' ? 'open' : 'done';
          if (stat.status) n.status = stat.status;
          n.wiki = { as: 'list', id: item.id, ordered: ordered, made: n.text };
          levels[levels.length - 1].children.push(n);
          levels.push({ depth: depth, children: n.children });
          made.push(n);
          num++;
        });
        if (made.length) {
          made[0].wiki.src = text;
          made[0].wiki.first = true;
          made[0].wiki.sig = listSig(made[0], target);
          if (hrBefore) { made[0].wiki.hrBefore = hrBefore; hrBefore = null; }
          last = prevPara || last;
        }
        return;
      }
      var b = leads && type === 'markdown' && t.match(/^\*\*([^*\n]{1,120}?)\*\*[ \t]*([\s\S]*)$/);
      if (b) {
        var ln = line('<strong>' + wikiInlineToHtml(b[1].trim(), type, site) + '</strong>', { as: 'lead', id: item.id, src: text });
        ln.wiki.made = ln.text;
        if (b[2].trim()) {
          var rest = blank(wikiInlineToHtml(b[2].trim(), type, site));
          rest.wiki = { as: 'rest', id: item.id, made: rest.text };
          ln.children.push(rest);
          ln.wiki.restMade = rest.text;
        }
        stack[stack.length - 1].children.push(ln);
        lead = ln; last = ln; prevPara = null;
        return;
      }
      var p = line(wikiInlineToHtml(t, type, site), { as: 'para', type: type, id: item.id, src: text });
      p.wiki.made = p.text;
      here().push(p); last = p; prevPara = p;
    });
    // Each line keeps the extra fields of the items it came from, so they go back too.
    walk(root, function (n) {
      if (!n.wiki) return;
      var ids = [n.wiki.id].concat((n.wiki.notes || []).map(function (x) { return x.id; }), n.wiki.hrBefore ? [n.wiki.hrBefore.id] : []);
      ids.forEach(function (id) { if (id && extras[id]) { n.wiki.extras = n.wiki.extras || {}; n.wiki.extras[id] = extras[id]; } });
    });
    return { title: page.title || '', outline: root };
  }

  // A list's shape and words, to tell later whether anyone changed it.
  function listSig(first, siblings) {
    var group = siblings.filter(function (n) { return n.wiki && n.wiki.as === 'list' && n.wiki.id === first.wiki.id; });
    var one = function (n) { var s = [n.text, (n.children || []).map(one)]; if (n.check) s.push(n.check); if (n.status) s.push(n.status); return s; };
    return JSON.stringify(group.map(one));
  }

  function toFedWikiPage(nodes, title, opts) {
    opts = opts || {};
    nodes = copy(nodes);                           // highlights stay in MORE: a highlighted line is an unchanged line
    walk(nodes, function (n) { if (n.text) n.text = dropHighlight(n.text); });
    var maxHeading = opts.headingLevels || 2;      // ## and ###
    var story = [], used = {}, extras = {};
    walk(nodes, function (n) { if (n.wiki && n.wiki.extras) Object.keys(n.wiki.extras).forEach(function (id) { extras[id] = n.wiki.extras[id]; }); });
    var push = function (type, text, id) {
      if (!id || used[id]) id = wikiItemId();
      used[id] = true;
      var item = { type: type, id: id, text: text };
      if (extras[id]) Object.keys(extras[id]).forEach(function (k) { if (!(k in item)) item[k] = copy(extras[id][k]); });
      story.push(item);
    };
    var md = function (html) { return htmlToWikiInline(html, 'markdown'); };
    var notes = function (n) {
      var c = String(n.comment || '').trim();
      if (!c) return;
      if (n.wiki && n.wiki.notes && n.comment === n.wiki.noteMade) { n.wiki.notes.forEach(function (x) { push('markdown', x.src, x.id); }); return; }
      c.split(/\n\s*\n/).forEach(function (para) { push('markdown', '> ' + para.trim().replace(/\n/g, '\n> ')); });
    };
    // A list goes out as one item, so the notes on its lines follow it. For a line deeper in
    // the list the note says which line it is about.
    var listNotes = function (n) {
      notes(n);
      walk(n.children || [], function (c) {
        if (!String(c.comment || '').trim()) return;
        if (c.wiki && c.wiki.notes && c.comment === c.wiki.noteMade) { notes(c); return; }
        notes({ comment: 'About “' + plain(c.text).trim() + '”: ' + String(c.comment).trim() });
      });
    };
    // Lines under n, with n's notes where they stood among them (offset: lines already written).
    var under = function (n, kids, level, offset) {
      var w = n.wiki || {}, at = w.notes && n.comment === w.noteMade ? Math.max(0, (w.notesAt || 0) - (offset || 0)) : 0;
      emit(kids.slice(0, at), level); notes(n); emit(kids.slice(at), level);
    };
    var listText = function (items, depth) {
      var out = [], k = 0;
      items.forEach(function (n) {
        var words = md(n.text), ordered = (n.wiki && n.wiki.ordered) || /^\d+[.)]\s/.test(words);
        words = words.replace(/^\d+[.)]\s+/, '');
        out.push(new Array(depth + 1).join('  ') + (ordered ? (++k) + '. ' : '- ') + lineText(n) + words);
        if (n.children && n.children.length) out = out.concat(listText(n.children, depth + 1));
      });
      return out;
    };
    var emit = function (list, headingLevel) {
      for (var i = 0; i < list.length; i++) {
        var n = list[i], w = n.wiki || {};
        if (w.hrBefore) push('markdown', w.hrBefore.src, w.hrBefore.id);
        // A list from the wiki: its lines, side by side, as one item.
        if (w.as === 'list' && w.first) {
          var j = i;
          while (j + 1 < list.length && list[j + 1].wiki && list[j + 1].wiki.as === 'list' && list[j + 1].wiki.id === w.id && !list[j + 1].wiki.first) j++;
          var group = list.slice(i, j + 1);
          if (listSig(n, group) === w.sig) push('markdown', w.src, w.id);
          else push('markdown', listText(group, 0).join('\n'), w.id);
          group.forEach(listNotes);
          i = j;
          continue;
        }
        if (w.as === 'list') {                      // a list line on its own (moved, or added)
          var k2 = i;
          while (k2 + 1 < list.length && list[k2 + 1].wiki && list[k2 + 1].wiki.as === 'list' && !list[k2 + 1].wiki.first) k2++;
          push('markdown', listText(list.slice(i, k2 + 1), 0).join('\n'));
          list.slice(i, k2 + 1).forEach(listNotes);
          i = k2;
          continue;
        }
        var kids = n.children || [];
        if (n.type === 'image' && n.src) {
          story.push({ type: 'image', id: wikiItemId(), url: n.src, text: n.alt || '' });
          under(n, kids, headingLevel);
          continue;
        }
        if (w.as === 'kept') {
          var it = copy(w.item);
          if (!it.id || used[it.id]) it.id = wikiItemId();
          used[it.id] = true; story.push(it);
          under(n, kids, 99);
          continue;
        }
        if (w.as === 'heading') {
          push('markdown', n.text === w.made && !signed(n) ? w.src : new Array(w.level + 1).join('#') + ' ' + lineSign(n) + md(n.text), w.id);
          under(n, kids, w.level);
          continue;
        }
        if (w.as === 'lead') {
          var restNode = kids[0] && kids[0].wiki && kids[0].wiki.as === 'rest' && kids[0].wiki.id === w.id ? kids[0] : null;
          var same = n.text === w.made && !signed(n) && !(restNode && signed(restNode)) && (restNode ? restNode.text === w.restMade : !w.restMade);
          if (same) push('markdown', w.src, w.id);
          else {
            var leadWords = md(n.text).replace(/^\*\*([\s\S]*)\*\*$/, '$1');
            push('markdown', '**' + lineSign(n) + leadWords + '**' + (restNode ? ' ' + lineSign(restNode) + md(restNode.text) : ''), w.id);
          }
          if (restNode) { emit(restNode.children || [], 99); notes(restNode); }
          under(n, restNode ? kids.slice(1) : kids, 99, restNode ? 1 : 0);
          continue;
        }
        if (w.as === 'para' || w.as === 'quote' || w.as === 'rest') {
          var type = w.type || 'markdown';
          if (n.text === w.made && !signed(n)) push(type, w.src, w.id);
          else if (w.as === 'quote') push('markdown', '> ' + lineSign(n) + md(n.text), w.id);
          else push(type, lineSign(n) + htmlToWikiInline(n.text, type), w.id);
          under(n, kids, 99);
          continue;
        }
        // A line made in the outliner.
        if (kids.length && headingLevel < 1 + maxHeading) {
          push('markdown', new Array(headingLevel + 2).join('#') + ' ' + lineSign(n) + md(n.text).replace(/^\*\*([\s\S]*)\*\*$/, '$1'));
          under(n, kids, headingLevel + 1);
          continue;
        }
        push('markdown', n.check ? '- ' + lineText(n) + md(n.text) : lineSign(n) + md(n.text));
        notes(n);
        if (kids.length && kids.every(function (c) { return !c.comment && !c.wiki && c.type !== 'image'; })) push('markdown', listText(kids, 0).join('\n'));
        else emit(kids, headingLevel);
      }
    };
    emit(nodes, 1);
    var key = statusKey(nodes, opts.statusWords);
    if (key) push('markdown', key);
    var pageTitle = plain(title || 'Outline').trim();
    return {
      title: pageTitle,
      story: story,
      journal: [{ type: 'create', item: { title: pageTitle, story: copy(story) }, date: Date.now() }]
    };
  }

  var api = {
    uid: uid, blank: blank, copy: copy, normalize: normalize, walk: walk, find: find, visibleIds: visibleIds, allIds: allIds,
    topmost: topmost, plain: plain, escapeHtml: escapeHtml, clean: clean,
    cloneGroups: cloneGroups, clonesNestedOK: clonesNestedOK, syncTouched: syncTouched, nextClone: nextClone, unclone: unclone,
    setFields: setFields, setText: setText, setComment: setComment,
    newLineAfter: newLineAfter, newLineBefore: newLineBefore, newLineAtEnd: newLineAtEnd, addChild: addChild,
    split: split, joinUp: joinUp, joinDown: joinDown,
    remove: remove, indent: indent, outdent: outdent, move: move, promote: promote,
    moveTo: moveTo, moveToEnd: moveToEnd, insertAt: insertAt, freshCopy: freshCopy, copyTo: copyTo, cloneLines: cloneLines,
    expandToLevel: expandToLevel, reveal: reveal,
    setChecks: setChecks, endLines: endLines, checkCounts: checkCounts, canCheck: canCheck, boxSign: boxSign, boxText: boxText,
    STATUSES: STATUSES, statusOf: statusOf, statusWord: statusWord, setStatus: setStatus, nextStatus: nextStatus, statusCounts: statusCounts,
    hiddenByStatus: hiddenByStatus, statusKey: statusKey, statusSign: statusSign, lineSign: lineSign, lineText: lineText,
    setMarks: setMarks, clearMarks: clearMarks, markedIds: markedIds, gather: gather,
    matches: matches, replace: replace, replaceInHtml: replaceInHtml,
    effectiveRules: effectiveRules, setRules: setRules, RULE_FIELDS: RULE_FIELDS,
    lineLabels: lineLabels, withLabel: withLabel, labelLines: labelLines, labelAt: labelAt, clearLineLabels: clearLineLabels,
    marker: marker, toRoman: toRoman, scoped: scoped,
    fromIndentedText: fromIndentedText, toIndentedText: toIndentedText, fromOPML: fromOPML, toOPML: toOPML,
    toGraph: toGraph, fromGraph: fromGraph, graphInfo: graphInfo, freshIds: freshIds,
    viaOf: viaOf, viaMap: viaMap, viaWords: viaWords, setVia: setVia,
    loopMap: loopMap, loopTarget: loopTarget, loopLead: loopLead, loopSignWords: loopSignWords, loopKindWords: loopKindWords, loopSentence: loopSentence,
    addLoop: addLoop, setLoop: setLoop, removeLoop: removeLoop, loopsAsComments: loopsAsComments,
    fromFedWikiPage: fromFedWikiPage, toFedWikiPage: toFedWikiPage, wikiSlug: wikiSlug,
    paintMarks: paintMarks, moveMarks: moveMarks, setCommentHighlight: setCommentHighlight, dropHighlight: dropHighlight,
    HIGHLIGHTS: HIGHLIGHTS, HL_PALETTE: HL_PALETTE, hexOf: hexOf, markCss: markCss, readMarks: readMarks, writeMarks: writeMarks, paintHtml: paintHtml,
    rangeIn: rangeIn, chooseIn: chooseIn, highlightIn: highlightIn,
    wikiInlineToHtml: wikiInlineToHtml, htmlToWikiInline: htmlToWikiInline
  };
  root.MoreCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
