/* 채팅에서 받기: 채팅에서 알려 준 시간표와 과제를 이 저장소의 updates/에서 받아 온다.
   - 내용은 이 플래너만 열 수 있게 잠겨 있다. 여는 열쇠는 내 Firestore(state/inbox)에만 있다.
   - 받은 내용은 먼저 모두 보여 주고, '플래너에 넣기'를 누를 때만 기록에 들어간다.
   - 내가 다르게 적어 둔 것은 고르지 않는 한 그대로 둔다. 넣은 뒤에도 되돌릴 수 있다.
   넣거나 받지 않은 내역은 state/updates에 남는다. */
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = a => btoa(String.fromCharCode(...new Uint8Array(a))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un64 = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const isMap = x => !!x && typeof x === 'object' && !Array.isArray(x);
const canon = v => Array.isArray(v) ? '[' + v.map(canon) + ']' : isMap(v) ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])) + '}' : JSON.stringify(v ?? null);
const blank = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isMap(v) && !Object.keys(v).length);
const copyOf = v => JSON.parse(JSON.stringify(v));
const get = (o, path) => path.reduce((x, k) => x?.[k], o);

/* ---------- 열쇠와 잠금 ---------- */
const kidOf = async raw => [...new Uint8Array(await crypto.subtle.digest('SHA-256', raw))].slice(0, 6).map(x => x.toString(16).padStart(2, '0')).join('');
export async function makeKeys() {
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']), raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { v: 1, kid: await kidOf(raw), pub: b64(raw), key: b64(await crypto.subtle.exportKey('pkcs8', pair.privateKey)), at: Date.now() }
}
export const shareText = k => 'planner-key-1.' + k.pub + '.' + k.kid;
const secret = async (mine, theirs, salt, info) => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) },
  await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine, 256), 'HKDF', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
/* 잠그기는 채팅 쪽 도구가 쓴다. 공개된 절반만 있으면 잠글 수 있고, 여는 것은 나머지 절반이 있어야 한다. */
export async function lock(text, share, id) {
  const [tag, pub, kid] = String(share).trim().split('.'), raw = un64(pub);
  if (tag !== 'planner-key-1' || raw.length !== 65 || await kidOf(raw) !== kid) throw Error('열쇠 글이 잘렸거나 맞지 않아요.');
  const me = await crypto.subtle.generateKey(EC, true, ['deriveBits']), salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), info = 'planner-update-1|' + id + '|' + kid;
  const key = await secret(me.privateKey, await crypto.subtle.importKey('raw', raw, EC, false, []), salt, info);
  let body = enc.encode(text); const pad = new Uint8Array(Math.ceil((body.length + 1) / 2048) * 2048).fill(32); pad.set(body); /* 길이로 내용을 짐작하지 못하게 채운다 */
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(info) }, key, pad);
  return { v: 1, id, kid, epk: b64(await crypto.subtle.exportKey('raw', me.publicKey)), salt: b64(salt), iv: b64(iv), ct: b64Long(ct) }
}
const b64Long = buf => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
export async function unlock(box, keys, id) {
  if (box?.v !== 1 || box.id !== id || box.kid !== keys.kid) throw Error('not ours');
  const info = 'planner-update-1|' + id + '|' + keys.kid, mine = await crypto.subtle.importKey('pkcs8', un64(keys.key), EC, false, ['deriveBits']);
  const key = await secret(mine, await crypto.subtle.importKey('raw', un64(box.epk), EC, false, []), un64(box.salt), info);
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(box.iv), additionalData: enc.encode(info) }, key, un64(box.ct)))
}

