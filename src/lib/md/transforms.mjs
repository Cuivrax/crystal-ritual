// Generic transforms applied to every page body, in this order
//   comments (photos, tool slots), placeholders, hidden links, callouts, labels,
//   tables, lists, heading ids.
import { el, txt, raw, isEl, isBlank, meaningful, walk, textOf, addClass, leadStrong, dropLeadStrong, makeSlugger } from './hast.mjs';
import { internalPath, normalizePath } from '../urls.mjs';
import { SIGN_KEYS, glyphBadge } from '../zodiac.mjs';
import { EVIDENCE, FACET_LABELS, facetsFromLabel, facetRating, ratingFromText, RATINGS, ratingLabel, icon, esc, titleCase } from '../ui.mjs';

// ------------------------------------------------------------ comments
export function toolKeyFor(comment) {
  const t = String(comment);
  if (/^<!--\s*(TOOL TO BUILD|TOOL EMBED)/.test(t)) return null;
  if (/^<!--\s*FORM\b/.test(t) || /^<!--\s*BUILD contact form\b/i.test(t)) return 'contact-form';
  if (/^<!--\s*TABLE\b/.test(t)) return /care\.json/.test(t) ? 'care-table' : null;
  if (/^<!--\s*DOWNLOAD\b/.test(t)) return /birthstone chart/i.test(t) ? 'chart-download' : null;
  if (!/^<!--\s*TOOL\b/.test(t)) return null;
  if (/Birthstone (?:&|and) Zodiac Finder/i.test(t)) return 'birthstone-finder';
  if (/Stone Atlas/i.test(t)) return 'atlas';
  if (/checker/i.test(t) && /care/i.test(t)) return 'care-checker';
  if (/Full Moon Calendar/i.test(t)) return 'moon-calendar';
  if (/Date picker|Birthday Moon/i.test(t)) return 'moon-birthday';
  if (/mini panel/i.test(t)) return 'moon-mini';
  if (/Tonight's Moon/i.test(t)) return 'moon-tonight';
  return null;
}

/** "<!-- GRID <center stone> <ring stone>. Caption. -->" draws a seven stone layout with the real cut-outs. */
function gridFigure(value, ctx) {
  const m = /^<!--\s*GRID\s+([a-z-]+)\s+([a-z-]+)\.\s*([\s\S]*?)\s*-->$/.exec(value);
  const cut = ctx.helpers?.stoneCutout;
  if (!m || !cut || !cut(m[1]) || !cut(m[2])) return null;
  const ring = [12, 2, 4, 6, 8, 10].map((h) => {
    const a = (h / 12) * 2 * Math.PI;
    const pos = `left:${(50 + 36 * Math.sin(a)).toFixed(1)}%;top:${(50 - 36 * Math.cos(a)).toFixed(1)}%`;
    return `<span class="gs" style="${pos}">${cut(m[2])}<b>${h}</b></span>`;
  }).join('');
  const caption = m[3].replace(/[<>]/g, '');
  return `<figure class="grid-plan"><div class="grid-plate" aria-hidden="true"><span class="gs is-center">${cut(m[1])}</span>${ring}</div><figcaption>${caption}</figcaption></figure>`;
}

/**
 * Removes every HTML comment. Photo notes become figures when their file exists
 * (ctx.photoHtml, keyed by role), the hero photo is kept aside in ctx.hero.
 * Tool notes become slot markers <div data-slot="..."> for the layout to fill.
 */
export function processComments(tree, ctx) {
  const photosByRaw = new Map((ctx.photos || []).filter((p) => p.raw).map((p) => [p.raw.trim(), p]));
  ctx.slots = ctx.slots || [];
  walk(tree, (node, i, parent) => {
    if (node.type === 'comment') return [];
    if (node.type !== 'raw') return undefined;
    const value = String(node.value).trim();
    if (!value.startsWith('<!--')) return []; // raw HTML is not allowed in the content
    const inline = isEl(parent, ['p', 'li', 'td', 'th', 'strong', 'em', 'a']);
    const photo = photosByRaw.get(value);
    if (photo) {
      if (photo.pair) return []; // compare pages render the pair under the title
      if (photo.hero) { if (!ctx.hero && ctx.photoHtml?.has('hero')) ctx.hero = photo; return []; }
      const figure = ctx.photoHtml?.get(photo.role);
      // The role rides along, so a layout can move the photo into a card (stone "What It Is" aside).
      if (figure && !inline) return [{ ...raw(figure), photoRole: photo.role }];
      return [];
    }
    const grid = gridFigure(value, ctx);
    if (grid && !inline) return [raw(grid)];
    const key = toolKeyFor(value);
    if (key && !inline) {
      ctx.slots.push(key);
      return [el('div', { dataSlot: key })];
    }
    return [];
  });
}

// ------------------------------------------------------------ placeholders
const PLACEHOLDER_RX = /\[TO CHECK[^\]]*\]?/gi;

