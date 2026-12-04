// Prints an ADMIN_PASSWORD_HASH for the password read from stdin,
// so the plain password never has to be written into server config.
// Usage: node deploy/hash-password.js < file-with-password
const crypto = require('crypto');
const pw = require('fs').readFileSync(0, 'utf8').replace(/\r?\n$/, '');
const salt = crypto.randomBytes(16);
// ':' separators (not '$') so Docker Compose does not treat parts of it as variables.
console.log(`scrypt:${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`);
