// Mencetak SQL untuk membuat akun admin: ADMIN_PASSWORD=... node scripts/admin-sql.mjs
import { hashPassword } from '../src/crypto.js';
const pw = process.env.ADMIN_PASSWORD;
if (!pw || pw.length < 8) { console.error('Set ADMIN_PASSWORD (min. 8 karakter)'); process.exit(1); }
console.log(`INSERT OR IGNORE INTO users (username,name,role,password_hash) VALUES ('admin','Admin','admin','${await hashPassword(pw)}');`);
