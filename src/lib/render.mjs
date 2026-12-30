// Glue between the site model, the photo files and the Markdown pipeline.
import { renderDocument } from './md/pipeline.mjs';
import { makeSourcePolicy } from './sources.mjs';
import { parsePhotoComments, photoFolder, findPhotoFile } from './photos.mjs';
import { PHOTO_FILES, PHOTO_PATHS, figureHtml, cutoutHtml, CUTOUTS } from './images.mjs';
import { INTENTIONS } from './ui.mjs';
import tiers from '../data/source_tiers.json';
import picks from '../data/photo_picks.json';
import picksWhat from '../data/photo_picks_what.json';
import intents from '../data/intent_rankings.json';
import stonesIndex from '../data/stones.json';
import stoneExtras from '../data/stone_extras.json';

export const policy = makeSourcePolicy(tiers);
export { intents, stonesIndex, stoneExtras };

/** The checked hero of a page, src/assets/photos/<page id>/hero.* with its credit from picks.json. */
export function pickedHero(page) {
  const pick = picks[page.id];
  if (!pick || !(pick.credit || pick.illustration)) return null;
  const path = ['jpg', 'jpeg', 'png', 'webp'].map((e) => `/src/assets/photos/${page.id}/hero.${e}`).find((p) => PHOTO_PATHS.has(p));
  if (!path) return null;
  return { path, meta: PHOTO_FILES.get(path), credit: pick.credit || null, caption: pick.illustration ? `${pick.caption}.` : null, page: pick.page_url || null, license: pick.license || null, alt: pick.alt_text || (pick.visual ? pick.visual.split(/[;.]/)[0].trim() : '') };
}

/** The checked "What It Is" photo of a stone page, src/assets/photos/<page id>/what.* with its caption from picks_what.json. */
export function pickedWhat(page) {
  const pick = picksWhat[page.id];
  if (!pick) return null;
  const path = ['jpg', 'jpeg', 'png', 'webp'].map((e) => `/src/assets/photos/${page.id}/what.${e}`).find((p) => PHOTO_PATHS.has(p));
  if (!path) return null;
  const caption = String(pick.caption || '').trim();
  const alt = caption || (pick.visual ? pick.visual.split(/[;.]/)[0].trim() : '');
  return { role: 'what', path, meta: PHOTO_FILES.get(path), caption: caption ? `${caption.replace(/[.\s]+$/, '')}.` : null, credit: pick.credit || null, page: pick.page_url || null, license: pick.license || null, alt };
}

/** Photo notes of a page with their files, when the files exist. */
export function photosOf(page) {
  const folder = photoFolder(page);
  const picked = pickedHero(page);
  const list = parsePhotoComments(page.body).map((p) => {
    if (p.hero && picked) {
      // The checked photo in site/photos wins over the note's own image.
      const alt = p.file && p.file.includes(`site/photos/${page.id}/hero`) && p.alt ? p.alt : picked.alt;
      return { ...p, usable: true, image: null, page: picked.page, credit: picked.credit, caption: picked.caption || null, license: picked.license, alt, assetFile: picked.path, meta: picked.meta };
    }
    const asset = p.usable ? findPhotoFile(folder, p, PHOTO_PATHS) : null;
    return { ...p, assetFile: asset, meta: asset ? PHOTO_FILES.get(asset) : null };
  });
  if (picked && !list.some((p) => p.hero)) {
    list.unshift({ role: 'hero', hero: true, usable: true, raw: '', page: picked.page, credit: picked.credit, caption: picked.caption, license: picked.license, alt: picked.alt, assetFile: picked.path, meta: picked.meta });
  }
  return list;
}

let cutCache = null;

/** The cut-outs as HTML, by stone slug, once per build. They stand in where a stone has no page photo yet. */
export async function stoneCutouts() {
  if (cutCache) return cutCache;
  cutCache = new Map();
  for (const slug of CUTOUTS.keys()) cutCache.set(slug, await cutoutHtml(slug, { box: 160 }));
  return cutCache;
}
const cutTile = (html, variant) => (html ? `<div class="cut-tile is-${variant}">${html}</div>` : null);

/** Side photos of a compare page, src/assets/photos/<page id>/pair-<stone>.jpg with its entry in photo_picks.json. */
export function pickedPair(page) {
  return String(page.slug || '').split('-vs-').map((slug, i) => {
    const key = `${page.id}/pair-${slug}`;
    const path = `/src/assets/photos/${key}.jpg`;
    const pick = picks[key];
    if (!pick || !PHOTO_PATHS.has(path)) return null;
    return { role: `pair-${i ? 'right' : 'left'}`, pair: i ? 'right' : 'left', label: slug, usable: true, assetFile: path, meta: PHOTO_FILES.get(path), credit: pick.credit, page: pick.page_url || null, license: pick.license || null, alt: pick.alt_text || '' };
  }).filter(Boolean);
}

