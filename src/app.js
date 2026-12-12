{
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d){ try { const v = localStorage.getItem('dd_' + k); return v == null ? d : JSON.parse(v); } catch(e){ return d; } },
  set(k, v){ try { localStorage.setItem('dd_' + k, JSON.stringify(v)); } catch(e){} }
};

/* ---------- state ---------- */
const S = {
  gg: null, ctx: null, tx: null, rx: null, rate: 0,
  listening: false, sending: false, queue: [],
  seen: new Map(),            // id -> {count, timer}
  log: store.get('log', []),
  wps: store.get('wps', []),
  peers: {}, pos: store.get('pos', null), heading: null,
  loudSince: 0, lastDecode: Date.now(), jam: false
};
for (const id of store.get('seen', [])) S.seen.set(id, {count: 1});
function remember(id){ const ids = [...S.seen.keys()].slice(-400); store.set('seen', ids); }
const REPLAY_WINDOW_MIN = 10;
$('call').value = store.get('call', 'PVEE');
$('call').oninput = () => store.set('call', $('call').value.toUpperCase());

/* ---------- status chips ---------- */
function status(){
  const peers = Object.keys(S.peers).length;
  const chips = [
    [S.listening ? 'Listening' : 'Not listening', S.listening],
    [S.sending ? 'Transmitting' : 'Idle', S.sending],
    [peers + (peers === 1 ? ' station heard' : ' stations heard'), peers > 0],
    [S.pos ? 'Position fixed' : 'No position', !!S.pos],
    [$('pass').value ? 'Encrypted channel' : 'Open channel', !!$('pass').value]
  ];
  if (S.jam) chips.unshift(['Possible jamming', true]);
  $('status').innerHTML = chips.map(([t, on]) => `<span class="chip${on ? ' on' : ''}">${esc(t)}</span>`).join('');
}
$('pass').oninput = status;

/* ---------- ggwave ---------- */
async function engine(){
  if (S.gg) return;
  S.ctx = new (window.AudioContext || window.webkitAudioContext)({sampleRate: 48000});
  S.rate = S.ctx.sampleRate;
  S.gg = await ggwave_factory({print(){}, printErr(){}});
  const p = S.gg.getDefaultParameters();
  p.sampleRateInp = S.rate; p.sampleRateOut = S.rate;
  S.tx = S.gg.init(p); S.rx = S.gg.init(p);
}
const proto = () => S.gg.ProtocolId['GGWAVE_PROTOCOL_' + $('proto').value];
function toF32(i8){ return new Float32Array(i8.buffer.slice(i8.byteOffset, i8.byteOffset + i8.byteLength)); }
function feed(inst, f32){ const r = S.gg.decode(inst, new Int8Array(f32.buffer.slice(f32.byteOffset, f32.byteOffset + f32.byteLength))); return r && r.length ? new TextDecoder().decode(r) : null; }

