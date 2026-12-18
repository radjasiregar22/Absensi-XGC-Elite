const $ = (id) => document.getElementById(id);
const show = (id, on) => ($(id).hidden = !on);
const say = (text, ok) => { $('msg').textContent = text; $('msg').className = ok ? 'ok' : 'err'; };
const fmt = (s) => new Date(s * 1000).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); // tanpa detik

async function api(path, body) {
  const r = await fetch('/api' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Terjadi kesalahan');
  return data;
}
const li = (text) => Object.assign(document.createElement('li'), { textContent: text });
const fill = (id, items) => $(id).replaceChildren(...items);

// Nilai bawaan form sesi: mulai sekarang, selesai 2 jam lagi (waktu lokal perangkat).
const localInput = (d) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function defaultTimes() {
  const now = new Date();
  $('tStart').value = localInput(now);
  $('tEnd').value = localInput(new Date(now.getTime() + 2 * 3600 * 1000));
}

const wibTime = (sec) => new Date((sec + 7 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' '); // WIB
const thisMonth = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7); // bulan WIB
const pct = (r) => (r && r.total
  ? `${r.attended} hadir, ${r.izin ?? 0} izin, ${r.sakit ?? 0} sakit, ${r.alpa ?? 0} alpa dari ${r.total} sesi (${r.percent === null ? '–' : r.percent + '%'})`
  : 'belum ada sesi yang selesai');
const STATUS_ID = { pending: 'menunggu persetujuan', approved: 'disetujui', rejected: 'ditolak' };

// ---- Bukti izin/sakit ----
const PROOF_MAX = 700_000;
const toB64 = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(new Error('Gagal membaca file'));
  r.readAsDataURL(blob);
});
/** Foto dikecilkan (sisi terpanjang 1600 px, JPEG) sampai muat; PDF dikirim apa adanya bila cukup kecil. */
async function prepareProof(file) {
  if (file.type === 'application/pdf') {
    if (file.size > PROOF_MAX) throw new Error('PDF lebih dari 700 KB. Kecilkan atau kirim sebagai foto.');
    return toB64(file);
  }
  if (!file.type.startsWith('image/')) throw new Error('Gunakan foto atau PDF');
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('Foto tidak bisa dibaca. Coba format JPEG atau PNG.'); });
  let scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  for (let i = 0; i < 6; i++) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8 - i * 0.08));
    if (blob && blob.size <= PROOF_MAX) return toB64(blob);
    scale *= 0.8;
  }
  throw new Error('Foto terlalu besar, coba foto yang lebih kecil');
}
/** Foto profil: dipotong persegi dari tengah, 256x256 JPEG, dikecilkan sampai <= 150 KB. */
async function prepareAvatar(file) {
  if (!file.type.startsWith('image/')) throw new Error('Gunakan file foto');
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('Foto tidak bisa dibaca. Coba format JPEG atau PNG.'); });
  const side = Math.min(bmp.width, bmp.height);
  for (const [size, q] of [[256, 0.85], [256, 0.7], [192, 0.7], [128, 0.7]]) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
    ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 150_000) return toB64(blob);
  }
  throw new Error('Foto terlalu besar');
}
const avaUrl = (id) => `/api/users/${id}/avatar?t=${Date.now()}`;
const uploadProof = async (absenceId, file) => api(`/absences/${absenceId}/proof`, { data: await prepareProof(file) });
/** Tautan lihat bukti dan tombol unggah/ganti untuk satu pengajuan. */
function proofControls(absenceId, hasProof, canUpload, reload) {
  const out = [];
  if (hasProof) out.push(Object.assign(document.createElement('a'), { className: 'btn', href: `/api/absences/${absenceId}/proof`, target: '_blank', rel: 'noopener', textContent: 'Lihat bukti' }));
  if (canUpload) {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*,application/pdf', hidden: true });
    const b = Object.assign(document.createElement('button'), { textContent: hasProof ? 'Ganti bukti' : 'Unggah bukti' });
    b.onclick = () => input.click();
    input.onchange = async () => {
      if (!input.files[0]) return;
      try { say('Mengunggah bukti…', true); await uploadProof(absenceId, input.files[0]); say('Bukti tersimpan', true); reload(); }
      catch (e) { say(e.message); }
    };
    out.push(b, input);
  }
  return out;
}

