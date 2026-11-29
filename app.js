// Monta o app Express. Recebe o "pool" do Postgres ja pronto (facilita testes,
// que usam um pool em memoria em vez do banco real).
require("dotenv").config();

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const session = require("express-session");
const pgSession = require("connect-pg-simple")(session);

const db = require("./src/db");
const repo = require("./src/repo");
const ig = require("./src/instagram");
const auth = require("./src/auth");
const { processComment, processStoryReply } = require("./src/webhook");
const poller = require("./src/poller");
const retry = require("./src/retry");

function createApp({ pool, sessionStore }) {
  const app = express();

  // Necessario pra funcionar atras de um proxy reverso (Render, Cloudflare,
  // etc). Sem isso, o Express acha que a conexao nao e HTTPS e o
  // express-session se recusa a mandar o cookie "secure" pro navegador —
  // o login parece nao fazer nada.
  app.set("trust proxy", 1);

  app.set("db", pool);
  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "views"));

  app.use(express.json({
    verify: (req, _res, buf) => { req.rawBody = buf; },
  }));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.static(path.join(__dirname, "public")));

  app.use(
    session({
      store: sessionStore,
      secret: process.env.SESSION_SECRET || "troque-este-segredo",
      resave: false,
      saveUninitialized: false,
      // "rolling" renova os 30 dias a cada visita, entao voce so precisa
      // logar de novo se ficar 30 dias seguidos sem abrir o dashboard.
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 dias
      },
    })
  );

  // ---------- login ----------

  app.get("/login", (req, res) => {
    if (req.session.loggedIn) return res.redirect("/");
    res.render("login", { error: null });
  });

  app.post("/login", async (req, res) => {
    const ip = req.ip;
    const rl = auth.checkRateLimit(ip);
    if (rl.blocked) {
      return res.status(429).render("login", {
        error: "Muitas tentativas. Tente novamente em alguns minutos.",
      });
    }

    const { email, password } = req.body;
    const validEmail = process.env.ADMIN_EMAIL;
    const validHash = process.env.ADMIN_PASSWORD_HASH;

    const emailOk = validEmail && email === validEmail;
    const passOk = emailOk && (await auth.verifyPassword(password, validHash));

    if (!emailOk || !passOk) {
      auth.registerFailedAttempt(ip);
      return res.status(401).render("login", { error: "E-mail ou senha inválidos." });
    }

    auth.clearAttempts(ip);
    req.session.loggedIn = true;
    res.redirect("/");
  });

  app.post("/logout", (req, res) => {
    req.session.destroy(() => res.redirect("/login"));
  });

  // Tudo abaixo exige login, exceto rotas publicas (webhook do Instagram e
  // o endpoint interno de polling, que sao chamados por sistemas externos,
  // nao por um humano logado).
  const PUBLIC_PATHS = ["/webhook/instagram", "/internal/poll"];
  app.use((req, res, next) => {
    if (PUBLIC_PATHS.includes(req.path)) return next();
    return auth.requireLogin(req, res, next);
  });

  // ---------- dashboard ----------

  app.get("/", async (req, res, next) => {
    try {
      const account = await repo.getAccount(pool);
      const automations = await repo.listAutomations(pool);
      res.render("dashboard", { account, automations, flash: req.query });
    } catch (err) {
      next(err);
    }
  });

  // ---------- oauth: conectar instagram ----------

  app.get("/auth/instagram", (req, res) => {
    const clientId = process.env.IG_APP_ID;
    const redirectUri = process.env.IG_REDIRECT_URI;
    if (!clientId || !redirectUri) {
      return res.redirect("/?error=" + encodeURIComponent("Configure IG_APP_ID e IG_REDIRECT_URI no servidor."));
    }
    const state = crypto.randomBytes(16).toString("hex");
    req.session.oauthState = state;
    const url = ig.authorizeUrl({ clientId, redirectUri, state });
    res.redirect(url);
  });

  app.get("/auth/instagram/callback", async (req, res) => {
    try {
      const { code, state, error, error_description } = req.query;
      if (error) {
        return res.redirect("/?error=" + encodeURIComponent(error_description || error));
      }
      if (!state || state !== req.session.oauthState) {
        return res.redirect("/?error=" + encodeURIComponent("Estado inválido no retorno do Instagram (tente conectar de novo)."));
      }

      const clientId = process.env.IG_APP_ID;
      const clientSecret = process.env.IG_APP_SECRET;
      const redirectUri = process.env.IG_REDIRECT_URI;

      const shortLived = await ig.exchangeCodeForToken({ clientId, clientSecret, redirectUri, code });
      const longLived = await ig.exchangeForLongLivedToken({ clientSecret, shortLivedToken: shortLived.access_token });
      const profile = await ig.getProfile({ accessToken: longLived.access_token });

      const tokenExpiresAt = new Date(Date.now() + longLived.expires_in * 1000);
      await repo.saveAccount(pool, {
        igUserId: profile.user_id || shortLived.user_id,
        username: profile.username,
        accessToken: longLived.access_token,
        tokenExpiresAt,
      });

      await ig.subscribeToComments({ igUserId: profile.user_id || shortLived.user_id, accessToken: longLived.access_token });

      // Marca os posts que ja existem como "vistos", pra automacoes do tipo
      // "proxima publicacao" so dispararem em posts feitos DAQUI PRA FRENTE.
      try {
        const existingMedia = await ig.listRecentMedia({
          igUserId: profile.user_id || shortLived.user_id,
          accessToken: longLived.access_token,
          limit: 50,
        });
        for (const m of existingMedia) {
          await repo.markMediaSeen(pool, m.id);
        }
      } catch (seedErr) {
        console.warn("[oauth] nao consegui marcar posts existentes como vistos:", seedErr.message);
      }

      // Mesma ideia, mas pra stories ativas no momento de conectar — assim
      // "a proxima story que eu postar" so vale pra story feita DAQUI PRA FRENTE.
      try {
        const existingStories = await ig.listActiveStories({
          igUserId: profile.user_id || shortLived.user_id,
          accessToken: longLived.access_token,
        });
        for (const s of existingStories) {
          await repo.markStorySeen(pool, s.id);
        }
      } catch (seedErr) {
        console.warn("[oauth] nao consegui marcar stories existentes como vistas:", seedErr.message);
      }

      res.redirect("/?success=" + encodeURIComponent(`Conta @${profile.username} conectada com sucesso!`));
    } catch (err) {
      res.redirect("/?error=" + encodeURIComponent(err.message));
    }
  });

  // ---------- automations CRUD ----------

  app.get("/automations/new", async (req, res, next) => {
    try {
      const account = await repo.getAccount(pool);
      if (!account || !account.access_token) return res.redirect("/?error=" + encodeURIComponent("Conecte sua conta do Instagram primeiro."));
      const recentMedia = await ig.listRecentMedia({ igUserId: account.ig_user_id, accessToken: account.access_token });
      const activeStories = await ig.listActiveStories({ igUserId: account.ig_user_id, accessToken: account.access_token }).catch(() => []);
      res.render("automation_form", { automation: null, recentMedia, activeStories, formAction: "/automations", error: null });
    } catch (err) {
      next(err);
    }
  });

  const VALID_TARGET_TYPES = ["next", "all", "next_story", "specific_story"];
  function parseAutomationBody(body) {
    const targetType = VALID_TARGET_TYPES.includes(body.target_type) ? body.target_type : "specific";
    let mediaId = null, mediaPermalink = null;
    if (targetType === "specific") {
      mediaId = body.media_id || null;
    } else if (targetType === "specific_story") {
      mediaId = body.story_id || null;
    }
    const commentReplies = [1, 2, 3, 4, 5]
      .map((n) => (body[`comment_reply_${n}`] || "").trim())
      .filter((text) => text.length > 0);
    return {
      name: body.name,
      target_type: targetType,
      media_id: mediaId,
      media_permalink: mediaPermalink,
      keyword: body.keyword,
      match_type: body.match_type,
      case_sensitive: body.case_sensitive === "1",
      reply_text: body.reply_text,
      // Stories nao suportam resposta publica (nao existe "comentario" numa story).
      comment_replies: targetType === "specific_story" || targetType === "next_story" ? [] : commentReplies,
    };
  }

  app.post("/automations", async (req, res, next) => {
    try {
      const account = await repo.getAccount(pool);
      const data = parseAutomationBody(req.body);

      const needsMediaPick = data.target_type === "specific" && !data.media_id;
      const needsStoryPick = data.target_type === "specific_story" && !data.media_id;
      if (needsMediaPick || needsStoryPick) {
        const recentMedia = await ig.listRecentMedia({ igUserId: account.ig_user_id, accessToken: account.access_token });
        const activeStories = await ig.listActiveStories({ igUserId: account.ig_user_id, accessToken: account.access_token }).catch(() => []);
        const error = needsStoryPick ? "Selecione uma story ativa." : "Selecione uma publicação.";
        return res.render("automation_form", { automation: null, recentMedia, activeStories, formAction: "/automations", error });
      }

      if (data.target_type === "specific" && data.media_id) {
        const recentMedia = await ig.listRecentMedia({ igUserId: account.ig_user_id, accessToken: account.access_token });
        const chosen = recentMedia.find((m) => m.id === data.media_id);
        if (chosen) data.media_permalink = chosen.permalink;
      }

      await repo.createAutomation(pool, data);
      res.redirect("/?success=" + encodeURIComponent("Automação criada."));
    } catch (err) {
      next(err);
    }
  });

  app.get("/automations/:id/edit", async (req, res, next) => {
    try {
      const automation = await repo.getAutomation(pool, req.params.id);
      if (!automation) return res.redirect("/");
      const account = await repo.getAccount(pool);
      const recentMedia = await ig.listRecentMedia({ igUserId: account.ig_user_id, accessToken: account.access_token });
      const activeStories = await ig.listActiveStories({ igUserId: account.ig_user_id, accessToken: account.access_token }).catch(() => []);
      res.render("automation_form", { automation, recentMedia, activeStories, formAction: `/automations/${automation.id}`, error: null });
    } catch (err) {
      next(err);
    }
  });

  app.post("/automations/:id", async (req, res, next) => {
    try {
      const data = parseAutomationBody(req.body);
      if (data.target_type === "specific" && data.media_id) {
        const account = await repo.getAccount(pool);
        const recentMedia = await ig.listRecentMedia({ igUserId: account.ig_user_id, accessToken: account.access_token });
        const chosen = recentMedia.find((m) => m.id === data.media_id);
        if (chosen) data.media_permalink = chosen.permalink;
      }
      await repo.updateAutomation(pool, req.params.id, data);
      res.redirect("/?success=" + encodeURIComponent("Alterações salvas."));
    } catch (err) {
      next(err);
    }
  });

  app.post("/automations/:id/pause", async (req, res, next) => {
    try { await repo.setAutomationStatus(pool, req.params.id, "paused"); res.redirect("/"); }
    catch (err) { next(err); }
  });

  app.post("/automations/:id/activate", async (req, res, next) => {
    try { await repo.setAutomationStatus(pool, req.params.id, "active"); res.redirect("/"); }
    catch (err) { next(err); }
  });

  app.post("/automations/:id/duplicate", async (req, res, next) => {
    try { await repo.duplicateAutomation(pool, req.params.id); res.redirect("/?success=" + encodeURIComponent("Automação duplicada (criada pausada).")); }
    catch (err) { next(err); }
  });

  app.post("/automations/:id/delete", async (req, res, next) => {
    try { await repo.deleteAutomation(pool, req.params.id); res.redirect("/?success=" + encodeURIComponent("Automação apagada.")); }
    catch (err) { next(err); }
  });

  app.post("/automations/:id/retry-failed", async (req, res, next) => {
    try {
      const account = await repo.getAccount(pool);
      if (!account || !account.access_token) {
        return res.redirect("/?error=" + encodeURIComponent("Conecte sua conta do Instagram primeiro."));
      }
      const r = await retry.retryFailed(pool, account, req.params.id);
      let msg;
      if (r.total === 0) {
        msg = "Nenhuma falha de comentário para reenviar.";
      } else {
        msg = `Reenvio: ${r.ok} enviada(s) e ${r.failed} ainda com erro, de ${r.total}.`;
        if (r.failed > 0) msg += " As que seguem com erro provavelmente estão fora da janela de 7 dias do Instagram.";
      }
      const key = r.total > 0 && r.ok === 0 ? "error" : "success";
      res.redirect("/?" + key + "=" + encodeURIComponent(msg));
    } catch (err) {
      next(err);
    }
  });

  app.get("/automations/:id/history", async (req, res, next) => {
    try {
      const automation = await repo.getAutomation(pool, req.params.id);
      if (!automation) return res.redirect("/");
      const interactions = await repo.listInteractions(pool, req.params.id);
      res.render("history", { automation, interactions });
    } catch (err) {
      next(err);
    }
  });

  return app;
}