/* ---------- crypto: AES-GCM from passphrase ---------- */
const keys = {};
async function key(pass){
  if (keys[pass]) return keys[pass];
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return keys[pass] = crypto.subtle.deriveKey({name:'PBKDF2', salt:new TextEncoder().encode('deaddrop-spyhack'), iterations:60000, hash:'SHA-256'},
    base, {name:'AES-GCM', length:128}, false, ['encrypt','decrypt']);
}
const b64 = u8 => btoa(String.fromCharCode(...u8)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
async function seal(text){
  const pass = $('pass').value;
  const data = new TextEncoder().encode(text);
  if (!pass) return 'O' + b64(data);
  const iv = crypto.getRandomValues(new Uint8Array(8));
  const ct = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv, tagLength:64}, await key(pass), data));
  const out = new Uint8Array(8 + ct.length); out.set(iv); out.set(ct, 8);
  return 'E' + b64(out);
}
async function unseal(sealed){
  const mode = sealed[0], raw = unb64(sealed.slice(1));
  if (mode === 'O') return new TextDecoder().decode(raw);
  const pass = $('pass').value;
  if (!pass) return null;
  try {
    const pt = await crypto.subtle.decrypt({name:'AES-GCM', iv: raw.slice(0, 8), tagLength:64}, await key(pass), raw.slice(8));
    return new TextDecoder().decode(pt);
  } catch(e){ return null; }
}
async function fingerprint(s){
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...h.slice(0, 4)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* frame: DD<ttl><sealed>   inner: type|from|minute|body */
const minute = () => Math.floor(Date.now() / 60000).toString(36);
async function frame(type, body, ttl, at){
  const inner = [type, ($('call').value || 'ANON').toUpperCase().slice(0, 8), at || minute(), body].join('|');
  return 'DD' + ttl + await seal(inner);
}

/* ---------- transmit ---------- */
async function play(text){
  await engine();
  if (S.ctx.state !== 'running') await S.ctx.resume();
  const wave = toF32(S.gg.encode(S.tx, text, proto(), 15));
  const buf = S.ctx.createBuffer(1, wave.length, S.rate);
  buf.getChannelData(0).set(wave);
  const src = S.ctx.createBufferSource(); src.buffer = buf; src.connect(S.ctx.destination);
  S.sending = true; status();
  await new Promise(r => { src.onended = r; src.start(); });
  S.sending = false; status();
}
async function pump(){
  if (S.pumping) return; S.pumping = true;
  while (S.queue.length){ const t = S.queue.shift(); try { await play(t); } catch(e){ note('Could not play audio: ' + e.message); } await new Promise(r => setTimeout(r, 600)); }
  S.pumping = false;
}
async function send(type, body){
  const f = await frame(type, body, +$('ttl').value);
  const id = await fingerprint(f.slice(3));
  S.seen.set(id, {count: 1}); remember(id);
  add({id, dir: 'me', type, from: ($('call').value || 'ANON').toUpperCase(), body, hops: 0, sealed: f[3] === 'E', t: Date.now()});
  S.queue.push(f); pump();
}

/* ---------- receive ---------- */
async function heard(text){
  if (!text.startsWith('DD')) return;
  const ttl = +text[2], sealed = text.slice(3);
  const id = await fingerprint(sealed);
  const seen = S.seen.get(id);
  if (seen){ seen.count++; if (seen.count >= 2 && seen.timer){ clearTimeout(seen.timer); seen.timer = null; } return; }
  const entry = {count: 1};
  S.seen.set(id, entry); remember(id);
  S.lastDecode = Date.now(); S.jam = false;
  const inner = await unseal(sealed);
  const hops = Math.max(0, +$('ttl').value - ttl);
  if (inner){
    const [type, from, ts, ...rest] = inner.split('|');
    const body = rest.join('|');
    const age = Math.floor(Date.now() / 60000) - parseInt(ts, 36);
    if (!(age <= REPLAY_WINDOW_MIN && age >= -3)){
      add({id, dir: 'warn', type, from, body: `Rejected: sent ${isFinite(age) ? age + ' minutes ago' : 'at an unreadable time'}. Possible replay of an old recording: "${body}"`, hops, sealed: sealed[0] === 'E', t: Date.now()});
      status(); return;
    }
    S.peers[from] = Date.now();
    add({id, dir: 'in', type, from, body, hops, sealed: sealed[0] === 'E', t: Date.now()});
    if (type === 'W'){ const [n, la, lo] = body.split(','); saveWp(n, +la, +lo, from); }
    if (type === 'S'){ const [la, lo] = body.split(','); if (isFinite(+la)) saveWp('SOS ' + from, +la, +lo, from); }
  } else {
    add({id, dir: 'relay', type: '?', from: '?', body: 'Sealed message, carrying it onward', hops, sealed: true, t: Date.now()});
  }
  if ($('relay').checked && ttl > 1){
    entry.timer = setTimeout(() => { entry.timer = null; S.queue.push('DD' + (ttl - 1) + sealed); pump(); markRelayed(id); }, 2500 + Math.random() * 4000);
  }
  status();
}
async function listen(){
  await engine();
  if (S.listening) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}});
  } catch(e){
    $('micNote').textContent = 'Microphone blocked here. Open the downloaded file in Chrome on your laptop, or decode a recording below.';
    return;
  }
  if (S.ctx.state !== 'running') await S.ctx.resume();
  const srcN = S.ctx.createMediaStreamSource(stream);
  const proc = S.ctx.createScriptProcessor(1024, 1, 1);
  proc.onaudioprocess = e => {
    const d = e.inputBuffer.getChannelData(0);
    let peak = 0; for (let i = 0; i < d.length; i += 16) peak = Math.max(peak, Math.abs(d[i]));
    $('lvl').style.width = Math.min(100, peak * 300) + '%';
    if (S.sending) return;
    const now = Date.now();
    if (peak > 0.25){ if (!S.loudSince) S.loudSince = now; } else S.loudSince = 0;
    const jam = S.loudSince && now - S.loudSince > 8000 && now - S.lastDecode > 15000;
    if (jam && !S.jam){ S.jam = true; note('Loud signal but nothing decodes for 15 s. Possible jamming: move closer, switch to Audible robust, or use the Morse light.'); status(); }
    if (!jam && S.jam && !S.loudSince){ S.jam = false; status(); }
    const r = feed(S.rx, new Float32Array(d));
    if (r) heard(r);
  };
  srcN.connect(proc); proc.connect(S.ctx.destination);
  S.listening = true; S.proc = proc;
  $('listen').textContent = 'Listening'; $('micNote').textContent = 'Microphone live. Keep devices within a few metres for the first test.';
  status();
}