// Kartu satu pengajuan izin/sakit: judul, waktu, label jenis/status, alasan, dan baris tombol.
const STATUS_PILL = { pending: ['wait', 'Menunggu persetujuan'], approved: ['ok', 'Disetujui'], rejected: ['no', 'Ditolak'] };
function absCard({ head, sub, kind, status, note, actions }) {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
  const item = el('li', 'abs');
  item.append(el('div', 'abs-h', head), el('div', 'abs-sub', sub));
  const pills = el('div', 'pills');
  pills.append(el('span', 'pill', kind === 'sakit' ? 'Sakit' : 'Izin'), el('span', `pill ${STATUS_PILL[status][0]}`, STATUS_PILL[status][1]));
  item.append(pills);
  if (note) item.append(el('div', 'abs-note', `“${note}”`));
  const bar = el('div', 'actions'); bar.append(...actions);
  item.append(bar);
  return item;
}

let groups = [];
async function loadGroups() {
  if (groups.length) return;
  try { groups = await api('/groups'); } catch { return; }
  const opt = (g) => Object.assign(document.createElement('option'), { value: g.id, textContent: g.name });
  $('sGroup').replaceChildren(...groups.map(opt));
  $('rGroup').append(...groups.map(opt));
  for (const id of ['tGroups', 'kGroups']) $(id).replaceChildren(...groups.map((g) => {
    const l = Object.assign(document.createElement('label'), { className: 'chk' });
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', value: g.id });
    l.append(c, g.name); return l;
  }));
}
const checkedIds = (id) => [...$(id).querySelectorAll('input:checked')].map((c) => Number(c.value));
const setChecked = (id, ids) => $(id).querySelectorAll('input').forEach((c) => { c.checked = ids.includes(Number(c.value)); });

let showSignup = false, showForgot = false;
let me, loc, qrTimer, stream, scanning = false;

async function init() {
  loadGroups();
  try { me = await api('/me'); } catch { me = null; }
  const setup = location.hash === '#setup';
  $('logo').classList.toggle('small', !!me);
  show('setup', !me && setup);
  show('login', !me && !showSignup && !showForgot && !setup); show('signup', !me && showSignup && !showForgot && !setup);
  show('forgot', !me && showForgot && !setup); show('app', !!me);
  if (!me) return;
  $('phoneState').textContent = me.has_phone ? 'Nomor sudah tersimpan. Isi di bawah untuk menggantinya.' : 'Belum ada nomor. Tambahkan agar bisa reset password lewat WhatsApp.';
  $('myAva').hidden = !me.has_avatar; if (me.has_avatar) $('myAva').src = avaUrl(me.id);
  $('who').textContent = me.name; $('role').textContent = me.staff ? 'staff' : me.role;
  const staff = ['admin', 'coach'].includes(me.role);
  show('scanBox', ['member', 'coach'].includes(me.role));
  show('coachBox', staff); show('adminBox', me.role === 'admin'); show('approvalBox', me.role === 'admin'); show('helpBox', me.role === 'admin'); show('photoBox', me.role === 'admin'); show('leaveBox', me.role === 'admin');
  if (me.role === 'admin') { loadUsers(); loadWa(); }
  show('histBox', ['member', 'coach'].includes(me.role));
  show('myAbsBox', me.role === 'coach'); show('absBox', true); show('absPendingBox', staff);
  loadAbsence(); if (staff) loadAbsPending();
  show('reportBox', staff); show('classBox', me.role === 'admin');
  if (staff) { defaultTimes(); loadTrainings(); $('rMonth').value ||= thisMonth(); loadReport(); }
  if (['member', 'coach'].includes(me.role)) loadHistory();
}

// Kembalikan pilihan sebelumnya hanya bila opsinya masih ada (kalau tidak, dropdown jadi kosong).
const restore = (id, v) => { if (v && [...$(id).options].some((o) => o.value === v)) $(id).value = v; };

