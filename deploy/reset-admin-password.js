// Forgotten admin password: removes the one set from the dashboard, so the one in .env
// (ADMIN_PASSWORD_HASH or ADMIN_PASSWORD) works again. Run on the server:
//   cd /opt/salecenter-loyalty && docker compose exec loyalty node deploy/reset-admin-password.js
const removed = require('../src/admin-password').reset();
console.log(removed ? 'OK: the admin password from .env works again.' : 'Nothing to reset: the admin password from .env is already in use.');