/** In PREVIEW, "[TO CHECK ...]" is wrapped in a yellow <mark>. Outside PREVIEW such pages are never built. */
export function processPlaceholders(tree, { preview }) {
  if (!preview) return;
  walk(tree, (node, i, parent) => {
    if (isEl(parent, 'mark')) return 'skip';
    if (node.type !== 'text' || !/\[TO CHECK/i.test(node.value)) return undefined;
    const out = [];
    let last = 0;
    for (const m of node.value.matchAll(PLACEHOLDER_RX)) {
      if (m.index > last) out.push(txt(node.value.slice(last, m.index)));
      out.push(el('mark', { className: ['tocheck'] }, [txt(m[0])]));
      last = m.index + m[0].length;
    }
    if (last < node.value.length) out.push(txt(node.value.slice(last)));
    return out;
  });
}

// ------------------------------------------------------------ links
/**
 * Hidden links. An internal link whose target is not in the built set keeps its words
 * and loses its anchor. External links follow the source policy.
 *   isBuilt(path) answers for internal paths ("/stones/amethyst/").
 *   allowExternal(url) answers for external URLs (omit it to keep every external link).
 */
export function processLinks(tree, { isBuilt, allowExternal, markHidden = false } = {}) {
  walk(tree, (node) => {
    if (!isEl(node, 'a')) return undefined;
    const href = node.properties?.href;
    if (typeof href !== 'string' || !href) return node.children;
    if (href.startsWith('#')) return undefined;
    const path = internalPath(href);
    if (path !== null) {
      if (isBuilt && !isBuilt(path)) {
        // markHidden keeps the target for the layout transforms, unwrapHidden() removes it later.
        return markHidden ? [el('span', { dataHiddenHref: path }, node.children)] : node.children;
      }
      const hash = href.includes('#') ? href.slice(href.indexOf('#')) : '';
      node.properties.href = normalizePath(path) + hash;
      return undefined;
    }
    if (/^https?:\/\//i.test(href)) {
      if (allowExternal && !allowExternal(href)) return node.children;
      node.properties.rel = ['noopener'];
      return undefined;
    }
    return node.children; // mailto, tel and others are not used on this site
  });
}

/**
 * Citation-only parentheses that point to dealer pages or crystal guides, "(Crystals.com)" or
 * "(CrystalVaults, Fire Mountain Gems)", are removed whole, so the page never shows which guides
 * we read. The sentence around them already says "crystal guides" or "a seller". A parenthesis
 * with other words in it, or with a reference link, is left alone. Runs before processLinks.
 */
export function dropGuideCitations(tree, { allowExternal } = {}) {
  if (!allowExternal) return;
  const isExt = (n) => isEl(n, 'a') && /^https?:\/\//i.test(n.properties?.href || '');
  const isGuide = (n) => isExt(n) && !allowExternal(n.properties.href);
  const isSep = (n) => n && n.type === 'text' && /^\s*(,|;|and|, and)\s*$/.test(n.value);
  const visit = (node) => {
    const kids = node.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const open = kids[i];
      if (open.type === 'text' && /\s?\($/.test(open.value)) {
        let j = i + 1;
        const links = [];
        while (j < kids.length && isExt(kids[j])) {
          links.push(kids[j]); j++;
          if (isSep(kids[j]) && isExt(kids[j + 1])) { j++; continue; }
          break;
        }
        const close = kids[j];
        if (links.some(isGuide) && close && close.type === 'text' && close.value.startsWith(')')) {
          const keep = links.filter((n) => !isGuide(n));
          if (!keep.length) {
            open.value = open.value.replace(/\s?\($/, '');
            close.value = close.value.slice(1);
            kids.splice(i + 1, j - i - 1);
            continue;
          }
          const rebuilt = keep.flatMap((n, k) => (k ? [txt(', '), n] : [n]));
          kids.splice(i + 1, j - i - 1, ...rebuilt);
          i += rebuilt.length;
          continue;
        }
      }
      visit(open);
    }
  };
  visit(tree);
}

/** Removes the temporary markers left by processLinks({ markHidden: true }). */
export function unwrapHidden(tree) {
  walk(tree, (node) => (isEl(node, 'span') && node.properties?.dataHiddenHref ? node.children : undefined));
}

/** The target of a link or of a hidden link marker. */
export function targetOf(node) {
  if (isEl(node, 'a')) return internalPath(node.properties?.href || '');
  if (isEl(node, 'span') && node.properties?.dataHiddenHref) return node.properties.dataHiddenHref;
  return null;
}

/** The same rule as a rehype plugin, unified().use(rehypeHiddenLinks, { isBuilt }). */
export function rehypeHiddenLinks(options = {}) {
  return (tree) => { processLinks(tree, options); };
}

// ------------------------------------------------------------ callouts
export function processCallouts(tree) {
  walk(tree, (node) => {
    if (!isEl(node, 'blockquote')) return undefined;
    const kids = meaningful(node.children);
    const first = kids[0];
    const lead = isEl(first, 'p') ? leadStrong(first) : null;
    if (!lead) { addClass(node, 'pull-quote'); return 'skip'; }
    const title = lead.label.replace(/[.:]\s*$/, '').trim();
    dropLeadStrong(first);
    if (!meaningful(first.children).length) kids.shift();
    let kind = 'callout-plain';
    if (/when a stone is not enough/i.test(title)) kind = 'callout-care';
    else if (/is it real|quick checks/i.test(title)) kind = 'callout-real';
    else if (/trade name/i.test(title)) kind = 'callout-trade';
    return [el('aside', { className: ['callout', kind] }, [el('p', { className: ['callout-title'] }, [txt(title)]), el('div', { className: ['callout-body'] }, kids)])];
  });
}

// ------------------------------------------------------------ evidence labels
const NOTE_KEYS = { safety: 'note-safety', 'what research says': 'note-research', 'next step': 'note-next' };
const LAYER_KEYS = { 'the stone': 'stone', 'the story': 'story', 'the ritual': 'ritual' };
const LABEL_RX = /^(mineral fact|tradition|modern association|what research says|try this|safety)\.$/i;

export function badgeNode(key) {
  const e = EVIDENCE[key];
  return el('span', { className: ['badge', e.cls] }, [txt(e.label)]);
}

export function processLabels(tree) {
  // Paragraph level, "Safety." "What Research Says." "Next Step." open a note box.
  walk(tree, (node, i, parent) => {
    if (!isEl(node, 'p')) return undefined;
    const lead = leadStrong(node);
    if (!lead) return 'skip';
    const top = parent.type === 'root' || isEl(parent, ['section', 'div']);
    if (top && NOTE_KEYS[lead.key]) {
      addClass(node, 'note', NOTE_KEYS[lead.key]);
      lead.node.properties.className = ['note-lead'];
      // The Next Step lead is an eyebrow on its own line, it drops its period.
      if (lead.key === 'next step') {
        lead.node.children = [txt('Next Step')];
        // The rest of the text goes in one span, so the card can center it as a single block.
        const at = node.children.indexOf(lead.node);
        if (at >= 0) {
          const rest = node.children.slice(at + 1);
          if (rest.length && rest[0].type === 'text') rest[0] = { ...rest[0], value: rest[0].value.replace(/^\s+/, '') };
          node.children = [...node.children.slice(0, at + 1), el('span', { className: ['note-body'] }, rest)];
        }
      }
    }
    if (LAYER_KEYS[lead.key]) node.properties.dataLayer = LAYER_KEYS[lead.key];
    return 'skip';
  });
  // Inline, evidence labels become badges, except the lead of a note box.
  walk(tree, (node) => {
    if (!isEl(node, 'strong')) return undefined;
    const label = textOf(node).trim();
    if (!LABEL_RX.test(label)) return undefined;
    if ((node.properties.className || []).includes('note-lead')) return undefined;
    return [badgeNode(label.replace(/\.$/, '').toLowerCase())];
  });
}

// ------------------------------------------------------------ tables
// The avoid rating may also be written with the label that names its test (Keep Dry, Keep Out of Sun and so on).
const AVOID_LABELS = 'Keep Dry|No Soaking|Keep Out of Sun|No Salt|Keep Away From Heat|No Chemicals|No Ultrasonic or Steam|Handle With Care|Handle Gently';
const CELL_RATING_RX = new RegExp(`^(OK|Brief only|Brief Only|Avoid|Unknown|Not Enough Data|${AVOID_LABELS})\\b\\.?\\s*`);
const RATING_WORD = { ok: 'ok', 'brief only': 'brief_only', avoid: 'avoid', unknown: 'unknown', 'not enough data': 'unknown', ...Object.fromEntries(AVOID_LABELS.split('|').map((l) => [l.toLowerCase(), 'avoid'])) };

export function processTables(tree) {
  walk(tree, (node) => {
    if (!isEl(node, 'table')) return undefined;
    // A header row with no words is an empty band, so it goes.
    const head = node.children.find((n) => isEl(n, 'thead'));
    if (head && !textOf(head).trim()) node.children.splice(node.children.indexOf(head), 1);
    // The rating pill names its test, from the column header or, in a Fact table, from the row label.
    const heads = [];
    walk(node, (n) => { if (isEl(n, 'thead')) { walk(n, (th) => { if (isEl(th, 'th')) heads.push(textOf(th).trim()); return undefined; }); return 'skip'; } return undefined; });
    walk(node, (row) => {
      if (!isEl(row, 'tr')) return undefined;
      const cells = meaningful(row.children).filter((c) => isEl(c, ['td', 'th']));
      const rowLabel = cells[0] ? textOf(cells[0]).trim() : '';
      // A sign table (the /zodiac/ chart) gets each sign's drawn glyph beside its name.
      if (/^sign$/i.test(heads[0] || '') && isEl(cells[0], 'td') && SIGN_KEYS.includes(rowLabel.toLowerCase())) {
        cells[0].children.unshift(raw(glyphBadge(rowLabel.toLowerCase(), { size: 30, cls: 'table-glyph' })));
        addClass(cells[0], 'has-glyph');
      }
      cells.forEach((cell, i) => {
        if (!isEl(cell, 'td')) return;
        const t = textOf(cell).trim();
        const facets = facetsFromLabel(t);
        if (facets) { cell.children = [raw(facetRating(facets, { compact: true }))]; return; }
        const first = cell.children.find((c) => !isBlank(c));
        if (!first || first.type !== 'text') return;
        const m = CELL_RATING_RX.exec(first.value.trimStart());
        if (!m) return;
        const r = RATING_WORD[m[1].toLowerCase()];
        const head = heads[i] || '';
        // A column that lists things to avoid or notes ("Avoid", "Worth Knowing") holds advice, not a rating.
        if (/^(also )?avoid\b|^keep away from\b|^worth knowing\b|^notes?$/i.test(head)) return;
        const field = head && !/^(fact|facts|value|details?|answer|what|)$/i.test(head) ? head : rowLabel;
        first.value = first.value.trimStart().slice(m[0].length);
        // The label names the test from the column header, or from the row label when the header is a stone name.
        let label = ratingLabel(r, field);
        if (r === 'avoid' && label === RATINGS.avoid.label && rowLabel) label = ratingLabel(r, rowLabel);
        // In a table an open test is a quiet word, not a colored pill.
        if (r === 'unknown') {
          cell.children.splice(cell.children.indexOf(first), 0, el('span', { className: ['cell-open'] }, [txt('No Data')]), txt(first.value && !/^[,.;]/.test(first.value) ? ' ' : ''));
          return;
        }
        const pill = el('span', { className: ['pill', 'is-small', RATINGS[r].cls] }, [txt(label)]);
        cell.children.splice(cell.children.indexOf(first), 0, pill, txt(first.value && !/^[,.;]/.test(first.value) ? ' ' : ''));
        addClass(cell, 'has-pill');
      });
      return 'skip';
    });
    const firstRow = findRow(node);
    const cols = firstRow ? firstRow.children.filter((n) => isEl(n, 'td') || isEl(n, 'th')).length : 0;
    const wrap = el('div', { className: cols && cols <= 3 ? ['table-wrap', 'fits'] : ['table-wrap'], role: 'region', tabIndex: 0, ariaLabel: 'Table, scrolls sideways on small screens' }, [node]);
    return [wrap];
  });
}

function findRow(n) {
  if (isEl(n, 'tr')) return n;
  for (const c of n.children || []) { const r = findRow(c); if (r) return r; }
  return null;
}

// ------------------------------------------------------------ lists
const LADDER_RX = /^(natural, untreated|natural, treated|lab-grown|imitation|imitations|trade names?)$/;
export const CARE_KEYS = {
  water: ['drop', 'Water'], washing: ['drop', 'Washing'], 'rinse': ['drop', 'Rinse'],
  'long soak': ['bowl', 'Long Soak'], soak: ['bowl', 'Long Soak'], soaking: ['bowl', 'Soaking'],
  sun: ['sun', 'Sun'], sunlight: ['sun', 'Sunlight'], 'sun and uv': ['sun', 'Sun & UV'], light: ['sun', 'Light'],
  heat: ['flame', 'Heat'], chemicals: ['flask', 'Chemicals'], salt: ['salt', 'Salt'],
  cleaning: ['sparkle', 'Cleaning'], 'cleaning machines': ['sparkle', 'Cleaning Machines'],
  storage: ['box', 'Storage'], 'knocks and scratches': ['box', 'Knocks & Scratches'], scratches: ['box', 'Scratches'],
  toxicity: ['warn', 'Toxicity'], fragility: ['hand', 'Fragility'], wear: ['hand', 'Wear'], 'everyday wear': ['hand', 'Everyday Wear'],
};

// Tests that can simply be skipped when no reference covers them. Toxicity, storage or wear always keep their own card.
const SKIPPABLE = new Set(['long soak', 'soak', 'soaking', 'sun', 'sunlight', 'sun and uv', 'light', 'heat', 'chemicals', 'salt', 'cleaning machines']);

function itemsOf(list) {
  return meaningful(list.children).filter((c) => isEl(c, 'li'));
}

/** The content container of a list item, its single paragraph or the item itself. */
function itemBody(li) {
  const kids = meaningful(li.children);
  return isEl(kids[0], 'p') ? kids[0] : li;
}

function hasBadgeAfterLead(li) {
  const body = itemBody(li);
  const kids = meaningful(body.children);
  return isEl(kids[0], 'strong') && isEl(kids[1], 'span') && (kids[1].properties.className || []).includes('badge');
}

function restAfterLead(li) {
  const kids = meaningful(li.children);
  const body = itemBody(li);
  dropLeadStrong(body);
  return body === li ? [el('p', {}, li.children)] : [...body.children.length ? [el('p', {}, body.children)] : [], ...kids.slice(1)];
}

function stripRatingWord(nodes) {
  const p = nodes.find((n) => isEl(n, 'p')) || null;
  const container = p || { children: nodes };
  const first = container.children.find((c) => !isBlank(c));
  if (first && first.type === 'text') {
    first.value = first.value.trimStart()
      .replace(new RegExp(`^(OK|Brief only|Avoid|Unknown|Not Enough Data|${AVOID_LABELS})\\s*\\(see below\\)\\.?\\s*`, 'i'), 'See below. ')
      .replace(new RegExp(`^(OK|Brief only|Avoid|Unknown|Not Enough Data|${AVOID_LABELS})[.,]\\s*`, 'i'), '');
  }
  return nodes;
}

export function processLists(tree) {
  walk(tree, (node) => {
    if (!isEl(node, ['ul', 'ol'])) return undefined;
    const items = itemsOf(node);
    if (items.length < 2) return undefined;
    const leads = items.map((li) => leadStrong(li));
    const allLead = leads.every(Boolean);

    if (node.tagName === 'ul' && allLead && leads.filter((l) => LADDER_RX.test(l.key)).length >= 3) {
      return [el('div', { className: ['ladder'] }, items.map((li, k) => {
        const title = titleCase(leads[k].label.replace(/\.$/, ''));
        return el('div', { className: ['ladder-card'] }, [el('p', { className: ['ladder-title'] }, [txt(title)]), el('div', { className: ['ladder-text'] }, restAfterLead(li))]);
      }))];
    }

    if (node.tagName === 'ul' && allLead && leads.filter((l) => CARE_KEYS[l.key]).length >= 3) {
      // Tests the references do not cover, with nothing useful to add, share one card at the end.
      const open = [];
      const cards = items.map((li, k) => {
        const lead = leads[k];
        const said = textOf(li).trim().slice(leads[k].label.length).replace(/^[.\s]+/, '');
        const stub = /^(unknown|not enough data)\b[.,]?\s*(.*)$/is.exec(said);
        if (stub && SKIPPABLE.has(lead.key) && (stub[2].trim().length < 12 || /^(so skip it|skip it|we found no|no (?:reference )?source|no source|our (?:sources|care data))/i.test(stub[2]))) {
          open.push((CARE_KEYS[lead.key]?.[1] || lead.label.replace(/\.$/, '')).toLowerCase());
          return null;
        }
        const [ic, label] = CARE_KEYS[lead.key] || ['gem', titleCase(lead.label.replace(/\.$/, ''))];
        const rest = restAfterLead(li);
        const rating = ratingFromText(textOf({ type: 'root', children: rest }));
        stripRatingWord(rest);
        const head = el('p', { className: ['care-head'] }, [raw(icon(ic)), el('span', {}, [txt(label)])]);
        // An open test shows its advice without a pill. The pill is for what the references do say.
        if (rating === 'unknown' && !textOf({ type: 'root', children: rest }).replace(/^(unknown|not enough data)[.\s]*/i, '').trim()) rest.splice(0, rest.length, el('p', {}, [txt('No gem reference rates this one.')]));
        const pill = rating && rating !== 'unknown' ? [el('p', { className: ['care-pill'] }, [raw(`<span class="pill ${RATINGS[rating].cls}">${esc(ratingLabel(rating, `${lead.key} ${label}`))}</span>`)])] : [];
        return el('div', { className: ['care-card'] }, [head, ...pill, el('div', { className: ['care-text'] }, rest)]);
      }).filter(Boolean);
      if (open.length) {
        const names = open.length === 1 ? open[0] : `${open.slice(0, -1).join(', ')} and ${open[open.length - 1]}`;
        cards.push(el('div', { className: ['care-card', 'is-open'] }, [
          el('p', { className: ['care-head'] }, [raw(icon('warn')), el('span', {}, [txt('Skip To Be Safe')])]),
          el('div', { className: ['care-text'] }, [el('p', {}, [txt(`${names.charAt(0).toUpperCase()}${names.slice(1)}. Gem references give no clear answer for this stone, so the careful choice is to avoid ${open.length === 1 ? 'it' : 'them'}.`)])]),
        ]));
      }
      return [el('div', { className: ['care-grid'] }, cards)];
    }

    if (node.tagName === 'ul' && leads.filter(Boolean).length >= Math.max(2, Math.ceil(items.length * 0.6)) && items.some(hasBadgeAfterLead)) {
      return [el('ol', { className: ['timeline'], role: 'list' }, items.map((li, k) => {
        const lead = leads[k];
        if (!lead) return el('li', { className: ['tl-item'] }, [el('span', { className: ['tl-dot'], ariaHidden: 'true' }), el('div', { className: ['tl-body'] }, li.children)]);
        const body = itemBody(li);
        dropLeadStrong(body);
        let tag = null;
        const kids = meaningful(body.children);
        if (isEl(kids[0], 'span') && (kids[0].properties.className || []).includes('badge')) {
          tag = kids[0];
          body.children.splice(body.children.indexOf(tag), 1);
          const nx = body.children.find((c) => !isBlank(c));
          if (nx && nx.type === 'text') nx.value = nx.value.replace(/^\s+/, '');
        }
        const era = el('p', { className: ['tl-era'] }, [txt(lead.label.replace(/\.$/, '')), ...(tag ? [txt(' '), tag] : [])]);
        const today = /^today$/i.test(lead.label.replace(/\.$/, ''));
        const rest = body === li ? [el('p', {}, li.children)] : [el('p', {}, body.children), ...meaningful(li.children).slice(1)];
        return el('li', { className: ['tl-item', today ? 'is-today' : ''].filter(Boolean) }, [el('span', { className: ['tl-dot'], ariaHidden: 'true' }), el('div', { className: ['tl-body'] }, [era, ...rest])]);
      }))];
    }

    if (node.tagName === 'ol' && allLead) {
      addClass(node, 'step-cards');
      node.properties = { ...(node.properties || {}), role: 'list' }; // Safari drops list semantics when the numbers are drawn by CSS
      items.forEach((li, k) => {
        addClass(li, 'step-card');
        const body = itemBody(li);
        const strong = dropLeadStrong(body);
        tidyStart(body);
        const lead = el('p', { className: ['step-lead'] }, [txt(leads[k].label.replace(/[.,;]\s*$/, ''))]);
        const rest = body === li ? [el('p', {}, li.children.filter((c) => c !== strong))] : [el('p', {}, body.children), ...meaningful(li.children).slice(1)];
        li.children = [lead, ...rest];
      });
      return 'skip';
    }
    return undefined;
  });
}

/** After a bold lead is lifted out, "**Find the moon**, or the sky" leaves ", or the sky". Start clean. */
function tidyStart(body) {
  const first = (body.children || []).find((c) => !isBlank(c));
  if (!first || first.type !== 'text') return;
  const m = first.value.match(/^\s*[,;]\s*(.)/s);
  if (m) first.value = m[1].toUpperCase() + first.value.slice(m[0].length);
}

// ------------------------------------------------------------ headings
export function processHeadings(tree, slug = makeSlugger()) {
  walk(tree, (node) => {
    if (!isEl(node, ['h2', 'h3', 'h4'])) return undefined;
    if (!node.properties.id) node.properties.id = slug(textOf(node));
    return 'skip';
  });
  return slug;
}

export { FACET_LABELS };
