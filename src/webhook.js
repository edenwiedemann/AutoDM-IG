const ig = require("./instagram");
const repo = require("./repo");
const { matches } = require("./matcher");

// Processa um unico evento de comentario vindo do webhook da Meta.
// value = { id (comment id), from: {id, username}, text, media: {id} }
async function processComment(pool, account, value) {
  const commentId = value.id || value.comment_id;
  const commentText = value.text || "";
  const mediaId = value.media && value.media.id;
  const fromId = value.from && value.from.id;
  const fromUsername = (value.from && value.from.username) || null;

  if (!commentId || !mediaId) return { skipped: "payload incompleto" };
  if (fromId && fromId === account.ig_user_id) return { skipped: "comentario do proprio bot" };

  const already = await repo.hasInteraction(pool, commentId);
  if (already) return { skipped: "ja processado" };

  const candidates = await repo.findActiveAutomationsForMedia(pool, mediaId);
  const automation = candidates.find((a) => matches(a, commentText));
  if (!automation) return { skipped: "nenhuma regra bateu" };

  try {
    await ig.sendPrivateReply({
      igUserId: account.ig_user_id,
      accessToken: account.access_token,
      commentId,
      message: automation.reply_text,
    });
    await repo.recordInteraction(pool, {
      automationId: automation.id,
      commentId,
      commenterUsername: fromUsername,
      commentText,
      status: "sent",
    });
    return { sent: true, automationId: automation.id };
  } catch (err) {
    await repo.recordInteraction(pool, {
      automationId: automation.id,
      commentId,
      commenterUsername: fromUsername,
      commentText,
      status: "error",
      errorMessage: err.message,
    });
    return { error: err.message };
  }
}

module.exports = { processComment };