async function loadWa() {
  const el = $('waStatus');
  try {
    const w = await api('/wa-status');
    el.textContent = w.ready ? `Status WhatsApp: siap (${w.provider}). Kode lupa password dikirim otomatis.`
      : `Status WhatsApp: belum diatur${w.provider && !w.has_token ? ' (WA_TOKEN belum ada)' : ''}. Kode tidak terkirim; gunakan password sementara di bawah.`;
    el.style.color = w.ready ? '#1a7f37' : '#b42318';
  } catch { el.textContent = 'Status WhatsApp: tidak bisa diperiksa'; }
}
async function loadUsers() {
  const users = await api('/users');
  const act = (label, path, u) => {
    const b = Object.assign(document.createElement('button'), { textContent: label });
    b.style.width = 'auto'; b.style.marginLeft = '.4rem';
    b.onclick = async () => { try { await api(`/users/${u.id}/${path}`, {}); loadUsers(); } catch (e) { say(e.message); } };
    return b;
  };
  const pend = users.filter((u) => u.status === 'pending');
  fill('pending', pend.length ? pend.map((u) => {
    const item = li(`${u.name} (${u.username}, ${u.role}${u.groups ? ', ' + u.groups : ''})`);
    if (u.has_avatar) item.prepend(Object.assign(document.createElement('img'), { className: 'ava', alt: '', src: avaUrl(u.id) }));
    item.append(act('Setujui', 'approve', u), act('Tolak', 'reject', u)); return item;
  }) : [li('Tidak ada')]);
  const opt = (u) => Object.assign(document.createElement('option'), { value: u.id, textContent: `${u.name} (${u.username})` });
  const active = users.filter((u) => u.status === 'active' && !u.left_at);
  const off = users.filter((u) => u.status === 'active' && u.left_at);
  const keepL = $('lUser').value, keepO = $('lOff').value;
  const label = (u) => Object.assign(opt(u), { textContent: `${u.name} (${u.username}, ${u.role})` });
  $('lUser').replaceChildren(...active.map(label)); $('lOff').replaceChildren(...off.map(label));
  restore('lUser', keepL); restore('lOff', keepO);
  classUsers = active.filter((u) => ['member', 'staff', 'coach'].includes(u.role));
  const keep = $('kUser').value;
  $('kUser').replaceChildren(...classUsers.map((u) => Object.assign(opt(u), { textContent: `${u.name} (${u.role}${u.groups ? ', ' + u.groups : ', tanpa kelas'})` })));
  restore('kUser', keep);
  allUsers = users.filter((u) => !u.left_at);
  const pKeep = $('pUser').value;
  $('pUser').replaceChildren(...allUsers.map((u) => Object.assign(opt(u), { textContent: `${u.name} (${u.role}${u.status === 'pending' ? ', menunggu' : ''})${u.has_avatar ? ' · ada foto' : ''}` })));
  restore('pUser', pKeep); showPhoto();
  const hKeep = $('hUser').value;
  $('hUser').replaceChildren(...classUsers.map((u) => Object.assign(opt(u), { value: u.id, textContent: `${u.name} (${u.username})${u.has_phone ? '' : ' · tanpa WA'}` })));
  restore('hUser', hKeep);
  showUserGroups();
}
let classUsers = [], allUsers = [];
function showPhoto() {
  const u = allUsers.find((x) => String(x.id) === $('pUser').value);
  $('pPrev').hidden = !(u && u.has_avatar);
  if (u && u.has_avatar) $('pPrev').src = avaUrl(u.id);
}
function showUserGroups() {
  const u = classUsers.find((x) => String(x.id) === $('kUser').value);
  setChecked('kGroups', u ? u.group_ids : []);
}

