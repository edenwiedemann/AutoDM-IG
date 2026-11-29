// Reenvio das interacoes que falharam (DM com status='error').
// Usa o comment_id ja guardado na interacao — funciona enquanto o comentario
// estiver dentro da janela de resposta privada do Instagram (~7 dias). Passou
// disso, a propria API recusa e a interacao continua marcada como erro.
const ig = require("./instagram");
const repo = require("./repo");

async function retryFailed(pool, account, automationId) {
  const rows = await repo.listRetriableFailures(pool, automationId);
  const result = { total: rows.length, ok: 0, failed: 0, errors: [] };

  for (const row of rows) {
    // 1) Reenvia a DM (o que gera o "erro" contado no dashboard).
    let status = "sent";
    let errorMessage = null;
    try {
      await ig.sendPrivateReply({
        igUserId: account.ig_user_id,
        accessToken: account.access_token,
        commentId: row.comment_id,
        message: row.reply_text,
      });
    } catch (err) {
      status = "error";
      errorMessage = err.message;
    }

    // 2) Se a resposta publica tambem tinha falhado, tenta de novo (best-effort).
    let commentReplyStatus = null;
    let commentReplyError = null;
    if (row.comment_reply_status === "error" && row.comment_reply_text) {
      try {
        await ig.replyToComment({
          accessToken: account.access_token,
          commentId: row.comment_id,
          message: row.comment_reply_text,
        });
        commentReplyStatus = "sent";
      } catch (err) {
        commentReplyStatus = "error";
        commentReplyError = err.message;
      }
    }

    await repo.updateInteractionResult(pool, row.id, {
      status,
      errorMessage,
      commentReplyStatus,
      commentReplyError,
    });

    if (status === "sent") {
      result.ok++;
    } else {
      result.failed++;
      result.errors.push(`@${row.commenter_username || row.comment_id}: ${errorMessage}`);
    }
  }

  return result;
}

module.exports = { retryFailed };