// Rotas publicas (webhook + poll) precisam ser registradas fora do requireLogin.
// Fazemos isso separadamente pra manter createApp() enxuto e testavel.
function attachPublicRoutes(app, pool) {
  app.get("/webhook/instagram", (req, res) => {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode === "subscribe" && token === process.env.VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
  });

  app.post("/webhook/instagram", async (req, res) => {
    res.sendStatus(200); // responde rapido, processa depois
    console.log("[webhook] payload recebido:", JSON.stringify(req.body));
    try {
      const account = await repo.getAccount(pool);
      if (!account) {
        console.log("[webhook] nenhuma conta conectada ainda, ignorando payload.");
        return;
      }
      const body = req.body;
      if (body.object !== "instagram") {
        console.log(`[webhook] object "${body.object}" nao e "instagram", ignorando.`);
        return;
      }

      let sawKnownField = false;
      for (const entry of body.entry || []) {
        const changes = entry.changes || (entry.field ? [entry] : []);
        for (const change of changes) {
          if (change.field !== "comments") continue;
          sawKnownField = true;
          await processComment(pool, account, change.value || {});
        }

        // Respostas de story chegam num formato diferente: nao vem em
        // "changes", vem direto num array "messaging" na entry.
        for (const messagingEvent of entry.messaging || []) {
          sawKnownField = true;
          await processStoryReply(pool, account, messagingEvent);
        }
      }
      if (!sawKnownField) {
        console.log("[webhook] payload nao continha nenhum evento reconhecido (comments ou messaging).");
      }
    } catch (err) {
      console.error("[webhook] erro ao processar:", err.message);
    }
  });

  app.get("/internal/poll", async (req, res) => {
    if (req.query.token !== process.env.POLL_SECRET) return res.sendStatus(403);
    try {
      const result = await poller.runPollCycle(pool);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
}

module.exports = { createApp, attachPublicRoutes };