/* ---------- 내용 확인과 비교 ---------- */
const OPEN = ['courses', 'sessions', 'tasks', 'goals', 'timetables', 'daytypes', 'days', 'exams', 'study'];
export const PACK_ID = /^[a-z0-9][a-z0-9-]{3,39}$/;
export function readPack(text, id) {
  const j = JSON.parse(text), fine = v => v === null || ['string', 'boolean'].includes(typeof v) || (typeof v === 'number' && Number.isFinite(v)) || (Array.isArray(v) ? v.every(x => !Array.isArray(x) && fine(x)) : isMap(v) && Object.entries(v).every(([k, x]) => k && !/^__/.test(k) && fine(x)));
  if (j?.planner === 1 && j.id === id && j.tips !== undefined) { if (j.docs !== undefined || typeof j.title !== 'string' || !globalThis.TIPS?.valid(j.tips)) throw Error('bad tips'); return { id, title: j.title, tips: j.tips } } /* 추천 묶음은 기록을 바꾸는 docs를 함께 담을 수 없다 */
  if (j?.planner !== 1 || j.id !== id || typeof j.title !== 'string' || !Array.isArray(j.docs) || !j.docs.length || j.docs.length > 500) throw Error('bad pack');
  const seen = new Set;
  for (const x of j.docs) { const [c, d, z] = String(x?.p).split('/');
    if (!OPEN.includes(c) || z !== undefined || !/^[\w가-힣-]{1,80}$/.test(d || '') || /^__/.test(d) || seen.has(x.p) || !isMap(x.d) || blank(x.d) || !fine(x.d) || (x.w !== undefined && (!isMap(x.w) || !fine(x.w)))) throw Error('bad doc');
    if ((c === 'days' || c === 'study') && !/^\d{4}-\d\d-\d\d$/.test(d)) throw Error('bad date'); seen.add(x.p) }
  return j
}
/* w(보낼 때 알고 있던 값)와 지금 값이 같거나 지금 칸이 비어 있을 때만 바로 바꿀 수 있는 것으로 본다. */
export function compare(d, cur, w, path = [], out = { go: [], clash: [] }) {
  for (const k in d) { const v = d[k], c = cur?.[k], p = [...path, k];
    if (isMap(v) && isMap(c)) compare(v, c, isMap(w?.[k]) ? w[k] : undefined, p, out);
    else if (canon(v) === canon(c) || (blank(c) && (blank(v) || v === false || v === 0))) continue;
    else if (blank(c) || (isMap(w) && k in w && canon(w[k]) === canon(c))) out.go.push([p, c, v]);
    else out.clash.push([p, c, v]) }
  return out
}