/* ---------- log ---------- */
const kinds = {M: 'Message', W: 'Rally point', S: 'SOS', '?': 'Relay', N: 'Numbers'};
function add(m){ S.log.unshift(m); S.log = S.log.slice(0, 60); store.set('log', S.log); draw(); }
function markRelayed(id){ const m = S.log.find(x => x.id === id); if (m){ m.relayed = true; store.set('log', S.log); draw(); } }
function note(text){ add({id: 'n' + Date.now(), dir: 'relay', type: '?', from: 'SYSTEM', body: text, hops: 0, t: Date.now()}); }
function draw(){
  $('log').innerHTML = S.log.map(m => {
    const when = new Date(m.t).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
    const how = m.dir === 'me' ? 'sent' : m.hops ? `${m.hops} hop${m.hops > 1 ? 's' : ''}` : 'direct';
    return `<li class="${m.dir}"><div class="meta">${esc(kinds[m.type] || 'Message')} · ${esc(m.from)} · ${when} · ${how}${m.sealed ? ' · encrypted' : ''}${m.relayed ? ' · relayed' : ''}</div><div class="body">${esc(m.body)}</div></li>`;
  }).join('') || '<li class="relay"><div class="body">Nothing on the channel yet.</div></li>';
}

/* ---------- send buttons ---------- */
$('msg').oninput = () => $('cnt').textContent = $('msg').value.length;
$('send').onclick = () => { const v = $('msg').value.trim().replace(/\|/g, '/'); if (!v) return; send('M', v); $('msg').value = ''; $('cnt').textContent = 0; };
$('sos').onclick = () => send('S', S.pos ? S.pos.lat.toFixed(5) + ',' + S.pos.lon.toFixed(5) : 'no fix');
$('listen').onclick = listen;
$('clear').onclick = () => { S.log = []; store.set('log', S.log); draw(); };

/* ---------- morse flash ---------- */
const MORSE = {A:'.-',B:'-...',C:'-.-.',D:'-..',E:'.',F:'..-.',G:'--.',H:'....',I:'..',J:'.---',K:'-.-',L:'.-..',M:'--',N:'-.',O:'---',P:'.--.',Q:'--.-',R:'.-.',S:'...',T:'-',U:'..-',V:'...-',W:'.--',X:'-..-',Y:'-.--',Z:'--..',0:'-----',1:'.----',2:'..---',3:'...--',4:'....-',5:'.....',6:'-....',7:'--...',8:'---..',9:'----.'};
let flashing = false;
$('morse').onclick = async () => {
  const text = ($('msg').value.trim() || 'SOS').toUpperCase();
  const el = $('flash'); el.style.display = 'flex'; flashing = true;
  try { await el.requestFullscreen?.(); } catch(e){}
  const unit = 160, wait = ms => new Promise(r => setTimeout(r, ms));
  for (const word of text.split(/\s+/)){
    for (const ch of word){
      const code = MORSE[ch]; if (!code) continue;
      for (const s of code){ if (!flashing) break; el.style.background = '#fff'; await wait(s === '.' ? unit : unit * 3); el.style.background = '#000'; await wait(unit); }
      await wait(unit * 2);
    }
    await wait(unit * 4);
  }
  stopFlash();
};
function stopFlash(){ flashing = false; $('flash').style.display = 'none'; $('flash').style.background = '#000'; try { document.exitFullscreen?.(); } catch(e){} }
$('flash').onclick = stopFlash;

