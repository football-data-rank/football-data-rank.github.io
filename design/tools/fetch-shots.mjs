// 意匠図鑑: 実在の作品の公式スクリーンショットURLを集める（GitHub Actions で実行）
// Steam ストア と App Store（iTunes Search API）から、画像のURLだけを集めて data/shots.json に書く。
// 画像そのものは保存しない（表示は各ストアの配信サーバーから）。
import fs from 'node:fs';

const DIR = new URL('../data/', import.meta.url);
const styles = JSON.parse(fs.readFileSync(new URL('styles.json', DIR)));
const prev = (() => { try { return JSON.parse(fs.readFileSync(new URL('shots.json', DIR))); } catch { return {}; } })();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const norm = s => s.toLowerCase().normalize('NFKC')
  .replace(/[™®©]/g, '').replace(/[\s:：・\-–—'’"!！?？.,、。()（）\[\]&＆/]/g, '');
const bigrams = s => { const a = []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a; };
function sim(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length) * 0.5 + 0.5;
  const x = bigrams(a), y = bigrams(b); let hit = 0; const pool = [...y];
  for (const g of x) { const i = pool.indexOf(g); if (i >= 0) { hit++; pool.splice(i, 1); } }
  return (2 * hit) / (x.length + y.length || 1);
}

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

async function steam(q) {
  const s = await getJSON(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&cc=jp&l=japanese`);
  await sleep(1500);
  const items = (s?.items || []).map(it => ({ it, sc: sim(q, it.name) })).sort((a, b) => b.sc - a.sc);
  const best = items[0];
  if (!best || best.sc < 0.72) return null;
  const d = await getJSON(`https://store.steampowered.com/api/appdetails?appids=${best.it.id}&l=japanese&cc=jp`);
  await sleep(1500);
  const data = d?.[best.it.id]?.data;
  if (!data?.screenshots?.length) return null;
  return {
    src: 'Steam', title: data.name || best.it.name, url: `https://store.steampowered.com/app/${best.it.id}/`,
    shots: data.screenshots.slice(0, 8).map(x => ({ t: x.path_thumbnail, f: x.path_full })), wide: true
  };
}

async function appstore(q) {
  const s = await getJSON(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&country=jp&entity=software&limit=8`);
  await sleep(3200); // iTunes Search API は1分あたり約20回まで
  const items = (s?.results || []).map(it => ({ it, sc: sim(q, it.trackName) })).sort((a, b) => b.sc - a.sc);
  const best = items[0];
  if (!best || best.sc < 0.72) return null;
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

const out = {};
const force = process.env.FORCE === '1';
let n = 0, found = 0;
for (const st of styles) for (const w of st.works) {
  if (!['ゲーム', 'アプリ'].includes(w.t) || w.skip) continue;
  const key = w.n;
  if (out[key]) continue;
  if (!force && prev[key] && prev[key].length) { out[key] = prev[key]; found++; continue; }
  n++;
  const q = w.q || w.n;
  const res = [];
  try {
    const a = w.t === 'ゲーム' ? await steam(q) : null; if (a) res.push(a);
    const b = await appstore(q); if (b) res.push(b);
  } catch (e) { console.error('err', key, e.message); }
  out[key] = res;
  if (res.length) found++;
  console.log(`${res.length ? 'OK ' : '-- '} ${key}  ${res.map(r => r.src + ':' + r.title).join(' / ')}`);
}
fs.writeFileSync(new URL('shots.json', DIR), JSON.stringify(out));
console.log(`done: ${found} works with screenshots (${n} looked up)`);
