// Gera o hash da sua senha de admin. Rode: node scripts/hash-password.js "suaSenha"
// e cole o resultado na variavel de ambiente ADMIN_PASSWORD_HASH no Render.
const bcrypt = require("bcryptjs");

const password = process.argv[2];
if (!password) {
  console.error('Uso: node scripts/hash-password.js "suaSenhaAqui"');
  process.exit(1);
}

const hash = bcrypt.hashSync(password, 12);
console.log("\nADMIN_PASSWORD_HASH=" + hash + "\n");
console.log("Cole essa linha inteira nas variaveis de ambiente do seu deploy.");
