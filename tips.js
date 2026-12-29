/* 추천과 빈 시간. 화면 없이 계산과 저장만 한다.
   - 채팅에서 보낸 추천은 updates.js가 열어서 feed로 넘긴다. 받은 추천은 보여 주기만 하고 기록에는 넣지 않는다.
   - 기록에 들어가는 것은 사용자가 눌렀을 때 부르는 take와 place뿐이다. 이미 적어 둔 계획은 절대 덮어쓰지 않는다.
   저장하는 곳: days/<날짜>.plans = {'14:00': {t:할 일, d:다 함, e:'15:30', ref:'h.<강좌>.<회차>#<순서>'}}
     e    시간표에 칸이 없는 빈 시간에 넣은 계획의 끝 시각. 시간표 칸에 넣은 계획에는 비워 둔다.
     ref  이어진 숙제나 과제. 'h.<강좌>.<회차>' | 'h.<강좌>.<회차>#<세부 순서>' | 't.<과제>' | 't.<과제>#<세부 순서>'
   받거나 거절한 추천은 state/tips.log = {<추천 id>: {st:'in'|'no'|'', at, date, start}} 에 남는다. */
(g => {
  const isTime = t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t || ''), isDate = s => /^\d{4}-\d\d-\d\d$/.test(s || '');
  const min = t => +t.slice(0, 2) * 60 + +t.slice(3), clock = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const REF = /^(?:h\.[^.#]+\.\d+|t\.[^.#]+)(?:#\d{1,3})?$/;
  const text = v => String(v ?? '').trim();
  function make({ S, put, together, slots, item, now, live, changed }) {
    let feedList = [];
    const log = () => S.state?.tips?.log || {};
    const refOf = ref => { if (!REF.test(ref || '')) return null; const [k, n] = ref.split('#'), i = item(k); if (!i) return null;
      if (n === undefined) return { k, n: null, title: i.title, done: !!i.done };
      const s = i.steps[+n]; return s ? { k, n: +n, title: s.t, done: !!i.done || !!s.d } : i.steps.length || +n ? null : { k, n: null, title: i.title, done: !!i.done } };
    /* 그 시각에 넣을 수 있는지. 빈 글자면 넣을 수 있다. */
    function room(date, start, end = '') {
      if (!isDate(date) || !isTime(start)) return 'bad';
      const list = slots(date), here = list.filter(x => x.start === start), t = now(), over = z => date < t.date || (date === t.date && z <= t.min);
      if (text(S.days[date]?.plans?.[start]?.t).replace(/^-$/, '')) return 'plan';
      if (here.length) { if (here.some(x => x.k !== 'self')) return 'busy'; if (here.some(x => x.p)) return 'plan'; return over(isTime(here[0].end) ? min(here[0].end) : 1440) ? 'past' : '' }
      if (!isTime(end) || min(end) <= min(start)) return 'end';
      if (over(min(end))) return 'past';
      const a = min(start), z = min(end), hit = list.filter(x => x.a < z && x.z > a);
      return hit.some(x => x.k !== 'self' || !x.p) ? 'busy' : hit.length ? 'plan' : ''
    }
    /* 넣을 수 있는 곳: 계획이 없는 자습 칸(slot:true)과 아무 일정도 없는 시간 */
    function gaps(date, { from = '07:00', to = '23:59', least = 30 } = {}) {
      if (!isDate(date)) return []; const t = now(), list = slots(date).slice().sort((a, b) => a.a - b.a), out = [];
      if (date < t.date) return [];
      const lo = Math.max(min(from), date === t.date ? Math.ceil(t.min / 10) * 10 : 0), hi = min(to); let at = lo;
      const free = z => { if (z - at >= least) out.push({ start: clock(at), end: clock(z), slot: false }) };
      for (const x of list) { if (x.a > at) free(Math.min(x.a, hi)); at = Math.max(at, x.z) }
      free(hi);
      for (const x of list) if (x.k === 'self' && !x.p && !room(date, x.start)) out.push({ start: x.start, end: x.end, slot: true });
      return out.sort((a, b) => a.start.localeCompare(b.start))
    }
    /* 계획 하나를 넣는다. 자리가 없으면 넣지 않고 이유를 돌려준다. */
    function place(date, start, end, { t, ref = '', d = false } = {}) {
      const what = text(t).slice(0, 200); if (!what || what === '-') return 'bad'; const no = room(date, start, end); if (no) return no;
      const slot = slots(date).some(x => x.start === start);
      return put('days/' + date, { plans: { [start]: { t: what, d: !!d, e: slot ? '' : end, ref: REF.test(ref) ? ref : '' } } }) ? '' : 'wait'
    }
    const clear = (date, start) => !!S.days[date]?.plans?.[start] && put('days/' + date, { plans: { [start]: { t: '', d: false, e: '', ref: '' } } });
    /* 다른 시각으로 옮긴다. 옮길 자리가 없으면 원래대로 둔다. */
    function move(date, start, toDate, toStart, toEnd) {
      const old = S.days[date]?.plans?.[start]; if (!text(old?.t) || text(old.t) === '-') return 'bad';
      return together(() => { clear(date, start); const no = place(toDate, toStart, toEnd, old); if (no) put('days/' + date, { plans: { [start]: { t: old.t, d: !!old.d, e: old.e || '', ref: old.ref || '' } } }); return no })
    }
    /* 그 날의 추천. 끝낸 것, 없어진 것, 이미 오늘 계획에 넣은 것, 받거나 거절한 것은 빠진다.
       state 'ok'는 정해진 시각에 바로 넣을 수 있고, 'pick'은 시각을 골라야 한다(why: 까닭). */
    function list(date) {
      if (date < now().date) return []; const mine = Object.values(S.days[date]?.plans || {}).filter(x => text(x?.t)), used = new Set(mine.map(x => x.ref).filter(Boolean)), said = new Set(mine.map(x => text(x.t))), l = log(), hold = [];
      return feedList.filter(x => x.date === date && !l[x.id]?.st && !said.has(x.t)).flatMap(x => {
        const r = x.ref ? refOf(x.ref) : null; if (x.ref && (!r || r.done || used.has(x.ref))) return [];
        let why = x.start ? room(date, x.start, x.end) : 'none', end = x.end;
        const slot = x.start && slots(date).find(y => y.start === x.start); if (slot) end = slot.end;
        if (!why && isTime(end)) { const a = min(x.start), z = min(end); if (hold.some(([p, q]) => a < q && z > p)) why = 'plan'; else hold.push([a, z]) }
        return [{ id: x.id, date, start: x.start, end, t: x.t, note: x.note, m: x.m, ref: x.ref, slot: !!slot, state: why ? 'pick' : 'ok', why }]
      })
    }
    /* 누르지 않았는데 불리는 일을 막는다 */
    const pressed = () => !live() || navigator.userActivation?.isActive !== false;
    const mark = (id, st, date, start = '') => put('state/tips', { log: { ...trim(), [id]: { st, at: Date.now(), date, start } } });
    const trim = () => { const l = log(), old = Object.keys(l); return old.length < 400 ? {} : Object.fromEntries(old.sort((a, b) => l[a].at - l[b].at).slice(0, 200).filter(k => l[k].st).map(k => [k, { st: 'no', at: 0, date: '', start: '' }])) };
    /* 추천을 넣는다. want: ['id', …] 또는 시각을 고른 [{id, start, end}, …]. 돌려주는 값: {ok:[id], no:[{id, why}]} */
    function take(date, want) {
      const res = { ok: [], no: [] }; if (!pressed()) return { ok: [], no: want.map(x => ({ id: x.id || x, why: 'press' })) };
      together(() => { for (const w of want) { const id = w.id || w, x = list(date).find(y => y.id === id);
        const start = w.start || x?.start, why = !x ? 'gone' : place(date, start, w.end || (w.start ? '' : x.end), x); if (why) res.no.push({ id, why }); else { mark(id, 'in', date, start); res.ok.push(id) } } });
      return res
    }
    const refuse = (date, ids) => pressed() && together(() => ids.filter(id => feedList.some(x => x.id === id)).map(id => mark(id, 'no', date)).every(Boolean));
    /* 방금 넣거나 거절한 추천을 되돌린다. 넣은 뒤에 고친 계획은 그대로 둔다. */
    function back(ids) { return pressed() && together(() => ids.filter(id => { const l = log()[id], x = feedList.find(y => y.id === id); if (!l?.st || !x) return false;
      if (l.st === 'in') { const p = S.days[l.date]?.plans?.[l.start]; if (p && (text(p.t) !== x.t || p.d)) return false; if (p) clear(l.date, l.start) } return mark(id, '', l.date) })) }
    /* packs: 오래된 것부터 [{id, tips:[…]}]. 같은 날짜는 가장 나중에 온 묶음만 쓴다. */
    function feed(packs) {
      const by = {}; for (const p of packs) { const days = {}; p.tips.forEach((x, i) => (days[x.date] ??= []).push({ id: p.id + '_' + i, date: x.date, start: x.start || '', end: x.end || '', t: text(x.t), note: text(x.note), m: +x.m || 0, ref: x.ref || '' })); Object.assign(by, days) }
      const next = Object.values(by).flat(), same = JSON.stringify(next) === JSON.stringify(feedList); feedList = next; if (!same) changed()
    }
    return { feed, list, take, refuse, back, room, gaps, place, clear, move, refOf }
  }
  /* 받은 추천이 정해진 모양인지 확인한다. 추천은 계획 글과 시각만 담을 수 있다. */
  function valid(l) {
    const s = (v, n) => v === undefined || (typeof v === 'string' && v.length <= n && !/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(v)), keys = ['date', 'start', 'end', 't', 'note', 'm', 'ref'];
    return Array.isArray(l) && l.length > 0 && l.length <= 60 && l.every(x => x && typeof x === 'object' && Object.keys(x).every(k => keys.includes(k)) && isDate(x.date) && s(x.t, 120) && text(x.t) && text(x.t) !== '-' && s(x.note, 160)
      && (!x.start || isTime(x.start)) && (!x.end || (isTime(x.end) && !!x.start && min(x.end) > min(x.start))) && (x.m === undefined || (Number.isInteger(x.m) && x.m > 0 && x.m <= 600)) && (!x.ref || REF.test(x.ref)))
  }
  g.TIPS = { make, valid }
})(globalThis);