const BAND = [['#2e9e4f', 'baik (≥80%)'], ['#e0a800', 'cukup (60–79%)'], ['#d6393f', 'rendah (<60%)'], ['#aaa', 'belum ada data']];
const band = (p) => (p === null ? 3 : p >= 80 ? 0 : p >= 60 ? 1 : 2);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text !== undefined ? { textContent: text } : {});
const f1 = (n) => (Math.round(n * 10) / 10).toString().replace('.', ',');
function bar(name, p, color, label) {
  const row = el('div', 'bar'), track = el('div', 'track'), fl = el('div', 'fillb');
  fl.style.width = `${p === null ? 0 : Math.min(100, p)}%`; fl.style.background = color; track.append(fl);
  row.append(el('span', 'nm', name), track, el('span', 'v', label ?? (p === null ? '–' : `${f1(p)}%`)));
  row.title = name; return row;
}
function renderDash(rows) {
  const box = $('dash');
  const withData = rows.filter((r) => r.percent !== null);
  if (!withData.length) { box.replaceChildren(el('p', '', 'Belum ada data persentase untuk bulan/kelas ini.')); return; }
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const hadir = sum('attended'), izin = sum('izin'), sakit = sum('sakit'), alpa = sum('alpa'), slots = hadir + izin + sakit + alpa;
  const avg = withData.reduce((a, r) => a + r.percent, 0) / withData.length;
  const cards = el('div', 'cards');
  const card = (cls, big, small) => { const c = el('div', 'card ' + cls); c.append(el('b', '', big), el('small', '', small)); return c; };
  cards.append(
    card('big', `${f1(avg)}%`, `Rata-rata kehadiran (${withData.length} orang, tiap orang bobot sama)`),
    card('', String(hadir), 'Total hadir'), card('', String(alpa), 'Total alpa (tanpa keterangan)'),
    card('', String(izin), 'Izin disetujui'), card('', String(sakit), 'Sakit disetujui'));
  const stack = el('div', 'stack');
  [[hadir, '#2e9e4f'], [izin, '#4a7bd0'], [sakit, '#8a5cc7'], [alpa, '#d6393f']].forEach(([n, c]) => {
    const i = el('i'); i.style.width = `${slots ? (n * 100) / slots : 0}%`; i.style.background = c; stack.append(i);
  });
  const legend = el('div', 'legend');
  [['Hadir', '#2e9e4f'], ['Izin', '#4a7bd0'], ['Sakit', '#8a5cc7'], ['Alpa', '#d6393f']].forEach(([t, c]) => { const sp = el('span', '', t); sp.style.setProperty('--c', c); legend.append(sp); });
  const dist = [0, 0, 0, 0]; rows.forEach((r) => dist[band(r.percent)]++);
  const distBox = el('div');
  BAND.forEach(([c, t], i) => { if (dist[i]) distBox.append(bar(t, (dist[i] * 100) / rows.length, c, `${dist[i]} org`)); });
  // rata-rata per kelas (hanya orang yang punya data; satu orang bisa masuk beberapa kelas)
  const perClass = new Map();
  withData.forEach((r) => (r.groups ? r.groups.split(', ') : ['Tanpa kelas']).forEach((g) => { const a = perClass.get(g) || []; a.push(r.percent); perClass.set(g, a); }));
  const classBox = el('div');
  [...perClass].map(([g, a]) => [g, a.reduce((x, y) => x + y, 0) / a.length]).sort((a, b) => b[1] - a[1])
    .forEach(([g, v]) => classBox.append(bar(g, v, BAND[band(v)][0])));
  const rank = el('div');
  [...rows].sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name))
    .forEach((r) => rank.append(bar(r.name, r.percent, BAND[band(r.percent)][0])));
  box.replaceChildren(cards, el('h3', '', 'Komposisi seluruh sesi'), stack, legend,
    el('h3', '', 'Sebaran orang menurut persen'), distBox,
    ...(perClass.size > 1 ? [el('h3', '', 'Rata-rata per kelas'), classBox] : []),
    el('h3', '', 'Peringkat kehadiran'), rank);
}

function toggler(btn, box, onText, offText) {
  $(btn).onclick = () => {
    const open = $(box).hidden;
    $(box).hidden = !open;
    $(btn).textContent = open ? onText : offText;
    $(btn).setAttribute('aria-expanded', String(open));
  };
}
toggler('btnDash', 'dash', 'Sembunyikan dashboard', 'Lihat dashboard');
toggler('btnDetail', 'detailWrap', 'Sembunyikan rincian per orang', 'Lihat rincian per orang');

async function loadReport() {
  const month = $('rMonth').value || thisMonth();
  const q = `month=${encodeURIComponent(month)}${$('rGroup').value ? '&group=' + $('rGroup').value : ''}`;
  $('csvLink').href = `/api/reports/monthly?${q}&format=csv`;
  try {
    const { rows } = await api(`/reports/monthly?${q}`);
    renderDash(rows);
    fill('report', rows.length ? rows.map((r) => {
      const item = li(`${r.name} (${r.role}${r.groups ? ', ' + r.groups : ''}) — ${pct(r)}`);
      if (r.sessions.length) {
        const d = document.createElement('details');
        d.append(Object.assign(document.createElement('summary'), { textContent: `Detail sesi (${r.sessions.length})` }),
          ...r.sessions.map((x) => Object.assign(document.createElement('div'), {
            textContent: x.status === 'hadir'
              ? `${wibTime(x.checked_at)} WIB — ${x.title}: hadir (${x.distance_m} m)`
              : `${wibTime(x.starts_at).slice(0, 10)} — ${x.title}: ${x.status}`,
          })));
        item.append(d);
      }
      return item;
    }) : [li('Belum ada anggota aktif')]);
  } catch (e) { say(e.message); }
}

