// Pengiriman pesan WhatsApp. Penyedia dipilih lewat variabel WA_PROVIDER (bukan secret):
//   "fonnte"  -> gateway Fonnte (butuh secret WA_TOKEN). CATATAN: format API ini ditulis dari ingatan dan
//                BELUM diuji ke layanan sungguhan; cocokkan dengan dokumentasi resmi Fonnte sebelum dipakai.
//   "memory"  -> hanya untuk tes: pesan ditaruh di env.WA_OUTBOX (array).
// Tanpa WA_PROVIDER, pengiriman dianggap tidak tersedia.

/** Terima 08xx / +628xx / 628xx; hasil 628xxxxxxxxx (10–14 digit) atau null. */
export function normalizePhone(raw) {
  if (typeof raw !== 'string') return null;
  let d = raw.replace(/[\s().-]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (d.startsWith('08')) d = '62' + d.slice(1);
  return /^628\d{8,11}$/.test(d) ? d : null;
}

export const waConfigured = (env) => ['fonnte', 'memory'].includes(env.WA_PROVIDER) && (env.WA_PROVIDER !== 'fonnte' || !!env.WA_TOKEN);

export async function sendWhatsApp(env, phone, text) {
  if (env.WA_PROVIDER === 'memory') { env.WA_OUTBOX?.push({ phone, text }); return; }
  if (env.WA_PROVIDER === 'fonnte' && env.WA_TOKEN) {
    const res = await fetch('https://api.fonnte.com/send', {
      method: 'POST',
      headers: { Authorization: env.WA_TOKEN },
      body: new URLSearchParams({ target: phone, message: text }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status === false) throw new Error(`Fonnte menolak pesan (HTTP ${res.status})`);
    return;
  }
  throw new Error('Pengirim WhatsApp belum dikonfigurasi');
}
