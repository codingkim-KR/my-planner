/* 시간표 칸과 과제를 읽는 규칙. 화면은 여기서 나온 값으로만 종류, 차시, 할 일을 구분한다.
   색이나 순서로 짐작하지 않는다. 저장하지 않고 계산만 한다. 아래 칸은 모두 없어도 된다.
     days/<날짜>.plans        {'<시작 HH:MM>': {t:할 일, d:다 함}}  그 날 그 시각 칸에 할 일
                              e(끝 시각)와 ref(이어진 숙제)는 tips.js 맨 위에 적어 두었다
     timetables/<id>.plans    {'<요일0-6>-<교시번호>': 할 일}         매주 되풀이하는 할 일
     timetables/<id>.periods[].k  칸의 종류를 직접 정할 때(KINDS의 이름)
     tasks/<id>.track, courses/<id>.track  'csat' 수능 대비 | 'naesin' 내신 대비 | 'etc' 그 밖
     exams/<id>  kind:'school'일 때 part:'mid' 중간고사 | 'final' 기말고사, to: 끝나는 날(YYYY-MM-DD) */
(g => {
  const KINDS = {
    class: '학교 수업', self: '자습', after: '방과후', video: '인강', academy: '학원', zoom: '화상 수업',
    meal: '식사', move: '준비·이동', etc: '일정'
  };
  const MINOR = ['meal', 'move'];
  /* 칸에 적힌 글을 먼저 보고, 없으면 교시 이름을 본다. 위에 있는 규칙이 이긴다. */
  const ONLINE = /줌|zoom|화상|구글\s?미트|google\s?meet/i;
  const WORDS = [
    ['zoom', ONLINE], ['self', /자습|자율\s?학습|야자|독서실/], ['after', /방과후|보충/], ['move', /기상|세면|청소|이동|준비|점호|귀사|귀가|등교|하교|취침/], ['meal', /식사|조식|중식|석식|급식|아침|점심|저녁/],
    ['academy', /학원/], ['video', /인강|강의 듣기/]
  ];
  /* b는 화면의 blocks(날짜)가 만든 한 칸, course는 b.x가 있을 때 그 강좌 */
  function kindOf(b, course, period) {
    if (b?.x) return course?.mode === 'video' ? 'video' : ONLINE.test((course?.name || '') + (course?.note || '')) ? 'zoom' : 'academy';
    if (!b?.p) return 'etc';
    if (b.p.own) return 'self'; /* 빈 시간에 직접 넣은 계획 */
    if (KINDS[period?.k]) return period.k;
    const hit = WORDS.find(([, re]) => re.test(b.t || '')) || (b.t ? null : WORDS.find(([, re]) => re.test(b.p.label || '')));
    return hit ? hit[0] : b.p.extra ? 'etc' : 'class'
  }
  /* '자습1차', '야자2', '3교시', '4차시' 를 화면에 쓰는 말로 바꾼다: 자습 1차시, 야자 2차시 */
  function slotNo(label) {
    const s = String(label || '').trim(), m = s.match(/^(예비 야자|자습|야자)\s*(\d+)\s*(?:차시|차|교시)?$/);
    return m ? m[1] + ' ' + m[2] + '차시' : s
  }
  /* 그 날 적은 할 일 → 매주 할 일 순서. 그 날 '-'라고 적으면 매주 할 일도 쓰지 않는다. */
  function planOf(day, start, timetable, weekday, index) {
    const own = day?.plans?.[start], t = String(own?.t ?? '').trim();
    if (t === '-') return null;
    if (t) return { t, d: !!own.d, from: 'day', ...(own.ref ? { ref: own.ref } : {}) };
    const w = String(timetable?.plans?.[weekday + '-' + index] ?? '').trim();
    return w && w !== '-' ? { t: w, d: !!own?.d, from: 'week' } : null
  }
  const TRACKS = { csat: '수능 대비', naesin: '내신 대비', etc: '그 밖' };
  const trackOf = task => TRACKS[task?.track] ? task.track : task?.kind === 'school' ? 'naesin' : 'etc';
  const trackOfCourse = course => TRACKS[course?.track] ? course.track : 'csat';
  const gap = (a, b) => Math.round((Date.UTC(...a.split('-').map((x, i) => i === 1 ? x - 1 : +x)) - Date.UTC(...b.split('-').map((x, i) => i === 1 ? x - 1 : +x))) / 864e5);
  const isDay = s => /^\d{4}-\d\d-\d\d$/.test(s || ''), isMonth = s => /^\d{4}-\d\d$/.test(s || '');
  /* 가장 가까운 시험. 날짜를 모르고 달만 알면 left가 null이다. 시험 기간 안이면 now가 true다. */
  function nearest(list, today, test) {
    return list.filter(test).map(e => {
      const date = isDay(e.date) ? e.date : '', month = date ? date.slice(0, 7) : isMonth(e.month) ? e.month : '', to = date && isDay(e.to) && e.to > date ? e.to : date;
      return { id: e.id, title: e.title || '', date, to, month, left: date ? Math.max(0, gap(date, today)) : null, now: !!date && date <= today && today <= to, key: date || month + '-99' }
    }).filter(e => e.date ? e.to >= today : e.month && e.month >= today.slice(0, 7)).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)[0] || null
  }
  const nextMock = (list, today) => nearest(list, today, e => e.kind === 'mock');
  const nextSchool = (list, today, part) => nearest(list, today, e => e.kind === 'school' && e.part === part);
  g.RULES = { KINDS, MINOR, TRACKS, kindOf, slotNo, planOf, trackOf, trackOfCourse, nextMock, nextSchool }
})(globalThis);
