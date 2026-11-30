require("dotenv").config();
const { Pool } = require("pg");
const session = require("express-session");
const pgSession = require("connect-pg-simple")(session);

const db = require("./src/db");
const poller = require("./src/poller");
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

  // Agendador interno: enquanto o servico estiver acordado, a cada N minutos
  // renova o token perto do vencimento, detecta posts/stories novos e RECUPERA
  // comentarios que o webhook possa ter perdido. Isso remove a dependencia de
  // um cron externo pra manter o token vivo. (Pra evitar o "sleep" do Render
  // free, mantenha tambem um ping externo batendo em /internal/poll — aí o
  // ciclo roda mesmo sem visitas.)
  const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 10 * 60 * 1000);
  setInterval(() => {
    poller
      .runPollCycle(pool)
      .then((r) => console.log("[poll] ciclo interno:", JSON.stringify(r)))
      .catch((err) => console.error("[poll] erro no ciclo interno:", err.message));
  }, POLL_INTERVAL_MS);
}

main().catch((err) => {
  console.error("Erro ao iniciar o servidor:", err);
  process.exit(1);
});
