/**
 * Page-side DOM scanning, as plain JavaScript.
 *
 * This file exists as .js on purpose. The TypeScript module that uses it cannot pass its
 * own functions to page.evaluate: the build tooling (esbuild with keepNames, used by tsx
 * and vitest) rewrites nested function declarations to dodge name collisions
 * (`controlValue` -> `controlValue2`) without always rewriting the call sites in the same
 * source range, and it appends `__name(fn, "fn")` calls that reference a helper which
 * does not exist in the browser. The shipped source then calls names the page never
 * declares and every evaluate dies with `ReferenceError`. The production build (tsc)
 * happens to emit valid output, which is exactly why this only ever failed under tsx,
 * in vitest, and in the probe scripts.
 *
 * Nothing here is bundled or renamed: the source is read at runtime and installed into
 * the page as a script, so it runs in the page's own global scope.
 */

/* eslint-disable */
(function (global) {
  function visible(el) {
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (el.hasAttribute('hidden')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    var style = global.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    return style.opacity !== '0';
  }

  /**
   * A panel of suggestions counts as open when it is visible AND sits near the field it
   * belongs to. A page can keep an empty listbox in the DOM at all times, and a listbox
   * that is on screen but belongs to some other control would be reported as this field's
   * suggestions, which is worse than reporting nothing.
   */
  /**
   * Only a control that takes typed input can own a suggestion panel. Before this, every
   * link with a list below it (a whole Wikipedia menu) was reported as «ABIERTO» and the
   * snapshot opened with «120 campo(s) con sugerencias abiertas» on a page with none.
   */
  function isField(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    var role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'combobox' || role === 'textbox' || role === 'searchbox') return true;
    if (tag !== 'input') return false;
    var type = (el.getAttribute('type') || 'text').toLowerCase();
    return ['checkbox', 'radio', 'button', 'submit', 'reset', 'hidden', 'image', 'file'].indexOf(type) === -1;
  }

  function collectRoots(root, out, depth) {
    if (!root || depth > 8 || out.length >= 256) return;
    out.push(root);
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < all.length && out.length < 256; i++) {
      var sr = all[i].shadowRoot;
      if (sr) collectRoots(sr, out, depth + 1);
    }
  }

  function queryAllDeep(root, selector, cachedRoots) {
    var roots = cachedRoots;
    if (!roots) {
      roots = [];
      collectRoots(root, roots, 0);
    }
    if (roots.length === 1) {
      return Array.prototype.slice.call(roots[0].querySelectorAll(selector));
    }
    var out = [];
    for (var r = 0; r < roots.length; r++) {
      var list = roots[r].querySelectorAll(selector);
      for (var i = 0; i < list.length; i++) out.push(list[i]);
    }
    return out;
  }

  function deepActiveElement() {
    var active = global.document.activeElement;
    var guard = 0;
    while (active && active.shadowRoot && active.shadowRoot.activeElement && guard < 8) {
      active = active.shadowRoot.activeElement;
      guard++;
    }
    return active;
  }

  function openPanelFor(input, cachedRoots) {
    // A plain list (ul/ol/menu) under a field is a suggestion panel only while the field
    // is being used: focused, or declaring itself expanded. Lists marked up as listbox /
    // option / menuitem are panels by their own declaration.
    var engaged =
      deepActiveElement() === input || input.getAttribute('aria-expanded') === 'true';
    var candidates = queryAllDeep(
      global.document,
      engaged
        ? '[role=option],[role=menuitem],[role=listbox],ul,ol,menu'
        : '[role=option],[role=menuitem],[role=listbox]',
      cachedRoots,
    );
    var box = input.getBoundingClientRect();
    var best = null;
    var bestDistance = Infinity;

    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (!visible(el)) continue;
      var rect = el.getBoundingClientRect();
      // Directly below the field, or covering it, is a suggestion panel. Anything far
      // away on the page is not.
      var dx = rect.left - box.left;
      var dy = rect.top - box.bottom;
      var overlaps = rect.left < box.right && rect.right > box.left;
      var below = dy >= -4 && dy < 400 && Math.abs(dx) < 400;
      if (!overlaps && !below) continue;
      var distance = Math.abs(dy) + Math.abs(dx);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = el;
      }
    }
    return best;
  }

  function escapeAttr(value) {
    return String(value).replace(/["\\]/g, '\\$&');
  }

  function roleOf(el) {
    var declared = el.getAttribute('role');
    if (declared) return declared;
    var tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'option') return 'option';
    return null;
  }

  function kindOf(el, role) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio') return 'checkbox';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'text' || type === 'email' || type === 'tel' || type === 'url') return 'textbox';
      return 'input';
    }
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    return 'other';
  }

  function controlValue(el, sensitive) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      var raw = el.value;
      if (typeof raw !== 'string') return null;
      // Nunca se entrega al modelo el contenido de un campo sensible: solo el hecho
      // de que está relleno. Una contraseña, una tarjeta o un código de un solo uso
      // no deben viajar al proveedor ni quedar en la transcripción.
      if (sensitive) return raw ? '***' : '';
      return raw;
    }
    var aria = el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow');
    return aria && aria.trim() ? aria : null;
  }

  // Campos cuyo VALOR jamás se lee: contraseñas, tarjetas, códigos OTP, ocultos y
  // cualquier campo cuyo autocomplete declare una credencial o un dato de pago.
  function sensitiveControl(el) {
    var tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    var type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || type === 'hidden') return true;
    var auto = (el.getAttribute('autocomplete') || '').trim().toLowerCase();
    if (!auto) return false;
    var parts = auto.split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (
        p === 'current-password' ||
        p === 'new-password' ||
        p === 'one-time-code' ||
        p.indexOf('cc-') === 0
      ) {
        return true;
      }
    }
    return false;
  }

  function textOf(el) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function nameOf(el) {
    var role = roleOf(el);
    var direct =
      el.getAttribute('name') ||
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.getAttribute('placeholder') ||
      (el.labels && el.labels[0] ? textOf(el.labels[0]) : '');
    var viaId = '';
    if (el.id) {
      var ownerRoot = el.getRootNode ? el.getRootNode() : global.document;
      var label =
        ownerRoot && ownerRoot.querySelector
          ? ownerRoot.querySelector('label[for="' + escapeAttr(el.id) + '"]')
          : null;
      if (!label && ownerRoot !== global.document) {
        label = global.document.querySelector('label[for="' + escapeAttr(el.id) + '"]');
      }
      if (label) viaId = textOf(label);
    }
    var wrapping = el.closest ? textOf(el.closest('label') || el) : '';
    if (wrapping === textOf(el)) wrapping = '';

    var candidates = [
      direct,
      viaId,
      wrapping,
      (el.placeholder || '').slice(0, 80),
      el.getAttribute('alt') || '',
      el.getAttribute('title') || '',
      textOf(el).slice(0, 80),
      role || el.tagName.toLowerCase(),
    ];
    var best = '';
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i] && candidates[i].trim()) {
        best = candidates[i];
        break;
      }
    }
    return best.replace(/\s+/g, ' ').trim();
  }

  function selectorOf(el) {
    var testId = el.getAttribute('data-testid');
    if (testId) return '[data-testid="' + escapeAttr(testId) + '"]';
    var tag = el.tagName.toLowerCase();
    var id = el.getAttribute('id');
    if (id) return tag + '#' + global.CSS.escape(id);
    var name = el.getAttribute('name');
    if (name) return tag + '[name="' + escapeAttr(name) + '"]';
    var parts = [];
    var node = el;
    while (node && node.tagName !== 'BODY' && parts.length < 4) {
      var nth = 1;
      var sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === node.tagName) nth++;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(node.tagName.toLowerCase() + ':nth-of-type(' + nth + ')');
      node = node.parentElement;
    }
    return parts.length ? parts.join(' > ') : tag;
  }

  var MONEY =
    /(\d[\d.,]*\s?(€|eur\b|usd\b|gbp\b|\$|£))|((€|\$|£|us\$)\s?\d[\d.,]*)/i;

  /**
   * What the page says, as opposed to what can be clicked: the headings, the amounts
   * that read like money, and the opening of the main text. Small and capped, because
   * the element list alone left the model blind to the price on a product page.
   */
  // Rendered text, so block boundaries become spaces («libre que», not «libreque»).
  function readable(el) {
    var raw = typeof el.innerText === 'string' ? el.innerText : el.textContent || '';
    return raw.replace(/\s+/g, ' ').trim();
  }

  function pageFacts(cachedRoots) {
    var doc = global.document;
    var headings = [];
    var hs = queryAllDeep(doc, 'h1,h2,h3', cachedRoots);
    for (var i = 0; i < hs.length && headings.length < 12; i++) {
      if (!visible(hs[i])) continue;
      var t = readable(hs[i]).slice(0, 70);
      if (t && headings.indexOf(t) === -1) headings.push(t);
    }

    var prices = [];
    if (doc.body && doc.createTreeWalker) {
      var walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
      var node;
      var scanned = 0;
      while ((node = walker.nextNode()) && prices.length < 6 && scanned < 20000) {
        scanned++;
        var raw = node.nodeValue || '';
        if (raw.length > 400 || !MONEY.test(raw)) continue;
        var host = node.parentElement;
        if (!host || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(host.tagName) || !visible(host)) continue;
        // The amount with a little of the element it sits in ("Precio: 12,99 €"), which
        // is what tells a price from a shipping cost.
        var around = host.parentElement && textOf(host).length < 25 ? host.parentElement : host;
        var line = textOf(around);
        if (line.length > 80) line = (raw.replace(/\s+/g, ' ').trim() || line).slice(0, 80);
        if (line && prices.indexOf(line) === -1) prices.push(line);
      }
    }

    var main =
      doc.querySelector('main,[role=main],article,#mw-content-text,#content') || doc.body;
    var text = '';
    if (main) {
      // Paragraphs first: an infobox cell or a menu item is not the opening of the text.
      var passes = ['p', 'li,dd,td'];
      for (var q = 0; q < passes.length && !text; q++) {
        var ps = main.querySelectorAll(passes[q]);
        for (var j = 0; j < ps.length && text.length < 480; j++) {
          var p = ps[j];
          if (!visible(p)) continue;
          var pt = readable(p);
          if (pt.length < 40 || text.indexOf(pt.slice(0, 60)) !== -1) continue;
          text += (text ? ' ' : '') + pt;
        }
      }
      if (!text) text = readable(main).slice(0, 480);
    }
    if (text.length > 480) text = text.slice(0, 477) + '…';
    return { headings: headings, prices: prices, text: text };
  }

  global.__paScanPage = function (args) {
    var max = args && args.max ? args.max : 120;
    var interesting =
      'a,button,input,textarea,select,summary,label,[role=button],[role=link],[role=tab],[role=option],' +
      '[role=menuitem],[role=checkbox],[role=switch],[role=combobox],[role=textbox],[role=searchbox],' +
      '[role=gridcell],[role=radio],[onclick],[contenteditable]';

    var roots = [];
    collectRoots(global.document, roots, 0);
    var nodes = queryAllDeep(global.document, interesting, roots);
    // Calendar days and similar picks are often a plain <td>/<li> with a click listener and
    // nothing else to say so: no role, no onclick attribute. A listener cannot be seen from
    // here, so the cursor is the signal (pointer). Only cells and list items, and never
    // inside something that is already listed as clickable.
    var extra = [];
    var cells = queryAllDeep(global.document, 'td,li', roots);
    for (var c = 0; c < cells.length && extra.length < 80; c++) {
      var cell = cells[c];
      if (nodes.indexOf(cell) !== -1) continue;
      if (cell.closest('a,button,[role=button],[role=link],[role=option],[role=menuitem],label')) continue;
      var cs = global.getComputedStyle ? global.getComputedStyle(cell) : null;
      if (cs && cs.cursor === 'pointer') extra.push(cell);
    }
    if (extra.length) {
      nodes = nodes.concat(extra);
      nodes.sort(function (x, y) {
        if (x === y) return 0;
        var pos = x.compareDocumentPosition(y);
        if (pos & 1) return 0;
        return pos & 4 ? -1 : 1;
      });
    }
    var elements = [];
    var dedupe = !!(args && args.dedupe);
    var seenLinks = {};
    var duplicates = 0;
    var vw = global.innerWidth || 0;
    var vh = global.innerHeight || 0;
    for (var i = 0; i < nodes.length; i++) {
      if (elements.length >= max) break;
      var el = nodes[i];
      if (!visible(el)) continue;
      var sensitive = sensitiveControl(el);
      var value = controlValue(el, sensitive);
      var name = nameOf(el);
      if (!name) continue;
      var role = roleOf(el);
      var href = el.tagName === 'A' ? el.getAttribute('href') || '' : '';
      // The same link twice (a logo and a title to the same page, a menu repeated in the
      // footer) is one thing to click, not two lines to read.
      if (dedupe && href) {
        var key = name.toLowerCase() + '\u0000' + href;
        if (seenLinks[key]) {
          duplicates++;
          continue;
        }
        seenLinks[key] = true;
      }
      // A short ref that stays on the node: the same element keeps the same ref across
      // snapshots for as long as it is in the page, and `[data-pa-ref="e7"]` reaches it
      // however the classes around it change.
      var ref = el.getAttribute('data-pa-ref');
      if (!ref) {
        global.__paRefSeq = (global.__paRefSeq || 0) + 1;
        ref = 'e' + global.__paRefSeq;
        try {
          el.setAttribute('data-pa-ref', ref);
        } catch (e) {
          ref = '';
        }
      }
      var r = el.getBoundingClientRect();
      elements.push({
        index: elements.length,
        kind: kindOf(el, role),
        role: role || '',
        name: name,
        value: value === null ? '' : value,
        sensitive: sensitive,
        selector: selectorOf(el),
        ref: ref,
        href: href ? href.slice(0, 80) : '',
        inView: r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw,
        // Kept so the panel lookup below can measure distance to the actual node. It
        // never leaves this function.
        _el: el,
      });
    }

    // An open suggestion panel changes what can be done next, so it is reported per
    // field, and only when it is genuinely open for that field.
    var suggestions = [];
    var openCount = 0;
    var seenPanels = [];

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i]._el;
      if (!el || !isField(el)) continue;
      var panel = openPanelFor(el, roots);
      if (!panel) continue;
      // The nearest hit is often one option of the panel; its options are its siblings.
      var role0 = (panel.getAttribute('role') || '').toLowerCase();
      if (role0 === 'option' || role0 === 'menuitem' || panel.tagName === 'LI') {
        panel =
          (panel.parentElement && panel.parentElement.closest('[role=listbox],[role=menu],ul,ol,menu')) ||
          panel.parentElement ||
          panel;
      }
      if (seenPanels.indexOf(panel) === -1) seenPanels.push(panel);
      var opts = panel.querySelectorAll('[role=option],[role=menuitem],li');
      var count = 0;
      for (var o = 0; o < opts.length; o++) {
        if (!visible(opts[o])) continue;
        var text = textOf(opts[o]);
        if (!text) continue;
        count++;
        if (suggestions.length < 12) suggestions.push(text);
      }
      if (count > 0) {
        elements[i].openSuggestions = count;
        openCount++;
      }
    }

    var facts = args && args.facts ? pageFacts(roots) : null;

    return {
      duplicates: duplicates,
      headings: facts ? facts.headings : undefined,
      prices: facts ? facts.prices : undefined,
      text: facts ? facts.text : undefined,
      title: global.document.title,
      url: global.location.href,
      total: nodes.length,
      openSuggestions: openCount,
      openPanels: seenPanels.length,
      suggestions: suggestions,
      elements: elements,
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);