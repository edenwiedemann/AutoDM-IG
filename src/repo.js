// Funcoes de acesso a dados (queries), separadas do resto pra ficar facil de ler.

function reqDb(app) {
  return app.get("db");
}

async function getAccount(pool) {
  const { rows } = await pool.query("SELECT * FROM account WHERE id = 1");
  return rows[0] || null;
}

async function saveAccount(pool, { igUserId, username, accessToken, tokenExpiresAt }) {
  await pool.query(
    `INSERT INTO account (id, ig_user_id, username, access_token, token_expires_at, connected_at)
     VALUES (1, $1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET
       ig_user_id = EXCLUDED.ig_user_id,
       username = EXCLUDED.username,
       access_token = EXCLUDED.access_token,
       token_expires_at = EXCLUDED.token_expires_at,
       connected_at = now()`,
    [igUserId, username, accessToken, tokenExpiresAt]
  );
}

async function updateAccountToken(pool, { accessToken, tokenExpiresAt }) {
  await pool.query(
    "UPDATE account SET access_token = $1, token_expires_at = $2 WHERE id = 1",
    [accessToken, tokenExpiresAt]
  );
}

async function listAutomations(pool) {
  const { rows } = await pool.query(`
    SELECT a.*,
      COALESCE(i.total, 0) AS interactions_count,
      COALESCE(i.sent, 0) AS interactions_sent,
      COALESCE(i.errors, 0) AS interactions_errors
    FROM automations a
    LEFT JOIN (
      SELECT automation_id,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status = 'sent') AS sent,
        COUNT(*) FILTER (WHERE status = 'error') AS errors
      FROM interactions
      GROUP BY automation_id
    ) i ON i.automation_id = a.id
    ORDER BY a.created_at DESC
  `);
  return rows;
}

async function getAutomation(pool, id) {
  const { rows } = await pool.query("SELECT * FROM automations WHERE id = $1", [id]);
  return rows[0] || null;
}

async function createAutomation(pool, a) {
  const { rows } = await pool.query(
    `INSERT INTO automations
      (name, target_type, media_id, media_permalink, media_caption, pending,
       keyword, match_type, case_sensitive, reply_text, status, comment_replies)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING *`,
    [
      a.name,
      a.target_type,
      a.media_id || null,
      a.media_permalink || null,
      a.media_caption || null,
      a.target_type === "next" || a.target_type === "next_story",
      a.keyword,
      a.match_type || "contains",
      !!a.case_sensitive,
      a.reply_text,
      a.status || "active",
      JSON.stringify(a.comment_replies || []),
    ]
  );
  return rows[0];
}

async function updateAutomation(pool, id, a) {
  const { rows } = await pool.query(
    `UPDATE automations SET
       name = $1, target_type = $2, media_id = $3, media_permalink = $4,
       media_caption = $5, pending = $6, keyword = $7, match_type = $8,
       case_sensitive = $9, reply_text = $10, comment_replies = $11, updated_at = now()
     WHERE id = $12
     RETURNING *`,
    [
      a.name,
      a.target_type,
      a.media_id || null,
      a.media_permalink || null,
      a.media_caption || null,
      (a.target_type === "next" || a.target_type === "next_story") && !a.media_id,
      a.keyword,
      a.match_type || "contains",
      !!a.case_sensitive,
      a.reply_text,
      JSON.stringify(a.comment_replies || []),
      id,
    ]
  );
  return rows[0];
}

async function setAutomationStatus(pool, id, status) {
  await pool.query("UPDATE automations SET status = $1, updated_at = now() WHERE id = $2", [status, id]);
}

async function deleteAutomation(pool, id) {
  await pool.query("DELETE FROM automations WHERE id = $1", [id]);
}

async function duplicateAutomation(pool, id) {
  const original = await getAutomation(pool, id);
  if (!original) return null;
  return createAutomation(pool, {
    name: `${original.name} (cópia)`,
    target_type: original.target_type,
    media_id: original.media_id,
    media_permalink: original.media_permalink,
    media_caption: original.media_caption,
    keyword: original.keyword,
    match_type: original.match_type,
    case_sensitive: original.case_sensitive,
    reply_text: original.reply_text,
    comment_replies: original.comment_replies,
    status: "paused",
  });
}

async function listInteractions(pool, automationId, limit = 50) {
  const { rows } = await pool.query(
    "SELECT * FROM interactions WHERE automation_id = $1 ORDER BY created_at DESC LIMIT $2",
    [automationId, limit]
  );
  return rows;
}

async function hasInteraction(pool, commentId) {
  const { rows } = await pool.query("SELECT 1 FROM interactions WHERE comment_id = $1", [commentId]);
  return rows.length > 0;
}

async function recordInteraction(pool, {
  automationId, commentId, commenterUsername, commentText, status, errorMessage,
  commentReplyText, commentReplyStatus, commentReplyError,
}) {
  await pool.query(
    `INSERT INTO interactions
      (automation_id, comment_id, commenter_username, comment_text, status, error_message,
       comment_reply_text, comment_reply_status, comment_reply_error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (comment_id) DO NOTHING`,
    [
      automationId, commentId, commenterUsername, commentText, status, errorMessage || null,
      commentReplyText || null, commentReplyStatus || "skipped", commentReplyError || null,
    ]
  );
}