// ---- Izin / sakit ----
let absOptions = [];
async function loadAbsence() {
  const who = $('aWho');
  const staff = ['admin', 'coach'].includes(me.role);
  show('aWhoWrap', me.role !== 'member');
  $('btnAbs').textContent = staff ? 'Catat' : 'Ajukan';
  $('aHint').textContent = staff
    ? 'Dicatat langsung disetujui, kecuali untuk diri sendiri. Izin/sakit yang disetujui tidak mengurangi persentase.'
    : 'Menunggu persetujuan coach/admin. Yang disetujui tidak mengurangi persentase. Bisa diajukan sampai 7 hari setelah sesi.';
  try {
    let people = [];
    if (me.role === 'member') people = [{ id: me.id, name: me.name }];
    else people = (await api('/members')).map((u) => ({ id: u.id, name: `${u.name} (${u.role}${u.groups ? ', ' + u.groups : ''})` }));
    const keep = who.value;
    who.replaceChildren(...people.map((u) => Object.assign(document.createElement('option'), { value: u.id, textContent: u.name })));
    if (keep && people.some((u) => String(u.id) === keep)) who.value = keep;
    else if (people.some((u) => u.id === me.id)) who.value = me.id; // coach/admin: default ke diri sendiri
  } catch (e) { say(e.message); }
  loadAbsSessions();
}
async function loadMyAbsences() {
  if (!['member', 'coach'].includes(me?.role)) return;
  try {
    const rows = await api('/absences/mine');
    fill('myAbs', rows.length ? rows.map((x) => absCard({
      head: x.title, sub: fmt(x.starts_at), kind: x.kind, status: x.status, note: x.note,
      actions: proofControls(x.id, x.has_proof, x.status !== 'approved', loadMyAbsences),
    })    ) : [li('Belum ada pengajuan')]);
  } catch (e) { say(e.message); }
}
async function loadAbsSessions() {
  loadMyAbsences();
  const uid = $('aWho').value;
  if (!uid) { fill('aSession', []); fill('aList', [li('Belum ada anggota')]); return; }
  try {
    const { sessions } = await api(`/absence-options?user_id=${encodeURIComponent(uid)}`);
    absOptions = sessions;
    const open = sessions.filter((x) => !x.attended);
    $('aSession').replaceChildren(...open.map((x) => Object.assign(document.createElement('option'), {
      value: x.id, textContent: `${x.title}${x.groups ? ' [' + x.groups + ']' : ''} — ${fmt(x.starts_at)}${x.absence_status ? ' (' + x.absence_kind + ', ' + STATUS_ID[x.absence_status] + ')' : ''}`,
    })));
    const rows = sessions.filter((x) => x.absence_id);
    const mayChange = (x) => x.absence_status !== 'approved' || ['admin', 'coach'].includes(me.role);  // server juga menegakkan ini
    fill('aList', rows.length ? rows.map((x) => {
      const actions = proofControls(x.absence_id, x.has_proof, mayChange(x), loadAbsSessions);
      if (mayChange(x)) {
        const b = Object.assign(document.createElement('button'), { textContent: 'Batalkan', className: 'danger' });
        b.onclick = async () => { try { await api(`/absences/${x.absence_id}/cancel`, {}); loadAbsSessions(); loadAbsPending(); } catch (e) { say(e.message); } };
        actions.push(b);
      }
      return absCard({ head: x.title, sub: fmt(x.starts_at), kind: x.absence_kind, status: x.absence_status, note: x.absence_note, actions });
    }) : [li('Belum ada')]);
  } catch (e) { say(e.message); }
}
async function loadAbsPending() {
  if (!['admin', 'coach'].includes(me?.role)) return;
  try {
    const rows = await api('/absences/pending');
    fill('absPending', rows.length ? rows.map((r) => {
      const actions = proofControls(r.id, r.has_proof, false, loadAbsPending);
      for (const [label, decision] of [['Setujui', 'approve'], ['Tolak', 'reject']]) {
        const b = Object.assign(document.createElement('button'), { textContent: label, className: decision === 'reject' ? 'danger' : '' });
        b.onclick = async () => { try { await api(`/absences/${r.id}/decide`, { decision }); loadAbsPending(); loadAbsSessions(); } catch (e) { say(e.message); } };
        actions.push(b);
      }
      return absCard({ head: `${r.user_name} (${r.user_role}${r.groups ? ', ' + r.groups : ''})`, sub: `${r.title} — ${fmt(r.starts_at)}`, kind: r.kind, status: 'pending', note: r.note, actions });
    }) : [li('Tidak ada')]);
  } catch (e) { say(e.message); }
}