let thumbCache = null;

/** Small versions of each built stone page's hero photo, for cards elsewhere on the site. */
export async function stoneThumbs(site) {
  if (thumbCache) return thumbCache;
  thumbCache = new Map();
  for (const p of site.pages.filter((x) => x.type === 'stone')) {
    const hero = photosOf(p).find((x) => x.hero && x.meta);
    if (!hero) continue;
    const [card, rank, circle] = await Promise.all([
      figureHtml(hero, hero.meta, { variant: 'card' }),
      figureHtml(hero, hero.meta, { variant: 'rank' }),
      figureHtml(hero, hero.meta, { variant: 'circle' }),
    ]);
    thumbCache.set(p.slug, { card, rank, circle, credit: hero.credit || hero.caption || '' });
  }
  return thumbCache;
}

/** Intentions a stone is linked to, strongest first (from intent_rankings.json). */
export function knownFor(slug, limit = 4) {
  const out = [];
  for (const [key, list] of Object.entries(intents)) {
    const hit = list.find((r) => r.slug === slug);
    if (hit && hit.facets >= 2) out.push({ key, label: INTENTIONS[key]?.label || key, facets: hit.facets, url: `/crystals-for/${key}/` });
  }
  return out.sort((a, b) => b.facets - a.facets).slice(0, limit);
}

/** Built compare pages that involve a stone. */
export function comparesFor(site, slug) {
  return site.pages
    .filter((p) => p.type === 'compare')
    .filter((p) => p.slug.split('-vs-').includes(slug))
    .map((p) => ({ url: p.url, title: p.data.h1 }));
}

export async function renderPage(page, site) {
  const ownPair = page.type === 'compare' ? pickedPair(page) : [];
  const photos = ownPair.length === 2 ? [...ownPair, ...photosOf(page).filter((p) => !p.pair)] : photosOf(page);
  const thumbs = await stoneThumbs(site);
  const cuts = await stoneCutouts();
  const photoHtml = new Map();
  const photoCardHtml = new Map();
  let heroHtml = null;
  const pair = [];
  for (const p of photos) {
    if (p.pair) { pair.push({ side: p.pair, label: p.label, html: p.meta ? await figureHtml(p, p.meta, { variant: 'card' }) : null }); continue; }
    if (!p.meta || !p.role) continue;
    if (p.hero) {
      if (!heroHtml) heroHtml = await figureHtml(p, p.meta, { variant: page.type === 'stone' || page.type === 'home' ? 'hero' : 'wide', eager: true });
      photoHtml.set('hero', heroHtml);
    } else if (!photoHtml.has(p.role)) {
      photoHtml.set(p.role, await figureHtml(p, p.meta, { variant: 'inline' }));
      // The page's second photo (its first after the hero) can become the photo card beside "What It Is".
      if (page.type === 'stone' && !photoCardHtml.size) photoCardHtml.set(p.role, await figureHtml(p, p.meta, { variant: 'aside' }));
    }
  }
  // The What It Is photo card uses the page's checked "what" photo first, then the page's second photo.
  const what = page.type === 'stone' ? pickedWhat(page) : null;
  const whatCardHtml = what && what.meta ? await figureHtml(what, what.meta, { variant: 'aside' }) : null;
  const ctx = {
    whatCardHtml,
    keepHidden: page.type === 'home',
    preview: site.preview,
    isBuilt: site.isBuilt,
    policy,
    photos,
    photoHtml,
    photoCardHtml,
    extras: page.type === 'stone' ? (stoneExtras.pages[page.id] || null) : null,
    imaList: stoneExtras.imaList,
    data: { intents, stones: stonesIndex.stones },
    helpers: {
      stoneThumb: (slug, variant = 'card') => thumbs.get(slug)?.[variant] || cutTile(cuts.get(slug), variant),
      stoneCutout: (slug) => cuts.get(slug) || null,
      knownFor: (slug) => knownFor(slug),
      comparesFor: (slug) => comparesFor(site, slug),
    },
  };
  const doc = await renderDocument(page, ctx);
  doc.heroHtml = heroHtml || null;
  doc.photos = photos;
  doc.pair = pair;
  return doc;
}
