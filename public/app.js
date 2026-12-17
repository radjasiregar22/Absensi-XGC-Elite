const $ = (id) => document.getElementById(id);
const show = (id, on) => ($(id).hidden = !on);
const say = (text, ok) => { $('msg').textContent = text; $('msg').className = ok ? 'ok' : 'err'; };
const fmt = (s) => new Date(s * 1000).toLocaleString('id-ID');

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

const thisMonth = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7); // bulan WIB
const pct = (r) => (r && r.total
  ? `${r.attended} hadir, ${r.izin ?? 0} izin, ${r.sakit ?? 0} sakit, ${r.alpa ?? 0} alpa dari ${r.total} sesi (${r.percent === null ? '–' : r.percent + '%'})`
  : 'belum ada sesi yang selesai');
const STATUS_ID = { pending: 'menunggu persetujuan', approved: 'disetujui', rejected: 'ditolak' };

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

let showSignup = false;
let me, loc, qrTimer, stream, scanning = false;

async function init() {
  loadGroups();
  try { me = await api('/me'); } catch { me = null; }
  const setup = location.hash === '#setup';
  $('logo').classList.toggle('small', !!me);
  show('setup', !me && setup);
  show('login', !me && !showSignup && !setup); show('signup', !me && showSignup && !setup); show('app', !!me);
  if (!me) return;
  $('who').textContent = me.name; $('role').textContent = me.role;
  const staff = ['admin', 'coach'].includes(me.role);
  show('scanBox', ['member', 'coach'].includes(me.role));
  show('coachBox', staff); show('adminBox', me.role === 'admin'); show('approvalBox', me.role === 'admin');
  if (me.role === 'admin') loadUsers();
  show('histBox', ['member', 'coach'].includes(me.role));
  show('parentBox', me.role === 'parent');
  if (me.role === 'parent') loadChildren();
  show('absBox', true); show('absPendingBox', staff);
  loadAbsence(); if (staff) loadAbsPending();
  show('reportBox', staff); show('classBox', me.role === 'admin');
  if (staff) { defaultTimes(); loadTrainings(); $('rMonth').value ||= thisMonth(); loadReport(); }
  if (['member', 'coach'].includes(me.role)) loadHistory();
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
    item.append(act('Setujui', 'approve', u), act('Tolak', 'reject', u)); return item;
  }) : [li('Tidak ada')]);
  const opt = (u) => Object.assign(document.createElement('option'), { value: u.id, textContent: `${u.name} (${u.username})` });
  const active = users.filter((u) => u.status === 'active');
  $('lnParent').replaceChildren(...active.filter((u) => u.role === 'parent').map(opt));
  $('lnMember').replaceChildren(...active.filter((u) => u.role === 'member').map(opt));
  classUsers = active.filter((u) => ['member', 'coach'].includes(u.role));
  const keep = $('kUser').value;
  $('kUser').replaceChildren(...classUsers.map((u) => Object.assign(opt(u), { textContent: `${u.name} (${u.role}${u.groups ? ', ' + u.groups : ', tanpa kelas'})` })));
  if (keep) $('kUser').value = keep;
  showUserGroups();
}
let classUsers = [];
function showUserGroups() {
  const u = classUsers.find((x) => String(x.id) === $('kUser').value);
  setChecked('kGroups', u ? u.group_ids : []);
}

