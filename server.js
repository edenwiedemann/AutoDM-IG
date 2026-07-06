require("dotenv").config();
const { Pool } = require("pg");
const session = require("express-session");
const pgSession = require("connect-pg-simple")(session);

const db = require("./src/db");
const { createApp, attachPublicRoutes } = require("./app");

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("Falta a variavel de ambiente DATABASE_URL (string de conexao do Postgres).");
    process.exit(1);
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  });

  await db.initSchema(pool);

  const sessionStore = new pgSession({ pool, tableName: "session", createTableIfMissing: true });

  const app = createApp({ pool, sessionStore });
  attachPublicRoutes(app, pool);

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`ig-automation-dashboard ouvindo na porta ${PORT}`);
  });
}

main().catch((err) => {
  console.error("Erro ao iniciar o servidor:", err);
  process.exit(1);
});
