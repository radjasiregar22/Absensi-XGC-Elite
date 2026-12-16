// Membuat akun admin awal: ADMIN_PASSWORD=... npm run seed
import { db } from './db.js';
import { hashPassword } from './auth.js';
const pw = process.env.ADMIN_PASSWORD;
if (!pw || pw.length < 8) { console.error('Set ADMIN_PASSWORD (min. 8 karakter)'); process.exit(1); }
db.prepare('INSERT OR IGNORE INTO users (username,name,role,password_hash) VALUES (?,?,?,?)')
  .run('admin', 'Admin', 'admin', hashPassword(pw));
console.log('Admin dibuat (username: admin)');
