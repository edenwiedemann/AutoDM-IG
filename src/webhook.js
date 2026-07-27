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

// Processa um evento de "messaging" (mensagem direta). So nos interessa o
// caso em que a mensagem e uma resposta a uma story nossa (message.reply_to.story).
// value aqui e um item do array "messaging" do payload do webhook, ex:
// { sender: {id}, recipient: {id}, timestamp, message: { text, reply_to: { story: { id } } } }
async function processStoryReply(pool, account, messagingEvent) {
  const senderId = messagingEvent.sender && messagingEvent.sender.id;
  const message = messagingEvent.message || {};
  const storyId = message.reply_to && message.reply_to.story && message.reply_to.story.id;
  const text = message.text || "";
  const mid = message.mid || `${senderId}-${messagingEvent.timestamp}`;

  if (!storyId) {
    console.log("[webhook] mensagem recebida nao e resposta a uma story, ignorando.");
    return { skipped: "nao e resposta de story" };
  }
  if (message.is_echo) {
    console.log("[webhook] mensagem e um eco do proprio bot, ignorando.");
    return { skipped: "eco do proprio bot" };
  }
  if (senderId && senderId === account.ig_user_id) {
    return { skipped: "mensagem do proprio bot" };
  }

  const already = await repo.hasInteraction(pool, mid);
  if (already) {
    console.log(`[webhook] mensagem ${mid} ja tinha sido processada, ignorando`);
    return { skipped: "ja processado" };
  }

  const candidates = await repo.findActiveStoryAutomation(pool, storyId);
  console.log(
    `[webhook] resposta de story ${storyId} por ${senderId}: "${text}" — ` +
    `${candidates.length} automacao(oes) ativa(s) candidata(s) pra essa story`
  );
  const automation = candidates.find((a) => matches(a, text));
  if (!automation) {
    console.log(
      `[webhook] nenhuma automacao de story bateu a palavra-chave. Candidatas: ` +
      (candidates.map((a) => `"${a.keyword}" (${a.match_type})`).join(", ") || "(nenhuma)")
    );
    return { skipped: "nenhuma regra bateu" };
  }

  let username = null;
  try {
    const profile = await ig.getUserProfile({ accessToken: account.access_token, igsid: senderId });
    username = profile.username || profile.name || null;
  } catch (err) {
    console.log("[webhook] nao consegui buscar o nome de quem respondeu a story:", err.message);
  }

  let dmStatus = "sent";
  let dmError = null;
  try {
    await ig.sendMessage({
      igUserId: account.ig_user_id,
      accessToken: account.access_token,
      recipientId: senderId,
      text: automation.reply_text,
    });
  } catch (err) {
    dmStatus = "error";
    dmError = err.message;
  }

  // Stories nao tem comentario publico — so existe a via de DM.
  await repo.recordInteraction(pool, {
    automationId: automation.id,
    commentId: mid,
    commenterUsername: username,
    commentText: text,
    status: dmStatus,
    errorMessage: dmError,
    commentReplyText: null,
    commentReplyStatus: "skipped",
    commentReplyError: null,
  });

  console.log(`[webhook] resultado automacao de story #${automation.id}: DM=${dmStatus}${dmError ? " (" + dmError + ")" : ""}`);

  return { dmStatus, automationId: automation.id };
}

module.exports = { processComment, processStoryReply };
