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

  if (!commentId || !mediaId) {
    console.log("[webhook] payload incompleto, ignorando:", JSON.stringify(value));
    return { skipped: "payload incompleto" };
  }
  if (fromId && fromId === account.ig_user_id) {
    console.log(`[webhook] comentario ${commentId} e do proprio bot, ignorando`);
    return { skipped: "comentario do proprio bot" };
  }

  const already = await repo.hasInteraction(pool, commentId);
  if (already) {
    console.log(`[webhook] comentario ${commentId} ja tinha sido processado, ignorando`);
    return { skipped: "ja processado" };
  }

  const candidates = await repo.findActiveAutomationsForMedia(pool, mediaId);
  console.log(
    `[webhook] comentario ${commentId} no post ${mediaId} por @${fromUsername}: "${commentText}" — ` +
    `${candidates.length} automacao(oes) ativa(s) candidata(s) pra esse post`
  );
  const automation = candidates.find((a) => matches(a, commentText));
  if (!automation) {
    console.log(
      `[webhook] nenhuma automacao bateu a palavra-chave. Candidatas e suas keywords: ` +
      candidates.map((a) => `"${a.keyword}" (${a.match_type})`).join(", ") || "(nenhuma candidata pra esse media_id)"
    );
    return { skipped: "nenhuma regra bateu" };
  }
  console.log(`[webhook] bateu com a automacao #${automation.id} ("${automation.name}"), enviando respostas...`);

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

  console.log(`[webhook] resultado automacao #${automation.id}: DM=${dmStatus}${dmError ? " ("+dmError+")" : ""}, comentario publico=${commentReplyStatus}${commentReplyError ? " ("+commentReplyError+")" : ""}`);

  return { dmStatus, commentReplyStatus, automationId: automation.id };
}

module.exports = { processComment };
