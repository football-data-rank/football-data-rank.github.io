// 意匠図鑑: 実在の作品の公式スクリーンショットURLを集める（GitHub Actions で実行）
// Steam ストア と App Store（iTunes Search API）から、画像のURLだけを集めて data/shots.json に書く。
// 画像そのものは保存しない（表示は各ストアの配信サーバーから）。
import fs from 'node:fs';

const DIR = new URL('../data/', import.meta.url);
const styles = JSON.parse(fs.readFileSync(new URL('styles.json', DIR)));
const prev = (() => { try { return JSON.parse(fs.readFileSync(new URL('shots.json', DIR))); } catch { return {}; } })();
const BLOCK = new Set((() => { try { return JSON.parse(fs.readFileSync(new URL('block.json', DIR))); } catch { return []; } })());
const sleep = ms => new Promise(r => setTimeout(r, ms));

const norm = s => s.toLowerCase().normalize('NFKC')
  .replace(/[™®©]/g, '').replace(/[\s:：・\-–—'’"!！?？.,、。()（）\[\]&＆/]/g, '');
const bigrams = s => { const a = []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a; };
function sim(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.4 + 0.6 * Math.min(a.length, b.length) / Math.max(a.length, b.length);
  const x = bigrams(a), y = bigrams(b); let hit = 0; const pool = [...y];
  for (const g of x) { const i = pool.indexOf(g); if (i >= 0) { hit++; pool.splice(i, 1); } }
  return (2 * hit) / (x.length + y.length || 1);
}

const BAD = /(soundtrack|\bost\b|dlc|season pass|pack\b|demo|art ?book|redmod|companion|コンパニオン|guide|ガイド|wiki|map\b|mapgenie|trivia|wallpaper|ステッカー|sticker|クイズ|quiz|検定|攻略|translator|言語交換)/i;
const score = (w, name) => BAD.test(name) ? 0 : Math.max(sim(w.n, name), w.q ? sim(w.q, name) : 0);

async function getJSON(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'ishou-zukan/1.0 (+https://football-data-rank.github.io/design/)' } });
      if (r.status === 429) { await sleep(20000); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch { await sleep(3000); }
  }
  return null;
}

