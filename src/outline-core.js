/*
 * more-outliner-core.js — the outline rules shared by MORE Outliner
 * (tools/more-outliner.html) and the wiki plugin (wiki-plugin-rcnoutliner).
 *
 * This file is the master. `node tools/paste-more-core.js` pastes it into
 * more-outliner.html between the BEGIN/END more-outliner-core marker lines and
 * copies it into the plugin's src/. Edit here, never the pasted copies.
 *
 * An outline is an array of lines. A line is
 *   { id, text (HTML), comment, cloneId, cid, children, mark, fold, commentHidden, rules, type, src, alt, width }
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
      t.text = s.text; t.comment = s.comment; t.fold = s.fold; t.commentHidden = s.commentHidden; t.rules = copy(s.rules);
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
    Object.assign(hit.node, fields);
    return syncTouched(t, [id]);
  }

  function setText(nodes, id, html) { return setFields(nodes, id, { text: html }); }
  function setComment(nodes, id, text) { return setFields(nodes, id, { comment: text }); }

  // ── New lines, split and join ────────────────────────────────────────────

  // Return: the new line goes under an open line that has sub-lines (as its first),
  // otherwise just below it at the same level.
  function newLineAfter(nodes, id, expanded, text) {
    var t = copy(nodes), hit = find(t, id), nl = blank(text);
    if (!hit) return { tree: nodes, id: null };
    var n = hit.node, touched;
    if (n.children && n.children.length && isOpen(expanded, n) && n.type !== 'image') {
      n.children.unshift(nl); touched = [n.id];
    } else {
      hit.siblings.splice(hit.index + 1, 0, nl); touched = [hit.parent ? hit.parent.id : null];
    }
    return { tree: finish(nodes, t, touched), id: nl.id };
  }

  function newLineBefore(nodes, id, text) {
    var t = copy(nodes), hit = find(t, id), nl = blank(text);
    if (!hit) return { tree: nodes, id: null };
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
    if (!prev.node.comment && hit.node.comment) prev.node.comment = hit.node.comment;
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
    var o = copy(n);
    walk([o], function (x) { x.id = uid(); x.cloneId = null; delete x.cid; x.mark = false; });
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
        n.comment = n.comment.replace(re, function () { c++; return replacement; });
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
              if (!style['_' + f + c]) { style[f] = rule[f]; style['_' + f + c] = true; }
            }
          });
        }
      }
      var clean = {}, any = false;
      RULE_FIELDS.forEach(function (f) { if (style[f] !== undefined) { clean[f] = style[f]; any = true; } });
      if (any) out[n.id] = clean;
    });
    return out;
  }

  function setRules(nodes, id, rules) { return setFields(nodes, id, { rules: rules }); }

  // ── Numbering ────────────────────────────────────────────────────────────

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
      var n = blank(escapeHtml(words));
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
      out += '\t'.repeat(depth) + (n.type === 'image' ? '[picture: ' + (n.alt || '') + ']' : plain(n.text)) + '\n';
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
        if (n.cloneId != null) x += ' _cloneId="' + escapeXml(n.cloneId) + '"';
        if (n.children && n.children.length) return x + '>\n' + build(n.children, depth + 1) + pad + '</outline>\n';
        return x + '/>\n';
      }).join('');
    };
    var now = new Date().toUTCString();
    return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head>\n    <title>' + escapeXml(title || 'Outline') + '</title>\n    <dateCreated>' + now + '</dateCreated>\n    <dateModified>' + now + '</dateModified>\n  </head>\n  <body>\n' + build(nodes, 0) + '  </body>\n</opml>\n';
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
    var label = function (n) {
      var s = n.type === 'image' ? '[picture] ' + (n.alt || '') : plain(n.text).trim();
      if (!s) s = '(blank)';
      return s.length > 90 ? s.slice(0, 88) + '…' : s;
    };
    var place = function (n, depth, parentId) {
      var kids = (n.children || []).filter(function () { return isOpen(expanded, n); });
      var xs = [];
      kids.forEach(function (k) { xs.push(place(k, depth + 1, n.id)); });
      var x = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : (slot++) * (W + GAP);
      var isClone = n.cloneId != null;
      out.push({
        id: String(n.id), type: isClone ? 'lg_clone' : 'lg_line', label: (isClone ? '⚡ ' : '') + label(n),
        x: Math.round(x), y: (depth + 1) * ROW, w: W, h: H, shape: 'rounded',
        color: n.mark ? '#fef3c7' : '#ffffff', fontColor: '#000000', borderColor: isClone ? '#7c3aed' : '#475569',
        borderWidth: 2, borderDash: isClone ? 'dashed' : 'solid', fontSize: 12, icon: '',
        note: (n.comment || '') + (isClone ? (n.comment ? '\n' : '') + 'A clone: changes to it show in every copy.' : ''),
        props: { outlineId: String(n.id), level: depth + 1 }
      });
      if (parentId != null) edges.push({ id: 'e' + (++en), type: 'lg_under', src: String(parentId), tgt: String(n.id), label: '', polarity: 'none', color: '#64748b', width: 1.5, dash: 'solid', fontSize: 10, fontColor: '#000000', curved: false, note: '', props: {} });
      return x;
    };
    var top = { id: '__title', text: escapeHtml(title || 'Outline'), children: nodes };
    // the title is the root box of the chart
    var xs = nodes.map(function (n) { return place(n, 1, '__title'); });
    var rx = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : 0;
    out.push({ id: '__title', type: 'lg_title', label: plain(top.text), x: Math.round(rx), y: ROW, w: W + 40, h: H + 6, shape: 'rect', color: '#fff7ed', fontColor: '#000000', borderColor: '#c2410c', borderWidth: 3, borderDash: 'solid', fontSize: 14, icon: '', note: 'The outline this tree chart was drawn from.', props: {} });
    var legend = [
      { id: 'lg_title', kind: 'node', label: 'The outline', icon: '', color: '#fff7ed', borderColor: '#c2410c', borderWidth: 3 },
      { id: 'lg_line', kind: 'node', label: 'A line of the outline', icon: '', color: '#ffffff', borderColor: '#475569', borderWidth: 2 },
      { id: 'lg_clone', kind: 'node', label: 'A clone (⚡): the same line in more than one place', icon: '', color: '#ffffff', borderColor: '#7c3aed', borderWidth: 2 },
      { id: 'lg_under', kind: 'edge', label: 'has under it', color: '#64748b', width: 1.5, dash: 'solid' }
    ];
    return {
      version: '1.0', mode: 'select', modelName: plain(title || 'Outline') + ' — tree chart',
      modelNote: 'Drawn from MORE Outliner. Each line points to the lines under it. Lines closed in the outline were left out.' + (opts.hoisted ? ' Only the hoisted branch is drawn.' : ''),
      canvasBg: '#ffffff', legendVisible: true, nodes: out, edges: edges,
      legendEntries: legend.filter(function (r) { return out.some(function (n) { return n.type === r.id; }) || edges.some(function (e) { return e.type === r.id; }); })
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
    setMarks: setMarks, clearMarks: clearMarks, markedIds: markedIds, gather: gather,
    matches: matches, replace: replace, replaceInHtml: replaceInHtml,
    effectiveRules: effectiveRules, setRules: setRules, RULE_FIELDS: RULE_FIELDS,
    marker: marker, toRoman: toRoman, scoped: scoped,
    fromIndentedText: fromIndentedText, toIndentedText: toIndentedText, fromOPML: fromOPML, toOPML: toOPML,
    toGraph: toGraph
  };
  root.MoreCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