async function loadHistory() {
  api('/summary/me').then((r) => { $('mySummary').textContent = `Bulan ini: ${pct(r)}`; }).catch(() => {});
  const rows = await api('/attendance/me');
  fill('hist', rows.map((r) => li(`${r.title} — ${fmt(r.checked_at)} (${r.distance_m} m)`)));
}

async function loadTrainings() {
  const ts = await api('/trainings');
  fill('trainings', ts.map((t) => {
    const item = li(`${t.title}${t.groups ? ' [' + t.groups + ']' : ''} — ${fmt(t.starts_at)} `);
    const b = Object.assign(document.createElement('button'), { textContent: 'QR & kehadiran' });
    b.style.width = 'auto'; b.onclick = () => openQr(t.id);
    item.append(b); return item;
  }));
}

async function openQr(id) {
  clearInterval(qrTimer);
  const draw = async () => {
    const { svg, refresh_sec } = await api(`/trainings/${id}/qr`);
    $('qr').innerHTML = svg; // SVG dibuat server dari token bertanda tangan
    const rows = await api(`/trainings/${id}/attendance`);
    fill('present', rows.map((r) => li(`${r.name} (${r.role}) — ${r.distance_m} m`)));
    return refresh_sec;
  };
  const every = await draw();
  qrTimer = setInterval(() => draw().catch(() => {}), every * 1000);
}

function getPosition() {
  return new Promise((res, rej) =>
    navigator.geolocation.getCurrentPosition(res, () => rej(new Error('Izin lokasi ditolak / GPS tidak tersedia')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }));
}