async function loadReport() {
  const month = $('rMonth').value || thisMonth();
  const q = `month=${encodeURIComponent(month)}${$('rGroup').value ? '&group=' + $('rGroup').value : ''}`;
  $('csvLink').href = `/api/reports/monthly?${q}&format=csv`;
  try {
    const { rows } = await api(`/reports/monthly?${q}`);
    fill('report', rows.length ? rows.map((r) => li(`${r.name} (${r.role}${r.groups ? ', ' + r.groups : ''}) — ${pct(r)}`)) : [li('Belum ada anggota aktif')]);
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
    else if (me.role === 'parent') people = await api('/children');
    else people = (await api('/members')).map((u) => ({ id: u.id, name: `${u.name} (${u.role}${u.groups ? ', ' + u.groups : ''})` }));
    const keep = who.value;
    who.replaceChildren(...people.map((u) => Object.assign(document.createElement('option'), { value: u.id, textContent: u.name })));
    if (keep && people.some((u) => String(u.id) === keep)) who.value = keep;
  } catch (e) { say(e.message); }
  loadAbsSessions();
}
async function loadAbsSessions() {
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
    fill('aList', rows.length ? rows.map((x) => {
      const item = li(`${x.title} — ${fmt(x.starts_at)}: ${x.absence_kind}, ${STATUS_ID[x.absence_status]}${x.absence_note ? ' ("' + x.absence_note + '")' : ''} `);
      // Setelah disetujui, hanya staf yang boleh membatalkan (server juga menegakkan ini).
      if (x.absence_status !== 'approved' || ['admin', 'coach'].includes(me.role)) {
        const b = Object.assign(document.createElement('button'), { textContent: 'Batalkan' });
        b.style.width = 'auto';
        b.onclick = async () => { try { await api(`/absences/${x.absence_id}/cancel`, {}); loadAbsSessions(); loadAbsPending(); } catch (e) { say(e.message); } };
        item.append(b);
      }
      return item;
    }) : [li('Belum ada')]);
  } catch (e) { say(e.message); }
}
async function loadAbsPending() {
  if (!['admin', 'coach'].includes(me?.role)) return;
  try {
    const rows = await api('/absences/pending');
    fill('absPending', rows.length ? rows.map((r) => {
      const item = li(`${r.user_name} (${r.user_role}${r.groups ? ', ' + r.groups : ''}) — ${r.kind} di ${r.title}, ${fmt(r.starts_at)}${r.note ? ': "' + r.note + '"' : ''} `);
      for (const [label, decision] of [['Setujui', 'approve'], ['Tolak', 'reject']]) {
        const b = Object.assign(document.createElement('button'), { textContent: label });
        b.style.width = 'auto'; b.style.marginLeft = '.3rem';
        b.onclick = async () => { try { await api(`/absences/${r.id}/decide`, { decision }); loadAbsPending(); loadAbsSessions(); } catch (e) { say(e.message); } };
        item.append(b);
      }
      return item;
    }) : [li('Tidak ada')]);
  } catch (e) { say(e.message); }
}

async function loadHistory() {
  api('/summary/me').then((r) => { $('mySummary').textContent = `Bulan ini: ${pct(r)}`; }).catch(() => {});
  const rows = await api('/attendance/me');
  fill('hist', rows.map((r) => li(`${r.title} — ${fmt(r.checked_at)} (${r.distance_m} m)`)));
}

async function loadChildren() {
  const kids = await api('/children');
  if (!kids.length) { fill('children', [li('Belum ada anak yang ditautkan. Hubungi admin.')]); return; }
  fill('children', kids.map((k) => {
    const item = li(k.name + ' ');
    const b = Object.assign(document.createElement('button'), { textContent: 'Lihat absensi' });
    b.style.width = 'auto';
    b.onclick = async () => {
      try {
        api(`/children/${k.id}/summary`).then((r) => { $('childSummary').textContent = `Bulan ini: ${pct(r)}`; }).catch(() => {});
        const rows = await api(`/children/${k.id}/attendance`);
        $('childTitle').hidden = false; $('childTitle').textContent = `Riwayat ${k.name}`;
        fill('childHist', rows.length ? rows.map((r) => li(`${r.title} — ${fmt(r.checked_at)}`)) : [li('Belum ada absensi')]);
      } catch (e) { say(e.message); }
    };
    item.append(b); return item;
  }));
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
$('toSignup').onclick = (e) => { e.preventDefault(); showSignup = true; say(''); init(); };
$('toLogin').onclick = (e) => { e.preventDefault(); showSignup = false; say(''); init(); };
$('btnSignup').onclick = async () => {
  try {
    await api('/signup', { name: $('sName').value, username: $('sUser').value, password: $('sPass').value, role: $('sRole').value, group_id: Number($('sGroup').value) });
    $('sPass').value = ''; showSignup = false; init();
    say('Pendaftaran terkirim. Tunggu persetujuan admin sebelum masuk.', true);
  } catch (e) { say(e.message); }
};
$('btnLink').onclick = async () => {
  try {
    await api('/parent-links', { parent_id: Number($('lnParent').value), member_id: Number($('lnMember').value) });
    say('Tertaut', true);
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
$('btnAbs').onclick = async () => {
  try {
    if (!$('aSession').value) throw new Error('Tidak ada sesi yang bisa dipilih');
    const r = await api('/absences', { training_id: Number($('aSession').value), kind: $('aKind').value, note: $('aNote').value, user_id: Number($('aWho').value) });
    $('aNote').value = '';
    say(r.status === 'approved' ? 'Tercatat dan disetujui' : 'Diajukan, menunggu persetujuan', true);
    loadAbsSessions(); loadAbsPending();
  } catch (e) { say(e.message); }
};
$('rMonth').onchange = loadReport;
$('rGroup').onchange = loadReport;
$('kUser').onchange = showUserGroups;
$('sRole').onchange = () => show('sGroupWrap', $('sRole').value === 'member');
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
    await api('/users', { username: $('nUser').value, name: $('nName').value, role: $('nRole').value, password: $('nPass').value });
    say('Pengguna ditambahkan', true); $('nPass').value = '';
  } catch (e) { say(e.message); }
};
init();