/* ---------- numbers station: voice + one-time pad ---------- */
const CODE = {' ': '00', '.': '40', ',': '41', ':': '42', '?': '43', '-': '44', '/': '45'};
for (let i = 0; i < 26; i++) CODE[String.fromCharCode(65 + i)] = String(i + 1).padStart(2, '0');
for (let i = 0; i < 10; i++) CODE[String(i)] = String(30 + i);
const DECODE = Object.fromEntries(Object.entries(CODE).map(([k, v]) => [v, k]));
async function padDigits(page, n){
  const pass = $('pass').value || 'open-channel';
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const out = []; let block = 0;
  while (out.length < n){
    const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`deaddrop-pad|${page}|${block++}`)));
    for (const b of h){ if (b < 250 && out.length < n) out.push(b % 10); }
  }
  return out;
}
const groups = digits => digits.join('').match(/.{1,5}/g) || [];
async function encipher(text, page){
  let plain = [...text.toUpperCase()].map(c => CODE[c] || '').join('');
  while (plain.length % 5) plain += '0';
  const pad = await padDigits(page, plain.length);
  return groups([...plain].map((d, i) => (+d + pad[i]) % 10));
}
async function decipher(cipherText, page){
  const c = cipherText.replace(/\D/g, '');
  const pad = await padDigits(page, c.length);
  const plain = [...c].map((d, i) => (+d - pad[i] + 10) % 10).join('');
  return (plain.match(/../g) || []).map(p => DECODE[p] ?? '').join('').trim();
}
function speak(lines){
  if (!('speechSynthesis' in window)){ note('This browser has no speech voice. Read the groups aloud yourself.'); return; }
  speechSynthesis.cancel();
  const voice = speechSynthesis.getVoices().find(v => /^en/i.test(v.lang));
  for (const line of lines){ const u = new SpeechSynthesisUtterance(line); u.rate = 0.8; u.pitch = 0.9; if (voice) u.voice = voice; speechSynthesis.speak(u); }
}
const say = g => [...g].join(', ');
$('nsSpeak').onclick = async () => {
  const text = $('msg').value.trim() || 'SOS';
  const page = +$('nsPage').value || 1;
  const gs = await encipher(text, page);
  $('nsOut').textContent = `Page ${page} · ${gs.length} groups\n` + gs.join(' ');
  const call = ($('call').value || 'ANON').toUpperCase();
  speak([`Attention. Attention. ${[...call].join(' ')}. Page ${page}. ${gs.length} groups.`, ...gs.flatMap(g => [say(g), say(g)]), 'End of message. End of message.']);
  S.log.unshift({id: 'n' + Date.now(), dir: 'me', type: 'N', from: call, body: `${text}  →  page ${page}: ${gs.join(' ')}`, hops: 0, t: Date.now()}); store.set('log', S.log); draw();
};
$('nsStop').onclick = () => { try { speechSynthesis.cancel(); } catch(e){} };
$('nsDecode').onclick = async () => {
  const out = await decipher($('nsIn').value, +$('nsPage').value || 1);
  $('nsOut').textContent = out ? `Decoded: ${out}` : 'Nothing decoded. Check the page number and the passphrase.';
};
$('nsPad').onclick = async () => {
  const page = +$('nsPage').value || 1;
  const pad = await padDigits(page, 100);
  $('nsOut').textContent = `Pad page ${page} (first 20 groups)\n` + groups(pad).join(' ') + '\n\nCode sheet: A=01 … Z=26, 0-9 = 30-39, space = 00. Subtract the pad digit by digit, no carrying.';
};