async function doCheckin(token) {
  try {
    const p = await getPosition();
    const r = await api('/checkin', { token, lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
    say(`Absen berhasil: ${r.training} (${r.distance_m} m dari lokasi)`, true);
    loadHistory();
  } catch (e) { say(e.message); }
}

async function scanLoop() {
  const v = $('cam'), c = document.createElement('canvas'), ctx = c.getContext('2d', { willReadFrequently: true });
  while (scanning) {
    if (v.videoWidth) {
      c.width = v.videoWidth; c.height = v.videoHeight; ctx.drawImage(v, 0, 0);
      const code = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (code) { stopScan(); await doCheckin(code.data); return; }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}
function stopScan() {
  scanning = false; stream?.getTracks().forEach((t) => t.stop()); $('btnScan').textContent = 'Mulai scan';
}

$('btnLogin').onclick = async () => {
  try { await api('/login', { username: $('u').value, password: $('p').value }); say(''); $('p').value = ''; init(); }
  catch (e) { say(e.message); }
};
$('sRole').onchange = () => show('sGroupWrap', $('sRole').value === 'member');
$('toSignup').onclick = (e) => { e.preventDefault(); showSignup = true; say(''); init(); };
$('toLogin').onclick = (e) => { e.preventDefault(); showSignup = false; say(''); init(); };
const pickName = (inp, nameEl) => () => { $(nameEl).textContent = $(inp).files[0]?.name ?? 'Belum ada foto'; };
$('btnPickS').onclick = () => $('sPhoto').click();
$('btnPickP').onclick = () => $('pFile').click();
$('pFile').addEventListener('change', pickName('pFile', 'pFileName'));
$('sPhoto').addEventListener('change', pickName('sPhoto', 'sPhotoName'));
let signupAvatar = null;
$('sPhoto').onchange = async () => {
  signupAvatar = null; $('sPhotoPrev').hidden = true;
  const f = $('sPhoto').files[0]; if (!f) return;
  try { signupAvatar = await prepareAvatar(f); $('sPhotoPrev').src = 'data:image/jpeg;base64,' + signupAvatar; $('sPhotoPrev').hidden = false; }
  catch (e) { $('sPhoto').value = ''; say(e.message); }
};
$('pUser').onchange = showPhoto;
$('btnPhoto').onclick = async () => {
  try {
    const f = $('pFile').files[0]; if (!f) throw new Error('Pilih foto dulu');
    if (!$('pUser').value) throw new Error('Pilih pengguna dulu');
    await api(`/users/${$('pUser').value}/avatar`, { data: await prepareAvatar(f) });
    $('pFile').value = ''; pickName('pFile', 'pFileName')(); await loadUsers(); say('Foto tersimpan', true);
  } catch (e) { say(e.message); }
};
$('btnPhotoDel').onclick = async () => {
  try { if (!$('pUser').value) throw new Error('Pilih pengguna dulu'); await api(`/users/${$('pUser').value}/avatar-remove`, {}); await loadUsers(); say('Foto dihapus', true); }
  catch (e) { say(e.message); }
};
$('btnSignup').onclick = async () => {
  try {
    await api('/signup', { avatar: signupAvatar || undefined, name: $('sName').value, username: $('sUser').value, password: $('sPass').value, role: $('sRole').value, phone: $('sPhone').value, group_id: Number($('sGroup').value) });
    $('sPass').value = ''; $('sPhoto').value = ''; pickName('sPhoto', 'sPhotoName')(); signupAvatar = null; $('sPhotoPrev').hidden = true; showSignup = false; init();
    say('Pendaftaran terkirim. Tunggu persetujuan admin sebelum masuk.', true);
  } catch (e) { say(e.message); }
};
$('toForgot').onclick = (e) => { e.preventDefault(); showForgot = true; say(''); init(); };
$('forgotBack').onclick = (e) => { e.preventDefault(); showForgot = false; show('forgotStep2', false); say(''); init(); };
$('btnForgot').onclick = async () => {
  try {
    const r = await api('/password-reset/request', { username: $('fUser').value });
    show('forgotStep2', true); say(r.message, true);
  } catch (e) { say(e.message); }
};
$('btnReset').onclick = async () => {
  try {
    await api('/password-reset/confirm', { username: $('fUser').value, code: $('fCode').value, password: $('fPass').value });
    $('fCode').value = ''; $('fPass').value = ''; show('forgotStep2', false); showForgot = false; init();
    say('Password diubah. Silakan masuk dengan password baru.', true);
  } catch (e) { say(e.message); }
};
const userAction = (path, ask, sel, done) => async () => {
  try {
    const id = $(sel).value;
    if (!id) throw new Error('Pilih pengguna dulu');
    const name = $(sel).selectedOptions[0].textContent;
    if (!confirm(`${ask}\n\n${name}`)) return;
    await api(`/users/${id}/${path}`, {});
    loadUsers(); say(done, true);
  } catch (e) { say(e.message); }
};
$('btnLeave').onclick = userAction('deactivate', 'Nonaktifkan akun ini? Ia langsung keluar dari semua perangkat dan tidak masuk laporan bulanan lagi.', 'lUser', 'Akun dinonaktifkan');
$('btnReact').onclick = userAction('reactivate', 'Aktifkan kembali akun ini?', 'lOff', 'Akun diaktifkan kembali');
$('btnDelete').onclick = userAction('delete', 'HAPUS PERMANEN akun ini beserta seluruh riwayat absensi dan izin/sakitnya? Tidak bisa dibatalkan.', 'lOff', 'Akun dihapus permanen');
$('btnTemp').onclick = async () => {
  try {
    if (!$('hUser').value) throw new Error('Pilih pengguna dulu');
    if (!confirm('Buat password sementara? Password lama tidak berlaku dan pengguna keluar dari semua perangkat.')) return;
    const r = await api(`/users/${$('hUser').value}/reset-password`, {});
    $('hResult').textContent = `Password sementara: ${r.password} (hanya tampil sekali, catat sekarang)`;
    say('Password sementara dibuat', true);
  } catch (e) { say(e.message); }
};
$('btnHPhone').onclick = async () => {
  try {
    if (!$('hUser').value) throw new Error('Pilih pengguna dulu');
    await api(`/users/${$('hUser').value}/phone`, { phone: $('hPhone').value });
    $('hPhone').value = ''; loadUsers(); say('Nomor WhatsApp disimpan', true);
  } catch (e) { say(e.message); }
};
$('btnPw').onclick = async () => {
  try {
    await api('/me/password', { password: $('cOld').value, new_password: $('cNew').value });
    $('cOld').value = ''; $('cNew').value = ''; say('Password diganti', true);
  } catch (e) { say(e.message); }
};
$('btnPhone').onclick = async () => {
  try {
    await api('/me/phone', { phone: $('mPhone').value, password: $('mPass').value });
    $('mPhone').value = ''; $('mPass').value = ''; init(); say('Nomor WhatsApp disimpan', true);
  } catch (e) { say(e.message); }
};
$('btnSetup').onclick = async () => {
  try {
    await api('/setup', { setup_key: $('xKey').value, name: $('xName').value, username: $('xUser').value, password: $('xPass').value });
    $('xKey').value = ''; $('xPass').value = ''; location.hash = '';
    init(); say('Admin dibuat. Silakan masuk.', true);
  } catch (e) { say(e.message); }
};
window.addEventListener('hashchange', init);
$('aWho').onchange = loadAbsSessions;
const showProofName = () => { $('aProofName').textContent = $('aProof').files[0]?.name ?? 'Belum ada file'; };
$('btnPickProof').onclick = () => $('aProof').click();
$('aProof').onchange = showProofName;
$('btnAbs').onclick = async () => {
  try {
    if (!$('aSession').value) throw new Error('Tidak ada sesi yang bisa dipilih');
    const r = await api('/absences', { training_id: Number($('aSession').value), kind: $('aKind').value, note: $('aNote').value, user_id: Number($('aWho').value) });
    $('aNote').value = '';
    let msg = r.status === 'approved' ? 'Tercatat dan disetujui' : 'Diajukan, menunggu persetujuan';
    const f = $('aProof').files[0];
    if (f) {
      try { await uploadProof(r.id, f); msg += '. Bukti terunggah'; }
      catch (e) { msg += `. Bukti GAGAL diunggah (${e.message}); unggah ulang dari daftar di bawah`; }
      $('aProof').value = ''; showProofName();
    }
    say(msg, true);
    loadAbsSessions(); loadAbsPending();
  } catch (e) { say(e.message); }
};
$('rMonth').onchange = loadReport;
$('rGroup').onchange = loadReport;
$('kUser').onchange = showUserGroups;
$('btnGroups').onclick = async () => {
  try {
    if (!$('kUser').value) throw new Error('Pilih anggota dulu');
    await api(`/users/${$('kUser').value}/groups`, { group_ids: checkedIds('kGroups') });
    say('Kelas disimpan', true); loadUsers();
  } catch (e) { say(e.message); }
};
$('btnLogout').onclick = async () => { stopScan(); clearInterval(qrTimer); await api('/logout', {}); init(); };
$('btnScan').onclick = async () => {
  if (scanning) return stopScan();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    $('cam').srcObject = stream; await $('cam').play();
    scanning = true; $('btnScan').textContent = 'Berhenti'; scanLoop();
  } catch { say('Kamera tidak bisa diakses (butuh HTTPS dan izin kamera)'); }
};
$('btnLoc').onclick = async () => {
  try {
    const p = await getPosition(); loc = p.coords;
    $('locInfo').textContent = `Lokasi: ${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)} (±${Math.round(loc.accuracy)} m)`;
  } catch (e) { say(e.message); }
};
$('btnCreate').onclick = async () => {
  try {
    if (!loc) throw new Error('Pilih lokasi dulu');
    const starts = Math.floor(new Date($('tStart').value) / 1000);
    const ends = Math.floor(new Date($('tEnd').value) / 1000);
    if (!Number.isFinite(starts) || !Number.isFinite(ends)) throw new Error('Isi waktu mulai dan selesai');
    if (ends <= starts) throw new Error('Waktu selesai harus setelah waktu mulai');
    if (ends < Date.now() / 1000) throw new Error('Waktu selesai sudah lewat; sesi ini tidak bisa dipakai absen');
    await api('/trainings', {
      title: $('tTitle').value, lat: loc.latitude, lng: loc.longitude, radius_m: 200, starts_at: starts, ends_at: ends,
      group_ids: checkedIds('tGroups'),
    });
    say('Sesi dibuat', true); setChecked('tGroups', []); defaultTimes(); loadTrainings();
  } catch (e) { say(e.message); }
};
$('btnUser').onclick = async () => {
  try {
    await api('/users', { username: $('nUser').value, name: $('nName').value, role: $('nRole').value, phone: $('nPhone').value, password: $('nPass').value });
    say('Pengguna ditambahkan', true); $('nPass').value = '';
  } catch (e) { say(e.message); }
};
init();
