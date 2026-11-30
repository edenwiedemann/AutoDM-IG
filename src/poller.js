// Duas responsabilidades, chamadas periodicamente por um cron externo (ver README):
//  1. Detectar posts novos pra resolver automacoes do tipo "proxima publicacao".
//  2. Renovar o token de acesso perto do vencimento (evita ele expirar sozinho).

const ig = require("./instagram");
const repo = require("./repo");
const { processComment } = require("./webhook");

async function checkNewPosts(pool) {
  const account = await repo.getAccount(pool);
  if (!account || !account.access_token) return { checked: false };

  const media = await ig.listRecentMedia({
    igUserId: account.ig_user_id,
    accessToken: account.access_token,
    limit: 10,
  });

  let assigned = null;

  for (const item of media.slice().reverse()) {
    // do mais antigo pro mais novo, pra atribuir na ordem certa
    const alreadySeen = await repo.isMediaSeen(pool, item.id);
    if (alreadySeen) continue;

    const pending = await repo.nextPendingAutomation(pool);
    if (pending) {
      await repo.assignMediaToAutomation(pool, pending.id, item);
      assigned = { automationId: pending.id, mediaId: item.id };
    }
    await repo.markMediaSeen(pool, item.id);
  }

  return { checked: true, count: media.length, assigned };
}

async function checkNewStories(pool) {
  const account = await repo.getAccount(pool);
  if (!account || !account.access_token) return { checked: false };

  const stories = await ig.listActiveStories({
    igUserId: account.ig_user_id,
    accessToken: account.access_token,
  });

  let assigned = null;

  for (const story of stories.slice().reverse()) {
    const alreadySeen = await repo.isStorySeen(pool, story.id);
    if (alreadySeen) continue;

    const pending = await repo.nextPendingStoryAutomation(pool);
    if (pending) {
      await repo.assignStoryToAutomation(pool, pending.id, story);
      assigned = { automationId: pending.id, storyId: story.id };
    }
    await repo.markStorySeen(pool, story.id);
  }

  return { checked: true, count: stories.length, assigned };
}

async function refreshTokenIfNeeded(pool) {
  const account = await repo.getAccount(pool);
  if (!account || !account.access_token) return { refreshed: false };

  const expiresAt = account.token_expires_at ? new Date(account.token_expires_at).getTime() : 0;
  const fiveDaysMs = 5 * 24 * 60 * 60 * 1000;
  if (!expiresAt || expiresAt - Date.now() > fiveDaysMs) {
    return { refreshed: false, reason: "ainda nao esta perto de vencer" };
  }

  const result = await ig.refreshLongLivedToken({ accessToken: account.access_token });
  const newExpiresAt = new Date(Date.now() + result.expires_in * 1000);
  await repo.updateAccountToken(pool, { accessToken: result.access_token, tokenExpiresAt: newExpiresAt });
  return { refreshed: true, newExpiresAt };
}

// Rede de seguranca: se o webhook perder um comentario (servidor dormindo,
// conexao caida, etc.), aqui a gente busca os comentarios recentes dos posts
// com automacao ativa e processa os que ainda nao foram vistos. Roda junto
// com o ciclo de poll. Totalmente defensivo: um post que falha nao derruba os
// outros, e um comentario que falha nao derruba o restante.
async function recoverRecentComments(pool) {
  const account = await repo.getAccount(pool);
  if (!account || !account.access_token) return { checked: false };

  const { mediaIds, hasAll } = await repo.activeCommentMediaIds(pool);
  const toScan = new Set(mediaIds);

  if (hasAll) {
    try {
      const recent = await ig.listRecentMedia({
        igUserId: account.ig_user_id,
        accessToken: account.access_token,
        limit: 10,
      });
      for (const m of recent) toScan.add(m.id);
    } catch (err) {
      console.warn("[recover] nao consegui listar posts recentes:", err.message);
    }
  }

  let processed = 0;
  let recovered = 0;
  for (const mediaId of toScan) {
    let comments = [];
    try {
      comments = await ig.listMediaComments({ accessToken: account.access_token, mediaId });
    } catch (err) {
      console.warn(`[recover] nao consegui listar comentarios do post ${mediaId}:`, err.message);
      continue;
    }
    for (const c of comments) {
      if (!c.id) continue;
      // nao responder aos proprios comentarios/replies do bot
      if (account.username && c.username && c.username.toLowerCase() === account.username.toLowerCase()) continue;
      try {
        if (await repo.hasInteraction(pool, c.id)) continue;
        const r = await processComment(pool, account, {
          id: c.id,
          from: { username: c.username },
          text: c.text || "",
          media: { id: mediaId },
        });
        processed++;
        if (r && r.dmStatus) recovered++;
      } catch (err) {
        console.warn(`[recover] erro ao processar comentario ${c.id}:`, err.message);
      }
    }
  }
  return { checked: true, scannedMedia: toScan.size, processed, recovered };
}

async function runPollCycle(pool) {
  const newPosts = await checkNewPosts(pool).catch((err) => ({ error: err.message }));
  const newStories = await checkNewStories(pool).catch((err) => ({ error: err.message }));
  const tokenRefresh = await refreshTokenIfNeeded(pool).catch((err) => ({ error: err.message }));
  const recoveredComments = await recoverRecentComments(pool).catch((err) => ({ error: err.message }));
  return { newPosts, newStories, tokenRefresh, recoveredComments };
}

module.exports = { checkNewPosts, checkNewStories, refreshTokenIfNeeded, recoverRecentComments, runPollCycle };