/* ---------- navigation ---------- */
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
function dist(a, b){ const R = 6371000, dLa = rad(b.lat - a.lat), dLo = rad(b.lon - a.lon); const h = Math.sin(dLa / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
function bearing(a, b){ const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat)); const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon)); return (deg(Math.atan2(y, x)) + 360) % 360; }
const card = b => ['N','NE','E','SE','S','SW','W','NW'][Math.round(b / 45) % 8];
function saveWp(name, lat, lon, from){
  if (!isFinite(lat) || !isFinite(lon)) return;
  S.wps = S.wps.filter(w => w.name !== name); S.wps.unshift({name, lat, lon, from: from || 'me'}); S.wps = S.wps.slice(0, 12);
  store.set('wps', S.wps); nav();
}
function nav(){
  $('gpsLine').textContent = S.pos ? `My position ${S.pos.lat.toFixed(5)}, ${S.pos.lon.toFixed(5)}${S.pos.manual ? ' (set by hand)' : ' (GPS)'}${S.heading != null ? ' · heading ' + Math.round(S.heading) + '°' : ''}` : 'GPS works without mobile data. No fix yet.';
  $('wps').innerHTML = S.wps.map((w, i) => {
    let info = 'Set your position to get bearing and distance', rot = 0;
    if (S.pos){ const d = dist(S.pos, w), b = bearing(S.pos, w); rot = S.heading != null ? b - S.heading : b; info = `${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(2) + ' km'} · bearing ${Math.round(b)}° ${card(b)}`; }
    return `<div style="display:grid;grid-template-columns:48px minmax(0,1fr) auto;gap:10px;align-items:center;border:1px solid var(--line);border-radius:10px;padding:8px">
      <svg viewBox="0 0 40 40" width="44" height="44" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" opacity=".3"/><path d="M20 5 L27 28 L20 23 L13 28Z" fill="#b3261e" transform="rotate(${rot.toFixed(0)} 20 20)"/></svg>
      <div><b>${esc(w.name)}</b> <span class="small">from ${esc(w.from)}</span><div class="small">${info}</div></div>
      <button data-i="${i}" class="bc">Broadcast</button></div>`;
  }).join('') || '<p class="small">No rally points yet.</p>';
  status();
}
$('wps').onclick = e => { const b = e.target.closest('.bc'); if (!b) return; const w = S.wps[+b.dataset.i]; send('W', [w.name.replace(/[,|]/g, ' '), w.lat.toFixed(5), w.lon.toFixed(5)].join(',')); };
$('wadd').onclick = () => { const n = $('wname').value.trim() || 'Point ' + (S.wps.length + 1); saveWp(n.replace(/[,|]/g, ' '), parseFloat($('wlat').value), parseFloat($('wlon').value)); $('wname').value = ''; };
$('mypos').onclick = () => { const la = parseFloat($('wlat').value), lo = parseFloat($('wlon').value); if (isFinite(la) && isFinite(lo)){ S.pos = {lat: la, lon: lo, manual: true}; store.set('pos', S.pos); nav(); } else { $('gpsLine').textContent = 'Type latitude and longitude above first.'; } };
$('where').onclick = () => {
  if (!navigator.geolocation){ $('gpsLine').textContent = 'No location sensor here. Set your position by hand.'; return; }
  navigator.geolocation.watchPosition(p => { S.pos = {lat: p.coords.latitude, lon: p.coords.longitude}; store.set('pos', S.pos); $('wlat').value = S.pos.lat.toFixed(5); $('wlon').value = S.pos.lon.toFixed(5); nav(); },
    () => { $('gpsLine').textContent = 'Location blocked here. Open the downloaded file, or set your position by hand.'; }, {enableHighAccuracy: true});
  const onOri = e => { const h = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null); if (h != null){ S.heading = h; nav(); } };
  if (window.DeviceOrientationEvent?.requestPermission) DeviceOrientationEvent.requestPermission().then(r => r === 'granted' && addEventListener('deviceorientation', onOri)).catch(() => {});
  else { addEventListener('deviceorientationabsolute', onOri); addEventListener('deviceorientation', onOri); }
};

/* ---------- decode a recording ---------- */
$('file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  await engine();
  try {
    const audio = await S.ctx.decodeAudioData(await f.arrayBuffer());
    const p = S.gg.getDefaultParameters(); p.sampleRateInp = audio.sampleRate; p.sampleRateOut = audio.sampleRate;
    const inst = S.gg.init(p), d = audio.getChannelData(0);
    let found = 0;
    for (let i = 0; i < d.length; i += 1024){ const r = feed(inst, d.slice(i, i + 1024)); if (r){ found++; await heard(r); } }
    S.gg.free(inst);
    if (!found) note('No Dead Drop transmission found in that file.');
  } catch(err){ note('Could not read that file: ' + err.message); }
  e.target.value = '';
};

