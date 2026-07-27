// Camada de banco de dados. Recebe um "pool" (node-postgres) ja pronto e
// garante que as tabelas existem (cria se for a primeira vez).

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account (
  id INTEGER PRIMARY KEY DEFAULT 1,
  ig_user_id TEXT,
  username TEXT,
  access_token TEXT,
  token_expires_at TIMESTAMPTZ,
  connected_at TIMESTAMPTZ,
  CONSTRAINT single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS automations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT 'specific',
  media_id TEXT,
  media_permalink TEXT,
  media_caption TEXT,
  pending BOOLEAN NOT NULL DEFAULT FALSE,
  keyword TEXT NOT NULL,
  match_type TEXT NOT NULL DEFAULT 'contains',
  case_sensitive BOOLEAN NOT NULL DEFAULT FALSE,
  reply_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS interactions (
  id SERIAL PRIMARY KEY,
  automation_id INTEGER REFERENCES automations(id) ON DELETE CASCADE,
  comment_id TEXT UNIQUE NOT NULL,
  commenter_username TEXT,
  comment_text TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS seen_media (
  media_id TEXT PRIMARY KEY,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS seen_stories (
  story_id TEXT PRIMARY KEY,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

// Alteracoes feitas depois da v1 (rodam com segurança mesmo se a tabela
// ja existir com os dados de producao — nao apaga nada, so adiciona colunas).
const MIGRATIONS = `
ALTER TABLE automations ADD COLUMN IF NOT EXISTS comment_replies JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS comment_reply_text TEXT;
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS comment_reply_status TEXT NOT NULL DEFAULT 'skipped';
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS comment_reply_error TEXT;

-- Conserta automacoes criadas antes da correcao do bug de "proxima publicacao":
-- ja tinham um post atribuido (media_id preenchido, pending=false) mas
-- ficaram com target_type = 'next' pra sempre, o que fazia elas nunca
-- combinar com nenhum comentario. Isso as promove pra 'specific'.
UPDATE automations
   SET target_type = 'specific'
 WHERE target_type = 'next'
   AND pending = FALSE
   AND media_id IS NOT NULL;
`;

async function initSchema(pool) {
  await pool.query(SCHEMA);
  await pool.query(MIGRATIONS);
}

module.exports = { initSchema };
