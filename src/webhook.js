const ig = require("./instagram");
const repo = require("./repo");
const { matches } = require("./matcher");

function pickRandom(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  return list[Math.floor(Math.random() * list.length)];
}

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

  // 1) Resposta privada (DM) — sempre tentada.
  let dmStatus = "sent";
  let dmError = null;
  try {
    await ig.sendPrivateReply({
      igUserId: account.ig_user_id,
      accessToken: account.access_token,
      commentId,
      message: automation.reply_text,
    });
  } catch (err) {
    dmStatus = "error";
    dmError = err.message;
  }

  // 2) Resposta publica ao comentario — so se houver mensagens configuradas.
  // Sorteia uma entre as cadastradas (ate 5) e posta como reply publico.
  let commentReplyStatus = "skipped";
  let commentReplyError = null;
  let commentReplyText = null;
  const chosenReply = pickRandom(automation.comment_replies);
  if (chosenReply) {
    commentReplyText = chosenReply;
    try {
      await ig.replyToComment({ accessToken: account.access_token, commentId, message: chosenReply });
      commentReplyStatus = "sent";
    } catch (err) {
      commentReplyStatus = "error";
      commentReplyError = err.message;
    }
  }

  await repo.recordInteraction(pool, {
    automationId: automation.id,
    commentId,
    commenterUsername: fromUsername,
    commentText,
    status: dmStatus,
    errorMessage: dmError,
    commentReplyText,
    commentReplyStatus,
    commentReplyError,
  });

  return { dmStatus, commentReplyStatus, automationId: automation.id };
}

module.exports = { processComment };