/* ---------- mesh simulator ---------- */
const cv = $('sim'), g2 = cv.getContext('2d');
let nodes = [], waves = [], range = 0;
function terrain(){
  const w = cv.clientWidth, h = cv.clientHeight; range = Math.min(w, h) * 0.36;
  nodes = []; let tries = 0;
  while (nodes.length < 11 && tries++ < 4000){
    const n = {x: 24 + Math.random() * (w - 48), y: 24 + Math.random() * (h - 48), alive: true, got: 0, name: 'S' + (nodes.length + 1)};
    if (nodes.every(m => Math.hypot(m.x - n.x, m.y - n.y) > range * 0.45)) nodes.push(n);
  }
  waves = []; $('simInfo').textContent = 'Click any node to send. Watch it hop.';
}
function size(){ cv.width = cv.clientWidth * devicePixelRatio; cv.height = cv.clientHeight * devicePixelRatio; g2.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); }
const simRO = new ResizeObserver(() => { size(); if (!nodes.length) terrain(); });
simRO.observe(cv);
function simSend(from){
  nodes.forEach(n => n.got = 0);
  const t0 = performance.now(); let reached = 1;
  const go = (n, ttl, t) => {
    if (n.got && n.got <= t) return; n.got = t;
    waves.push({x: n.x, y: n.y, t});
    if (ttl === 0) return;
    nodes.forEach(m => { if (m !== n && m.alive && Math.hypot(m.x - n.x, m.y - n.y) < range) go(m, ttl - 1, t + 700 + Math.random() * 500); });
  };
  go(from, 4, t0);
  reached = nodes.filter(n => n.got).length;
  const alive = nodes.filter(n => n.alive).length;
  $('simInfo').textContent = `${from.name} sent · ${reached} of ${alive} working stations reached within 4 hops`;
}
cv.onclick = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; const n = nodes.find(n => n.alive && Math.hypot(n.x - x, n.y - y) < 18); if (n) simSend(n); };
$('simKill').onclick = () => { const live = nodes.filter(n => n.alive); if (live.length > 2){ const v = live[Math.floor(Math.random() * live.length)]; v.alive = false; $('simInfo').textContent = v.name + ' is down. Send again and the mesh routes around it.'; } };
$('simReset').onclick = terrain;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
function frameSim(now){
  const w = cv.clientWidth, h = cv.clientHeight; g2.clearRect(0, 0, w, h);
  g2.strokeStyle = 'rgba(241,236,228,.12)'; g2.lineWidth = 1;
  nodes.forEach((a, i) => nodes.slice(i + 1).forEach(b => { if (a.alive && b.alive && Math.hypot(a.x - b.x, a.y - b.y) < range){ g2.beginPath(); g2.moveTo(a.x, a.y); g2.lineTo(b.x, b.y); g2.stroke(); } }));
  waves = waves.filter(wv => now - wv.t < 1400);
  waves.forEach(wv => { const age = now - wv.t; if (age < 0) return; const r = reduce ? range * 0.3 : (age / 1400) * range; g2.strokeStyle = `rgba(255,216,74,${1 - age / 1400})`; g2.lineWidth = 2; g2.beginPath(); g2.arc(wv.x, wv.y, r, 0, Math.PI * 2); g2.stroke(); });
  nodes.forEach(n => {
    const lit = n.got && now >= n.got;
    g2.fillStyle = !n.alive ? '#4a3536' : lit ? '#ffd84a' : '#b3261e';
    g2.beginPath(); g2.arc(n.x, n.y, 9, 0, Math.PI * 2); g2.fill();
    g2.fillStyle = n.alive ? '#f1ece4' : '#7a6566'; g2.font = '13px IBM Plex Sans, sans-serif'; g2.fillText(n.alive ? n.name : n.name + ' down', n.x + 13, n.y + 4);
  });
  requestAnimationFrame(frameSim);
}
requestAnimationFrame(frameSim);

draw(); nav(); status();
window.__dd = {
  hear: t => heard(t), make: (b, ago) => frame('M', b, +$('ttl').value, ago ? (Math.floor(Date.now() / 60000) - ago).toString(36) : null),
  enc: (t, p) => encipher(t, p), dec: (c, p) => decipher(c, p), queue: () => S.queue.slice(), last: () => S.log[0],
  async loop(text){
    await engine();
    const f = await frame('M', text, +$('ttl').value);
    const wave = toF32(S.gg.encode(S.tx, f, proto(), 10));
    const p = S.gg.getDefaultParameters(); p.sampleRateInp = S.rate; p.sampleRateOut = S.rate;
    const inst = S.gg.init(p); let got = null;
    const pad = new Float32Array(wave.length + S.rate); pad.set(wave, S.rate / 2);
    for (let i = 0; i < pad.length; i += 1024){ const r = feed(inst, pad.slice(i, i + 1024)); if (r) got = r; }
    S.gg.free(inst);
    if (got) await heard(got);
    return {sent: f, got, secs: wave.length / S.rate, log: S.log[0]};
  }
};
}
