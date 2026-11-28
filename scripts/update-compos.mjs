// Met à jour compos.json à partir de l'article « Les compos de la Xème journée » d'Allrugby.
//
// Usage :
//   node scripts/update-compos.mjs                 -> trouve tout seul l'article le plus récent
//   node scripts/update-compos.mjs <url>           -> lit cet article précis
//   node scripts/update-compos.mjs --file page.html [--dry]   -> lit un fichier local (test)
//
// Si un fichier source.txt existe et contient une adresse, elle est utilisée à la place de la recherche automatique.

import { readFile, writeFile, access } from 'node:fs/promises';

const OUT = process.env.COMPOS_FILE || 'compos.json';
const SEEDS = ['https://www.allrugby.com/news/', 'https://www.allrugby.com/'];
const UA = 'Mozilla/5.0 (compatible; compos-grande-melee/1.0; usage personnel)';
const TEAM_ALIASES = { 'paris': 'Stade français', 'bordeaux': 'Bordeaux-Bègles' };

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const fileIdx = args.indexOf('--file');
const LOCAL_FILE = fileIdx >= 0 ? args[fileIdx + 1] : null;
const URL_ARG = args.find((a) => /^https?:\/\//.test(a));

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'fr' } });
  if (!r.ok) throw new Error(`${url} : réponse HTTP ${r.status}`);
  return r.text();
}

// 1) Trouver l'article le plus récent « Top 14 - Les compos de la Xème journée »
async function discover() {
  const re = /(?:https?:\/\/www\.allrugby\.com)?(\/news\/top-14-\d{4}-j(\d+)-compos-(\d+)\.html)/g;
  for (const seed of SEEDS) {
    try {
      const html = await get(seed);
      const found = [...html.matchAll(re)].map((m) => ({ path: m[1], id: Number(m[3]) }));
      if (found.length) {
        found.sort((a, b) => b.id - a.id);
        return 'https://www.allrugby.com' + found[0].path;
      }
      console.warn(`Aucun article de compos Top 14 repéré sur ${seed}`);
    } catch (e) {
      console.warn(String(e.message || e));
    }
  }
  throw new Error("Impossible de trouver l'article des compos. Crée un fichier source.txt contenant son adresse.");
}

async function pickSource() {
  if (URL_ARG) return URL_ARG;
  try {
    await access('source.txt');
    const s = (await readFile('source.txt', 'utf8')).trim().split(/\r?\n/)[0].trim();
    if (/^https?:\/\//.test(s)) return s;
  } catch {}
  return discover();
}

// 2) Transformer la page en texte brut (marche aussi sur du texte déjà mis en forme Markdown)
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
function pageToText(html) {
  let t = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, '\n');
  t = t.replace(/<[^>]+>/g, '');
  t = decodeEntities(t);
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '');
  return t.replace(/[\u00a0\t]+/g, ' ');
}