async function steam(w) {
  const cand = new Map();
  for (const [term, l] of [[w.n, 'japanese'], ...(w.q ? [[w.q, 'english']] : [])]) {
    const s = await getJSON(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=jp&l=${l}`);
    await sleep(1500);
    for (const it of s?.items || []) { const sc = score(w, it.name); if (!cand.has(it.id) || cand.get(it.id).sc < sc) cand.set(it.id, { it, sc }); }
  }
  const best = [...cand.values()].sort((a, b) => b.sc - a.sc)[0];
  if (!best || best.sc < 0.8) return null;
  const d = await getJSON(`https://store.steampowered.com/api/appdetails?appids=${best.it.id}&l=japanese&cc=jp`);
  await sleep(1500);
  const data = d?.[best.it.id]?.data;
  if (!data || data.type !== 'game' || !data.screenshots?.length) return null;
  return {
    src: 'Steam', title: data.name || best.it.name, url: `https://store.steampowered.com/app/${best.it.id}/`,
    shots: data.screenshots.slice(0, 8).map(x => ({ t: x.path_thumbnail, f: x.path_full })), wide: true
  };
}

async function appstore(w) {
  const s = await getJSON(`https://itunes.apple.com/search?term=${encodeURIComponent(w.q || w.n)}&country=jp&entity=software&limit=10`);
  await sleep(3200); // iTunes Search API は1分あたり約20回まで
  const items = (s?.results || []).filter(it => !/Games?\b/.test(it.primaryGenreName) || true).map(it => ({ it, sc: score(w, it.trackName) })).sort((a, b) => b.sc - a.sc);
  const best = items[0];
  if (!best || best.sc < 0.8) return null;
  const it = best.it;
  const shots = (it.screenshotUrls?.length ? it.screenshotUrls : it.ipadScreenshotUrls || []).slice(0, 8);
  if (!shots.length) return null;
  const wide = /(\d+)x(\d+)/.exec(shots[0]); // 横長かどうか
  return {
    src: 'App Store', title: it.trackName, url: it.trackViewUrl.split('?')[0],
    shots: shots.map(u => ({ t: u.replace(/\/\d+x\d+[a-z]*\.(jpg|png|webp)$/i, '/392x0w.jpg'), f: u })),
    wide: wide ? +wide[1] > +wide[2] : false
  };
}


// ===== Wikimedia Commons（自由ライセンス・パブリックドメインの画像） =====
const COMMONS = (() => { try { return JSON.parse(fs.readFileSync(new URL('commons.json', DIR))); } catch { return {}; } })();
const STOP = new Set(['the','and','with','for','of','in','a','an','design','style','art','painting','image','photo','japanese','japan','1960s','1970s','1980s','1990s','1950s','1930s']);
const BADT = /(dall|\bsd\b ?-|sdxl|sd1\.5|stable diffusion|midjourney|ai[- ]generated|hentai|nsfw|nude|naked|erotic|porn|sex|cosplay|straw hat)/i;
const cleanT = t => (t.replace(/\s*(title|label) QS:.*$/, '').replace(/^(Japanese|English|Dutch|Persian|French|German):\s*/, '').replace(/^"|"$/g, '').trim() || t);
const strip = h => String(h || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
async function commons(qs) {
  const items = [], seen = new Set();
  for (const q of qs) {
    const toks = q.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !STOP.has(t));
    const u = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=20'
      + '&gsrsearch=' + encodeURIComponent(q + ' filetype:bitmap')
      + '&prop=imageinfo|categories&clshow=!hidden&cllimit=30&iiprop=url|size|mime|extmetadata&iiurlwidth=640';
    const r = await getJSON(u); await sleep(800);
    let got = 0;
    const pages = Object.values(r?.query?.pages || {}).sort((a, b) => a.index - b.index);
    for (const p of pages) {
      const ii = p.imageinfo?.[0]; if (!ii || seen.has(p.title)) continue;
      if (!/jpeg|png/.test(ii.mime) || ii.width < 500 || ii.height < 300) continue;
      const hay = (p.title + ' ' + (p.categories || []).map(c => c.title).join(' ')).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
      const hit = toks.filter(t => hay.includes(t)).length;
      if (toks.length && hit < Math.ceil(toks.length / 2)) continue;
      const m = ii.extmetadata || {};
      if (BADT.test(p.title + ' ' + strip(m.ObjectName?.value) + ' ' + strip(m.ImageDescription?.value))) continue;
      const lic = strip(m.LicenseShortName?.value);
      if (!lic) continue;
      seen.add(p.title);
      const t = ii.thumburl; const f = t.replace(/\/\d+px-/, '/1600px-');
      items.push({ t, f: ii.width > 1600 ? f : ii.url, title: cleanT(strip(m.ObjectName?.value) || p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, '')), by: strip(m.Artist?.value).slice(0, 80), lic, url: ii.descriptionurl, wide: ii.width >= ii.height });
      if (++got >= 5) break;
    }
  }
  return items.slice(0, 8);
}

const out = {};
const force = process.env.FORCE === '1';
let n = 0, found = 0;
for (const st of styles) for (const w of st.works) {
  if (!['ゲーム', 'アプリ'].includes(w.t) || w.skip) continue;
  const key = w.n;
  if (out[key]) continue;
  if (!force && prev[key] && prev[key].length) { out[key] = prev[key].filter(r => !BLOCK.has(key + '|' + r.src)); if (out[key].length) { found++; continue; } }
  n++;
    const res = [];
  try {
    const a = w.t === 'ゲーム' ? await steam(w) : null; if (a) res.push(a);
    const b = await appstore(w); if (b) res.push(b);
  } catch (e) { console.error('err', key, e.message); }
  out[key] = res.filter(r => !BLOCK.has(key + '|' + r.src));
  if (out[key].length) found++;
  console.log(`${res.length ? 'OK ' : '-- '} ${key}  ${res.map(r => r.src + ':' + r.title).join(' / ')}`);
}

let nc = 0;
for (const st of styles) {
  const key = 'style:' + st.id, qs = COMMONS[st.id];
  if (!qs) continue;
  if (!force && prev[key] && prev[key].length) { out[key] = prev[key]; nc++; continue; }
  try { out[key] = await commons(qs); } catch (e) { out[key] = []; console.error('commons err', st.id, e.message); }
  if (out[key].length) nc++;
  console.log(`${out[key].length ? 'IMG' : '---'} ${st.id}  ${out[key].map(x => x.title).slice(0, 3).join(' | ')}`);
}
console.log(`commons: ${nc} styles with images`);
fs.writeFileSync(new URL('shots.json', DIR), JSON.stringify(out));
console.log(`done: ${found} works with screenshots (${n} looked up)`);
