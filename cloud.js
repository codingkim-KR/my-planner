/* 하루숲 저장소 연결: Firebase 로그인 + Firestore
   기록은 users/<내 계정 번호>/<모음>/<문서>에 저장한다. 접근 제한은 firestore.rules가 맡는다.
   아래 설정값은 웹에 공개되는 식별 정보이며 비밀번호가 아니다. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache, collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, FieldPath, terminate, clearIndexedDbPersistence } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

const app = initializeApp({
  apiKey: 'AIzaSyACxEjRlxBfpqJB3vLWpBYg4hYCbjc1uaU',
  authDomain: 'my-planner-828ce.firebaseapp.com',
  projectId: 'my-planner-828ce',
  storageBucket: 'my-planner-828ce.firebasestorage.app',
  messagingSenderId: '609851490307',
  appId: '1:609851490307:web:fc30ad650fac5286790e36'
});
const auth = getAuth(app);
auth.languageCode = 'ko';

const isMap = x => !!x && typeof x === 'object' && !Array.isArray(x);
const CODES = { 'resource-exhausted': 'quota_exceeded', 'not-found': 'invalid_argument' };
const known = e => Object.assign(new Error(e?.message || 'error'), { code: CODES[e?.code] || e?.code || 'unknown' });

/* 바뀐 칸만 보낸다. 빈 묶음은 이미 있는 묶음을 지우지 않는다(화면 쪽 merge와 같은 규칙). */
function changes(patch, old, at = []) {
  const out = [];
  for (const k in patch) {
    const v = patch[k], path = [...at, k];
    if (v === undefined) continue;
    if (isMap(v) && isMap(old?.[k])) out.push(...changes(v, old[k], path));
    else out.push([new FieldPath(...path), v])
  }
  return out
}

/* 이 브라우저에 기록을 보관할 수 있는지 본다. 안 되면 메모리만 쓴다. */
const canKeep = () => new Promise(done => {
  try {
    const r = indexedDB.open('haru-check');
    r.onsuccess = () => { r.result.close(); done(true) };
    r.onerror = () => done(false)
  } catch { done(false) }
});

const flags = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { } },
  clear(p) { try { Object.keys(localStorage).filter(k => k.startsWith(p)).forEach(k => localStorage.removeItem(k)) } catch { } }
};

export const login = () => {
  const p = new GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, p)
};

/* 로그인 상태를 확인한다. 로그인 전이면 null을 돌려준다. */
export async function connect({ onWait, onFail }) {
  const user = await new Promise((yes, no) => { const off = onAuthStateChanged(auth, u => { off(); yes(u) }, no) });
  if (!user) return null;
  onAuthStateChanged(auth, u => { if (u?.uid !== user.uid) location.reload() });

  const keep = await canKeep(), mark = 'haru:' + user.uid + ':', seen = {};
  const fs = initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    localCache: keep ? persistentLocalCache({ tabManager: persistentMultipleTabManager() }) : memoryLocalCache()
  });
  let waiting = 0;

  /* 서버 응답을 기다린다. 연결이 끊겨 4초가 넘으면 이 기기에 보관된 것으로 보고 넘어간다. */
  function send(run) {
    const p = run().catch(e => { throw known(e) });
    if (!keep) return p;
    return new Promise((yes, no) => {
      let late = false;
      const t = setTimeout(() => { late = true; waiting++; onWait(waiting); yes() }, 4000);
      const end = () => { waiting--; onWait(waiting) };
      p.then(() => { if (late) end(); else { clearTimeout(t); yes() } },
        e => { if (late) { end(); if (e.code !== 'invalid_argument') onFail(e) } else { clearTimeout(t); no(e) } })
    })
  }

  const db = {
    collection: c => ({
      onSnapshot(next, fail) {
        let before = null;
        return onSnapshot(collection(fs, 'users', user.uid, c), { includeMetadataChanges: true }, s => {
          const cached = s.metadata.fromCache;
          seen[c] = Object.fromEntries(s.docs.map(d => [d.id, d.data()]));
          if (!cached) flags.set(mark + c, s.size ? '1' : '0');
          /* 한 번이라도 서버와 맞춘 기기라면 보관해 둔 기록으로 바로 연다 */
          const usable = !cached || (keep && (s.size ? flags.get(mark + c) !== null : flags.get(mark + c) === '0'));
          const fresh = before === null || s.docChanges().length > 0 || before !== usable;
          before = usable;
          if (fresh) next({ docs: s.docs, metadata: { fromCache: !usable } })
        }, e => fail(known(e)))
      }
    }),
    doc(path) {
      const [c, id] = path.split('/'), ref = doc(fs, 'users', user.uid, c, id);
      return {
        set: v => send(() => setDoc(ref, v)),
        update(v) { const l = changes(v, seen[c]?.[id]); return l.length ? send(() => updateDoc(ref, ...l.flat())) : Promise.resolve() },
        delete: () => send(() => deleteDoc(ref))
      }
    }
  };

  return {
    db, email: user.email || '',
    waiting: () => waiting,
    async logout() {
      await terminate(fs);
      try { await clearIndexedDbPersistence(fs) } catch { }
      flags.clear(mark);
      await signOut(auth);
      location.reload()
    }
  }
}
