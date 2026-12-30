// Prints a CIVICLENS_USERS entry. The password is asked for, so it stays out of the shell history.
import { createInterface } from 'node:readline/promises';
import { hashPassword } from '../server/auth.js';
import { parseUsers } from '../server/config.js';

const [name, role = 'operator'] = process.argv.slice(2);
if (!/^[\w.-]{2,40}$/.test(name || '') || !['admin', 'operator', 'viewer'].includes(role)) {
  console.error('Usage: npm run add-user -- <name> <admin|operator|viewer>');
  process.exit(1);
}
const input = createInterface({ input: process.stdin, output: process.stderr });
const password = await input.question(`Password for ${name} (at least 12 characters): `);
input.close();
if (password.length < 12) {
  console.error('Use at least 12 characters.');
  process.exit(1);
}
const entry = `${name}:${role}:${hashPassword(password)}`;
parseUsers(entry);
console.error('\nAdd this to CIVICLENS_USERS. Separate several people with commas. In a .env file, keep the single quotes.\n');
console.log(`'${entry}'`);