// Interacoes que falharam (DM com status='error') de automacoes de COMENTARIO.
// Automacoes de story usam um "mid" no lugar do comment_id e nao dao pra
// reenviar por private reply, entao ficam de fora. Traz junto o texto da
// automacao pra reenviar exatamente a mesma mensagem.
async function listRetriableFailures(pool, automationId) {
  const params = [];
  let filtroAutomacao = "";
  if (automationId) {
    params.push(automationId);
    filtroAutomacao = `AND i.automation_id = $1`;
  }
  const { rows } = await pool.query(
    `SELECT i.id, i.comment_id, i.commenter_username,
            i.comment_reply_status, i.comment_reply_text,
            a.id AS automation_id, a.reply_text
       FROM interactions i
       JOIN automations a ON a.id = i.automation_id
      WHERE i.status = 'error'
        AND a.target_type IN ('specific', 'all')
        ${filtroAutomacao}
      ORDER BY i.created_at DESC`,
    params
  );
  return rows;
}

async function updateInteractionResult(pool, id, { status, errorMessage, commentReplyStatus, commentReplyError }) {
  await pool.query(
    `UPDATE interactions
        SET status = $1,
            error_message = $2,
            comment_reply_status = COALESCE($3, comment_reply_status),
            comment_reply_error = $4
      WHERE id = $5`,
    [status, errorMessage || null, commentReplyStatus || null, commentReplyError || null, id]
  );
}

async function findActiveAutomationsForMedia(pool, mediaId) {
  const { rows } = await pool.query(
    `SELECT * FROM automations
     WHERE status = 'active'
       AND ( (target_type = 'specific' AND media_id = $1)
          OR (target_type = 'all') )
     ORDER BY (target_type = 'specific') DESC, created_at ASC`,
    [mediaId]
  );
  return rows;
}

// Posts que a recuperacao deve escanear: os media_id das automacoes de
// comentario ativas (target 'specific'), e um flag se existe alguma 'all'
// (que vale pra qualquer post, entao tambem escaneamos os posts recentes).
async function activeCommentMediaIds(pool) {
  const { rows } = await pool.query(
    `SELECT DISTINCT media_id FROM automations
      WHERE status = 'active' AND target_type = 'specific' AND media_id IS NOT NULL`
  );
  const { rows: alls } = await pool.query(
    `SELECT 1 FROM automations WHERE status = 'active' AND target_type = 'all' LIMIT 1`
  );
  return { mediaIds: rows.map((r) => r.media_id), hasAll: alls.length > 0 };
}

async function isMediaSeen(pool, mediaId) {
  const { rows } = await pool.query("SELECT 1 FROM seen_media WHERE media_id = $1", [mediaId]);
  return rows.length > 0;
}

async function markMediaSeen(pool, mediaId) {
  await pool.query(
    "INSERT INTO seen_media (media_id) VALUES ($1) ON CONFLICT (media_id) DO NOTHING",
    [mediaId]
  );
}

async function nextPendingAutomation(pool) {
  const { rows } = await pool.query(
    "SELECT * FROM automations WHERE target_type = 'next' AND pending = TRUE ORDER BY created_at ASC LIMIT 1"
  );
  return rows[0] || null;
}

async function assignMediaToAutomation(pool, id, media) {
  // Depois de resolver "a proxima publicacao", a automacao passa a se
  // comportar como uma automacao de post especifico (senao ela nunca bate
  // no filtro de "target_type = specific" usado pra achar candidatas de um
  // comentario, e tambem evita que uma edicao sem querer volte ela pro
  // estado de "aguardando").
  await pool.query(
    `UPDATE automations SET media_id = $1, media_permalink = $2, media_caption = $3,
       pending = FALSE, target_type = 'specific', updated_at = now() WHERE id = $4`,
    [media.id, media.permalink || null, media.caption || null, id]
  );
}

async function isStorySeen(pool, storyId) {
  const { rows } = await pool.query("SELECT 1 FROM seen_stories WHERE story_id = $1", [storyId]);
  return rows.length > 0;
}

async function markStorySeen(pool, storyId) {
  await pool.query(
    "INSERT INTO seen_stories (story_id) VALUES ($1) ON CONFLICT (story_id) DO NOTHING",
    [storyId]
  );
}

async function nextPendingStoryAutomation(pool) {
  const { rows } = await pool.query(
    "SELECT * FROM automations WHERE target_type = 'next_story' AND pending = TRUE ORDER BY created_at ASC LIMIT 1"
  );
  return rows[0] || null;
}

async function assignStoryToAutomation(pool, id, story) {
  await pool.query(
    `UPDATE automations SET media_id = $1, pending = FALSE, target_type = 'specific_story',
       updated_at = now() WHERE id = $2`,
    [story.id, id]
  );
}

// Acha a automacao ativa que responde por uma story especifica (so existe um
// "alvo" por story, diferente de posts que tem tambem a opcao "todas").
async function findActiveStoryAutomation(pool, storyId) {
  const { rows } = await pool.query(
    `SELECT * FROM automations
     WHERE status = 'active' AND target_type = 'specific_story' AND media_id = $1
     ORDER BY created_at ASC`,
    [storyId]
  );
  return rows;
}

module.exports = {
  getAccount,
  saveAccount,
  updateAccountToken,
  listAutomations,
  getAutomation,
  createAutomation,
  updateAutomation,
  setAutomationStatus,
  deleteAutomation,
  duplicateAutomation,
  listInteractions,
  hasInteraction,
  recordInteraction,
  listRetriableFailures,
  updateInteractionResult,
  findActiveAutomationsForMedia,
  activeCommentMediaIds,
  isMediaSeen,
  markMediaSeen,
  nextPendingAutomation,
  assignMediaToAutomation,
  isStorySeen,
  markStorySeen,
  nextPendingStoryAutomation,
  assignStoryToAutomation,
  findActiveStoryAutomation,
};