// 3) Noms
function titleCase(s) {
  return s
    .toLowerCase()
    .replace(/(^|[\s\-'’])(\p{L})/gu, (_, p, c) => p + c.toUpperCase())
    .replace(/\bMc(\p{L})/gu, (_, c) => 'Mc' + c.toUpperCase());
}
function teamName(raw) {
  const k = raw.trim().toLowerCase();
  return TEAM_ALIASES[k] ?? titleCase(raw.trim());
}
function splitInitial(raw) {
  const m = raw.match(/^(\p{Lu}\p{Ll}?\.)\s+(.+)$/u);
  return m ? { ini: m[1], surname: m[2] } : { ini: '', surname: raw };
}
// Prénom en initiale seulement quand deux joueurs d'un même club ont le même nom
function displayNames(rawNames) {
  const parts = rawNames.map(splitInitial);
  const count = {};
  parts.forEach((p) => { const k = p.surname.toLowerCase(); count[k] = (count[k] || 0) + 1; });
  return parts.map((p) => {
    const sn = titleCase(p.surname);
    return count[p.surname.toLowerCase()] > 1 && p.ini ? `${p.ini} ${sn}` : sn;
  });
}

// 4) Lire une équipe : « PARIS : 1. J. ISCARO 2. L. PEYRESBLANQUES ... 23. G. MELIKIDZE »
function readTeam(text, from) {
  const names = [];
  let pos = from;
  for (let k = 1; k <= 23; k++) {
    let end;
    if (k < 23) {
      end = text.indexOf(`${k + 1}. `, pos);
      if (end < 0) return null;
    } else {
      const rest = text.slice(pos);
      const m = rest.match(/\n|\s\d+\s+changement|\s→|NEW\s*!|VS Allrugby/i);
      end = pos + (m ? m.index : Math.min(rest.length, 40));
    }
    const raw = text.slice(pos, end).replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 45 || /\d/.test(raw)) return null;
    names.push(raw);
    pos = end + (k < 23 ? `${k + 1}. `.length : 0);
  }
  return names;
}

function parseArticle(text) {
  const jm = text.match(/(\d+)\s*(?:ème|ère|er|e)\s+journée/i);
  const journee = jm ? Number(jm[1]) : null;
  const teams = [];
  const sections = text.split(/Compo du match\s+/i).slice(1);
  for (const sec of sections) {
    const head = sec.match(/^([^\n,]+?)\s+-\s+([^\n,]+?),\s*le\s/i);
    if (!head) continue;
    const label = `${teamName(head[1])} – ${teamName(head[2])}`;
    const re = /(?<![\p{Lu}0-9])(\p{Lu}[\p{Lu}0-9'’\- ]{1,30}?)\s*:\s*1\.\s/gu;
    let m;
    while ((m = re.exec(sec))) {
      const raw = readTeam(sec, m.index + m[0].length);
      if (!raw) { console.warn(`Équipe ignorée (liste incomplète) : ${m[1].trim()}`); continue; }
      const team = teamName(m[1]);
      const shown = displayNames(raw);
      teams.push({ team, match: label, players: shown.map((name, i) => ({ num: i + 1, name })) });
    }
  }
  return { journee, teams };
}

// 5) Fusionner avec le fichier existant et écrire
function serialize(meta, players) {
  const head = { updated: meta.updated, ...(meta.journee ? { journee: meta.journee } : {}), ...(meta.source ? { source: meta.source } : {}) };
  const pre = JSON.stringify(head).slice(0, -1);
  return `${pre},"players":[\n${players.map((p) => JSON.stringify(p)).join(',\n')}\n]}\n`;
}

async function main() {
  let html, source = null;
  if (LOCAL_FILE) html = await readFile(LOCAL_FILE, 'utf8');
  else { source = await pickSource(); console.log('Article lu :', source); html = await get(source); }

  const { journee, teams } = parseArticle(pageToText(html));
  if (!teams.length) throw new Error("Aucune composition reconnue dans la page : la mise en page d'Allrugby a peut-être changé.");

  let prev = { players: [] };
  try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const prevCaps = new Set(prev.players.filter((p) => p.cap && p.starter).map((p) => `${p.team}|${p.name}`));
  const sameJournee = journee && prev.journee === journee;

  const fresh = [];
  for (const t of teams) {
    for (const p of t.players) {
      const starter = p.num <= 15;
      fresh.push({
        id: `${t.team}|${p.num}|${p.name}`, team: t.team, num: p.num, name: p.name,
        cap: starter && prevCaps.has(`${t.team}|${p.name}`), starter, match: t.match,
      });
    }
  }
  const replaced = new Set(fresh.map((p) => p.team));
  const kept = sameJournee ? prev.players.filter((p) => !replaced.has(p.team)) : [];
  const players = [...kept, ...fresh];

  const changed = JSON.stringify(players) !== JSON.stringify(prev.players) || journee !== (prev.journee ?? null);
  console.log(`Journée ${journee ?? '?'} : ${teams.length} équipes lues (${teams.map((t) => t.team).join(', ')})`);
  if (kept.length) console.log(`${new Set(kept.map((p) => p.team)).size} équipes conservées de la version précédente (pas encore publiées).`);
  if (!changed) { console.log('Aucun changement : fichier laissé tel quel.'); return; }
  if (DRY) { console.log('Mode --dry : rien écrit.'); return; }
  const meta = { updated: new Date().toISOString(), journee, source };
  await writeFile(OUT, serialize(meta, players), 'utf8');
  console.log(`${OUT} mis à jour (${players.length} joueurs).`);
}

main().catch((e) => { console.error('ERREUR :', e.message || e); process.exit(1); });