export function start({ tips, S, put, together, remove, E, toast, periods, ready }) {
  const NAMES = { courses: '강좌', sessions: '인강', tasks: '과제', goals: '목표', timetables: '시간표', daytypes: '날짜 유형', days: '날짜', exams: '시험', study: '공부 기록' };
  const FIELD = { title: '제목', name: '이름', short: '짧은 이름', teacher: '선생님', mode: '방식', total: '총 회차', days: '요일', start: '시작', end: '끝', from: '시작하는 날', to: '끝나는 날', per: '하루 회차', note: '메모', order: '순서', course: '강좌', n: '회차', topic: '내용', date: '날짜', shift: '날짜 고정', seen: '들음', hw: '숙제', hwp: '숙제 진행', hwd: '숙제 완료', hwdue: '숙제 마감', kind: '종류', subject: '과목', due: '마감', on: '하는 날', time: '시각', p: '진행', done: '완료', doneAt: '끝낸 날', steps: '단계', target: '목표', unit: '단위', step: '한 번에', now: '지금까지', log: '기록', more: '다른 기간', add: '함께 보기', hol: '공휴일에도 보기', place: '장소', color: '색', periods: '교시', cells: '칸', cut: '빼는 시각', blocks: '일정', type: '날짜 유형', tt: '시간표', off: '학교 수업 없음', month: '월', main: '목표 시험', scores: '성적', list: '공부한 시간', plans: '할 일', track: '구분', part: '시험 구분' };
  const DAY = '일월화수목금토', WORD = { mid: '중간고사', final: '기말고사', naesin: '내신 대비', etc: '그 밖', school: '학교', todo: '할 일', csat: '수능', mock: '모의고사', live: '라이브', video: '녹화', keep: '그대로', replace: '모두 바꾸기' };
  const span = x => [x.s ?? x.from ?? '', x.e ?? x.to ?? ''].filter(Boolean).join('–');
  const say = (v, key, c) => v === true ? '예' : v === false ? '아니요' : blank(v) ? '비어 있음'
    : key === 'days' && Array.isArray(v) ? v.map(i => DAY[+i] ?? i).join('·') : key === 'type' ? S.daytypes[v]?.name || String(v) : key === 'tt' ? S.timetables[v]?.name || String(v) : key === 'course' ? S.courses[v]?.name || String(v)
    : key === 'cells' && v === '-' ? '빼기' : key === 'track' && v === 'csat' ? '수능 대비' : ['kind', 'mode', 'track', 'part'].includes(key) && WORD[v] ? WORD[v]
    : key === 'mode' && v === 'cut' ? '정한 시각부터 빼기' : key === 'p' || key === 'hwp' ? v + '%'
    : Array.isArray(v) ? v.map(x => isMap(x) ? [span(x), x.l ?? x.t ?? x.sub ?? '', x.m !== undefined ? x.m + '분' : '', x.d === true ? '(완료)' : ''].filter(Boolean).join(' ') : String(x)).join(', ')
    : isMap(v) ? Object.entries(v).map(([k, x]) => k + ' ' + say(x)).join(', ') : String(v);
  function where(path, p, d) {
    const [c, id] = p.split('/'), k = path[0];
    if (k === 'plans' && path[1]) { const m = path[1].match(/^(\d)-(\d+)$/), l = m && (d.periods || S.timetables[id]?.periods || [])[m[2]]?.l; return (m ? DAY[m[1]] + ' ' + (l || '') : path[1]) + (path[2] === 'd' ? ' 다 함' : ' 할 일') }
    if (k === 'cells' && path[1]) { const [a, b] = path[1].split('-');
      if (c === 'timetables') { const l = (d.periods || S.timetables[id]?.periods || [])[b]?.l; return DAY[a] + ' ' + (l || +b + 1 + '번째 칸') }
      return periods(id)[a]?.l || +a + 1 + '번째 칸' }
    return (FIELD[k] || k) + (path.length > 1 ? ' ' + path.slice(1).join(' ') : '')
  }
  const named = (p, d = {}) => { const [c, id] = p.split('/'), x = { ...S[c][id], ...d }; const day = s => { const [y, m, n] = s.split('-').map(Number); return m + '월 ' + n + '일 ' + DAY[new Date(y, m - 1, n).getDay()] };
    return c === 'sessions' ? (S.courses[x.course]?.short || S.courses[x.course]?.name || x.course || id) + ' ' + (x.n ?? '') + '회' : c === 'days' || c === 'study' ? day(id) : x.title || x.name || id };
  /* 새로 들어가는 문서의 모든 칸을 [길, 값]으로 편다 */
  const leaves = (d, path = []) => Object.entries(d).flatMap(([k, v]) => isMap(v) && !blank(v) ? leaves(v, [...path, k]) : [[[...path, k], v]]);

  const box = document.createElement('dialog'); box.id = 'upDlg'; box.setAttribute('aria-labelledby', 'upTitle'); document.body.append(box);
  box.addEventListener('click', e => { if (e.target === box) box.close() });
  const today = () => { const d = new Date; return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') };
  let waiting = [], broken = 0, foreign = 0, checking = null, lastCheck = 0, snooze = false, offline = false;
  const keys = () => S.state.inbox?.key && S.state.inbox?.pub ? S.state.inbox : null, log = () => S.state.updates?.log || {};
  const pending = () => waiting.filter(x => x.docs && !log()[x.id]);

  function sheet(title, html) {
    box.innerHTML = '<div class="upBox"><div class="upHead"><h2 id="upTitle" tabindex="-1">' + title + '</h2><button type="button" class="upLow" data-u="close">닫기</button></div>' + html + '</div>';
    if (!box.open) box.showModal(); box.scrollTop = 0; box.querySelector('h2').focus({ preventScroll: true })
  }
  const copy = async (text, b) => { let ok = false; try { await navigator.clipboard.writeText(text); ok = true } catch { const t = document.createElement('textarea'); t.value = text; box.append(t); t.select(); try { ok = document.execCommand('copy') } catch { } t.remove() } b.textContent = ok ? '복사했어요. 채팅에 붙여 넣어 주세요' : '아래 글을 직접 복사해 주세요'; return ok };

  /* ---------- 받아 오기: 이 사이트의 updates/ 폴더에서만 읽는다 ---------- */
  const grab = async path => { const r = await fetch(new URL('updates/' + path, document.baseURI), { cache: 'no-store', redirect: 'error', credentials: 'omit' }); if (r.status === 404) return null; if (!r.ok) throw Error('net'); const t = await r.text(); if (t.length > 3e6) throw Error('big'); return t };
  function check(force) {
    if (!keys() || !ready()) return Promise.resolve();
    if (checking) return checking; if (!force && Date.now() - lastCheck < 6e4) return Promise.resolve();
    return checking = (async () => {
      try {
        const raw = await grab('index.json'), out = []; offline = false; let bad = 0, other = 0;
        let l = []; if (raw !== null) { try { l = JSON.parse(raw).packs; if (!Array.isArray(l)) throw 0 } catch { l = []; bad++ } }
        for (const x of l.slice(-60)) { const id = x?.id; if (typeof id !== 'string' || !PACK_ID.test(id)) { bad++; continue }
          if (x.tips !== undefined && !(x.tips >= today())) continue; /* 지난 날의 추천은 받지 않는다 */
          const was = log()[id]; if (was && was.st !== 'no') continue;
          const old = waiting.find(y => y.id === id); if (old) { out.push(old); continue }
          let t; try { t = await grab(id + '.json') } catch (e) { if (e.message === 'big') { bad++; continue } throw e }
          try { const b = JSON.parse(t); if (b.kid !== keys().kid) { other++; continue } out.push(readPack(await unlock(b, keys(), id), id)) } catch { bad++ } }
        waiting = out; broken = bad; foreign = other; lastCheck = Date.now(); tips?.(out.filter(x => x.tips))
      } catch { offline = true } finally { checking = null }
      notice(); if (box.open && box.querySelector('[data-home]')) home()
    })()
  }
  function notice() {
    let n = document.getElementById('upNote'); const l = pending().length;
    document.querySelectorAll('[data-a=inbox]').forEach(b => b.dataset.n = l || '');
    if ((!l && !broken) || snooze || box.open) { n?.remove(); return }
    if (!n) { n = document.createElement('div'); n.id = 'upNote'; n.setAttribute('role', 'status'); document.body.append(n) }
    n.innerHTML = '<span>' + (l ? '채팅에서 보낸 바뀐 내용이 ' + l + '개 있어요.' : '받은 내용 중 열 수 없는 것이 있어서 넣지 않았어요.') + '</span>' + (l ? '<button type="button" data-u="later">나중에</button><button type="button" class="p" data-u="see">보기</button>' : '<button type="button" data-u="later">닫기</button>')
  }
  document.addEventListener('click', e => { const b = e.target.closest('#upNote [data-u],#upDlg [data-u]'); if (!b) return; const u = b.dataset.u;
    if (u === 'close') box.close(); else if (u === 'later') { snooze = true; box.open ? box.close() : notice() } else if (u === 'see') { const x = pending()[0]; x ? review(x) : home() }
    else if (u === 'open') { const x = waiting.find(y => y.id === b.dataset.i); if (x) review(x) } else if (u === 'home') home(); else if (u === 'on') turnOn(b); else if (u === 'key') copy(shareText(keys()), b);
    else if (u === 'again') { b.disabled = true; b.textContent = '확인하는 중'; check(true).then(home) } else if (u === 'undo') { if (b.dataset.sure) undo(b.dataset.i); else { b.dataset.sure = 1; b.textContent = '한 번 더 누르면 되돌려요' } } });
  /* 창이 떠 있는 동안 뒤 화면을 다시 그리면, 크롬이 닫은 뒤에도 뒤 화면을 막아 둘 때가 있어 한 번 풀어 준다. */
  const wake = () => { const w = document.getElementById('wrap'), f = document.activeElement; if (!w || w.inert) return; w.inert = true; w.getBoundingClientRect(); w.inert = false; if (f !== document.body && f?.isConnected && document.activeElement !== f) f.focus({ preventScroll: true }) };
  box.addEventListener('close', () => { box.innerHTML = ''; notice(); wake() });

  /* ---------- 첫 화면: 켜기, 열쇠, 받은 내역 ---------- */
  const when = t => { const d = new Date(t); return d.getMonth() + 1 + '월 ' + d.getDate() + '일 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') };
  const ST = { in: '넣음', no: '받지 않음', undone: '되돌림' };
  function home() {
    if (!ready()) return toast('아직 불러오는 중이에요. 잠시 뒤에 다시 눌러 주세요.');
    const k = keys(), l = pending(), h = Object.entries(log()).sort((a, b) => b[1].at - a[1].at);
    if (!k) return sheet('채팅에서 받기', '<div data-home></div><p class="upSoft">채팅에서 알려 준 시간표와 과제를 여기로 받아요. 바뀔 내용을 먼저 보여 드리고, 누를 때만 기록에 들어가요.</p><p class="upSoft">켜면 이 플래너만 열 수 있는 열쇠를 만들어 내 저장소에 넣어 둬요. 그다음 나오는 글을 한 번만 채팅에 붙여 넣어 주세요.</p><button type="button" class="upGo" data-u="on">켜기</button>');
    sheet('채팅에서 받기', '<div data-home></div>' + (l.length ? '<h3>새로 온 것</h3>' + l.map(x => `<button type="button" class="upRow" data-u="open" data-i="${E(x.id)}"><b>${E(x.title)}</b><span>${x.docs.length}개 항목 살펴보기</span></button>`).join('') : '<p class="upSoft">' + (offline ? '지금은 새 내용을 확인할 수 없어요. 인터넷 연결을 확인해 주세요.' : '새로 온 내용이 없어요.') + '</p>') +
      (broken ? '<p class="upTip">열 수 없는 내용이 ' + broken + '개 있어서 넣지 않았어요. 채팅에 알려 주면 다시 보낼 수 있어요.</p>' : '') + (foreign ? '<p class="upTip">다른 열쇠로 잠긴 내용이 ' + foreign + '개 있어요. 아래 글을 채팅에 다시 보내 주세요.</p>' : '') +
      '<button type="button" class="upGo second" data-u="again">지금 확인하기</button>' +
      (h.length ? '<h3>받은 내역</h3>' + h.map(([id, x]) => `<details class="upLog"><summary><b>${E(x.title)}</b><span>${when(x.at)} · ${ST[x.st] || ''}</span></summary>${x.text ? '<pre>' + E(x.text) + '</pre>' : ''}${x.st === 'in' && x.undo ? `<button type="button" class="upLow" data-u="undo" data-i="${E(id)}">되돌리기</button>` : ''}${x.st === 'no' && waiting.some(y => y.id === id && y.docs) ? `<button type="button" class="upLow" data-u="open" data-i="${E(id)}">다시 보기</button>` : ''}</details>`).join('') : '') +
      `<h3>채팅에 보내는 글</h3><p class="upSoft">한 번만 채팅에 붙여 넣으면 돼요. 이 글로는 잠그기만 할 수 있고 내 기록을 열 수는 없어요.</p><code class="upKey">${E(shareText(k))}</code><button type="button" class="upGo second" data-u="key">복사하기</button>`)
  }
  async function turnOn(b) {
    if (!navigator.onLine) return toast('인터넷에 연결된 뒤에 켜 주세요.'); /* 다른 기기에서 만든 열쇠를 덮어쓰지 않게 */
    b.disabled = true;
    try { if (!keys()) { const k = await makeKeys(); if (!keys() && !put('state/inbox', k, true)) return box.close() } home(); check(true) }
    catch { b.disabled = false; b.textContent = '다시 켜기'; toast('이 브라우저에서는 열쇠를 만들 수 없어요. 브라우저를 업데이트해 주세요.') }
  }

  /* ---------- 살펴보고 넣기 ---------- */
  function work(pack) {
    const add = [], mod = [], clash = [], gone = []; let same = 0;
    for (const x of pack.docs) { const [c, id] = x.p.split('/'), cur = S[c][id];
      if (!cur) { (x.w ? gone : add).push(x); continue }
      const r = compare(x.d, cur, x.w); if (r.go.length) mod.push({ x, l: r.go }); if (r.clash.length) clash.push({ x, l: r.clash }); if (!r.go.length && !r.clash.length) same++ }
    return { add, mod, clash, gone, same, print: canon([add.map(x => x.p), mod.map(m => [m.x.p, m.l]), clash.map(m => [m.x.p, m.l]), gone.map(x => x.p)]) }
  }
  const kindOf = p => '<i>' + NAMES[p.split('/')[0]] + '</i>';
  /* 비어 있던 묶음을 채울 때는 묶음 안의 칸을 하나씩 보여 준다 */
  const each = l => l.flatMap(([p, a, b]) => isMap(b) && blank(a) ? leaves(b).filter(([, v]) => !blank(v) && v !== false).map(([q, v]) => [[...p, ...q], undefined, v]) : [[p, a, b]]);
  const diffs = m => each(m.l).map(([p, a, b]) => `<span class="upLine"><em>${E(where(p, m.x.p, m.x.d))}</em> <s>${E(say(a, p[0]))}</s> → <b>${E(say(b, p[0]))}</b></span>`).join('');
  const fresh = x => { const g = {}; leaves(x.d).forEach(([p, v]) => { if (blank(v) || v === false) return; const cell = (p[0] === 'cells' || p[0] === 'plans') && p[1]; (g[cell ? p[0] : p.join(' ')] ??= []).push(cell ? where(p, x.p, x.d) + ' ' + say(v, 'cells') : say(v, p[0])) }); return Object.entries(g).map(([k, l]) => `<span class="upLine"><em>${E(FIELD[k] || k.split(' ').map((q, i) => i ? q : FIELD[q] || q).join(' '))}</em> <b>${E(l.join(', '))}</b></span>`).join('') };
  function review(pack, moved) {
    if (!ready()) return; const w = work(pack), done = log()[pack.id];
    if (done && done.st !== 'no') return sheet('이미 처리한 내용이에요', '<p class="upSoft">' + E(pack.title) + '은(는) ' + when(done.at) + '에 다른 화면에서 처리했어요.</p><button type="button" class="upGo" data-u="home">받은 내역 보기</button>');
    const some = w.add.length + w.mod.length + w.clash.length;
    sheet('바뀔 내용', `<p class="upName">${E(pack.title)}</p>${moved ? '<p class="upTip">그 사이 기록이 바뀌어서 다시 보여 드려요. 한 번 더 확인해 주세요.</p>' : ''}
      ${w.add.length ? '<h3>새로 넣기 ' + w.add.length + '개</h3>' + w.add.map(x => `<div class="upItem">${kindOf(x.p)}<b>${E(named(x.p, x.d))}</b>${fresh(x)}</div>`).join('') : ''}
      ${w.mod.length ? '<h3>바꾸기 ' + w.mod.length + '개</h3>' + w.mod.map(m => `<div class="upItem">${kindOf(m.x.p)}<b>${E(named(m.x.p))}</b>${diffs(m)}</div>`).join('') : ''}
      ${w.clash.length ? '<h3>내가 다르게 적어 둔 것 ' + w.clash.length + '개</h3><p class="upSoft">고르지 않으면 지금 내용을 그대로 둬요.</p>' + w.clash.map((m, i) => `<label class="upItem upPick"><input type="checkbox" data-c="${i}"><span>${kindOf(m.x.p)}<b>${E(named(m.x.p))}</b>${diffs(m)}</span></label>`).join('') : ''}
      ${w.gone.length ? '<p class="upTip">지금 플래너에 없는 ' + w.gone.length + '개는 건너뛰어요: ' + E(w.gone.map(x => named(x.p, x.d)).join(', ')) + '</p>' : ''}${w.same ? '<p class="upSoft">이미 같은 내용 ' + w.same + '개는 그대로 둬요.</p>' : ''}
      ${some ? '' : '<p class="upSoft">이미 모두 들어 있어서 바꿀 것이 없어요.</p>'}
      <div class="upFoot"><button type="button" class="upGo" id="upDo">${some ? '플래너에 넣기' : '확인'}</button><div><button type="button" class="upLow" data-u="later">나중에</button><button type="button" class="upLow" id="upNo">받지 않기</button></div></div>`);
    box.querySelector('#upNo').onclick = () => { if (record(pack, 'no', '', '')) { box.close(); toast('받지 않았어요. 받은 내역에서 다시 볼 수 있어요.') } };
    box.querySelector('#upDo').onclick = () => { if (!ready()) return; const d = log()[pack.id]; if (d && d.st !== 'no') return review(pack);
      if (work(pack).print !== w.print) return review(pack, true); apply(pack, w, [...box.querySelectorAll('[data-c]:checked')].map(e => w.clash[+e.dataset.c])) }
  }
  /* 내역 문서가 너무 커지지 않게, 자세한 글은 최근 30개, 되돌리기는 최근 10개까지만 둔다 */
  function record(pack, st, text, undo) {
    const old = Object.entries(log()).filter(([id]) => id !== pack.id).sort((a, b) => b[1].at - a[1].at), next = {};
    old.slice(0, 200).forEach(([id, x], i) => next[id] = { ...x, text: i < 29 ? x.text || '' : '', undo: i < 9 ? x.undo || '' : '' });
    next[pack.id] = { st, at: Date.now(), title: pack.title, text: text.slice(0, 6000), undo: undo.length < 60000 ? undo : '' };
    return put('state/updates', { log: next }, true)
  }
  function apply(pack, w, chosen) {
    const back = [], say1 = [], by = {}, nest = l => { const o = {}; l.forEach(([p, , v]) => { let t = o; p.slice(0, -1).forEach(k => t = t[k] ??= {}); t[p[p.length - 1]] = v }); return o };
    [...w.mod, ...chosen].forEach(m => (by[m.x.p] ??= { x: m.x, l: [] }).l.push(...m.l));
    const ok = together(() => {
      for (const x of w.add) { back.push({ p: x.p, n: x.d }); say1.push(NAMES[x.p.split('/')[0]] + ' ' + named(x.p, x.d) + ': 새로 넣음'); if (!put(x.p, copyOf(x.d), true)) return false }
      for (const p in by) { const m = by[p]; say1.push(NAMES[p.split('/')[0]] + ' ' + named(p) + ': ' + each(m.l).map(([q, a, b]) => where(q, p, m.x.d) + ' ' + say(a, q[0]) + ' → ' + say(b, q[0])).join(', ')); back.push({ p, l: m.l.map(([q, a, b]) => ({ k: q, a: a === undefined ? null : a, h: a !== undefined, b })) }); if (!put(p, nest(copyOf(m.l.map(([q, a, b]) => [q, null, b]))), false)) return false }
      return record(pack, 'in', say1.join('\n') || '바뀐 것 없음', JSON.stringify(back))
    });
    if (!ok) return toast('넣지 못했어요. 잠시 뒤에 다시 해 주세요.');
    const left = pending().length;
    sheet('플래너에 넣었어요', `<p class="upSoft">${w.add.length + Object.keys(by).length}개를 넣거나 바꿨어요.${w.clash.length > chosen.length ? ' 내가 적어 둔 ' + (w.clash.length - chosen.length) + '개는 그대로 두었어요.' : ''}</p>${left ? '<button type="button" class="upGo" data-u="see">다음 내용 보기 (' + left + '개)</button>' : '<button type="button" class="upGo" data-u="close">플래너 보기</button>'}<button type="button" class="upLow" data-u="undo" data-i="${E(pack.id)}">방금 넣은 것 되돌리기</button>`)
  }
  /* 넣은 뒤에 내가 다시 고친 칸은 되돌리지 않는다 */
  function undo(id) {
    const x = log()[id]; if (!x || x.st !== 'in' || !x.undo || !ready()) return home(); let n = 0, kept = 0;
    together(() => {
      for (const u of JSON.parse(x.undo)) { const [c, d] = u.p.split('/'), cur = S[c][d]; if (!cur) { if (u.l) kept++; continue }
        if (u.n) { if (canon(cur) === canon(u.n)) { remove([u.p]); n++ } else kept++; continue }
        const next = copyOf(cur); let moved = 0;
        for (const { k, a, h, b } of u.l) { if (canon(get(cur, k)) !== canon(b)) { kept++; continue } let t = next; k.slice(0, -1).forEach(q => t = t[q]); if (h) t[k[k.length - 1]] = a; else delete t[k[k.length - 1]]; moved++ }
        if (moved) { put(u.p, next, true); n++ } }
      record({ id, title: x.title }, 'undone', x.text || '', '')
    });
    sheet('되돌렸어요', `<p class="upSoft">${n}개를 넣기 전으로 돌렸어요.${kept ? ' 넣은 뒤에 직접 고친 ' + kept + '곳은 그대로 두었어요.' : ''}</p><button type="button" class="upGo" data-u="home">받은 내역 보기</button>`)
  }

  /* 화면을 보고 있는 동안에는 1분 반마다 새로 온 것이 있는지 본다 */
  setInterval(() => { if (!document.hidden && navigator.onLine) check() }, 9e4);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check() }); addEventListener('online', () => check(true));
  const t = setInterval(() => { if (ready()) { clearInterval(t); check(true) } }, 400);
  return { home, notice }
}
