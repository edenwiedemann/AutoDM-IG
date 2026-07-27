process.env.ADMIN_EMAIL = "eden@example.com";
process.env.ADMIN_PASSWORD_HASH = require("bcryptjs").hashSync("senha-teste-123", 10);
process.env.SESSION_SECRET = "test-secret";
process.env.IG_APP_ID = "APPID123";
process.env.IG_APP_SECRET = "APPSECRET123";
process.env.IG_REDIRECT_URI = "http://localhost/auth/instagram/callback";
process.env.VERIFY_TOKEN = "verify-test";
process.env.POLL_SECRET = "poll-test";
process.env.NODE_ENV = "test";

const assert = require("assert");
const { newDb } = require("pg-mem");
const request = require("supertest");

const db = require("../src/db");
const { createApp, attachPublicRoutes } = require("../app");

let mediaList = [
  { id: "MEDIA1", caption: "Post de teste 1", permalink: "https://instagram.com/p/aaa", timestamp: "2026-06-01T00:00:00+0000", media_type: "IMAGE" },
];

let storiesList = [
  { id: "STORY_OLD", media_type: "IMAGE", timestamp: "2026-07-05T00:00:00+0000" },
];

global.fetch = async (url, opts = {}) => {
  const u = typeof url === "string" ? url : url.toString();

  const json = (obj, ok = true) => ({
    ok,
    status: ok ? 200 : 400,
    json: async () => obj,
  });

  if (u.startsWith("https://api.instagram.com/oauth/access_token")) {
    return json({ data: [{ access_token: "short_test_token", user_id: "IGUSER123", permissions: "instagram_business_basic" }] });
  }
  if (u.includes("graph.instagram.com/access_token")) {
    return json({ access_token: "long_test_token", token_type: "bearer", expires_in: 5184000 });
  }
  if (u.includes("graph.instagram.com/refresh_access_token")) {
    return json({ access_token: "refreshed_token", token_type: "bearer", expires_in: 5184000 });
  }
  if (u.match(/\/v25\.0\/me\?/)) {
    return json({ user_id: "IGUSER123", username: "contateste_ig" });
  }
  if (u.includes("/subscribed_apps")) {
    return json({ success: true });
  }
  if (u.match(/\/IGUSER123\/media\?/)) {
    return json({ data: mediaList });
  }
  if (u.match(/\/IGUSER123\/messages$/)) {
    return json({ recipient_id: "999", message_id: "MSGID_" + Math.random().toString(36).slice(2) });
  }
  if (u.match(/\/v25\.0\/COMMENT\w+\/replies\?/)) {
    return json({ id: "PUBLICREPLY_" + Math.random().toString(36).slice(2) });
  }
  if (u.match(/\/IGUSER123\/stories\?/)) {
    return json({ data: storiesList });
  }
  if (u.match(/\/v25\.0\/FROMUSER\w+\?/) && u.includes("fields=name")) {
    return json({ name: "Fulano de Tal", username: "fulano_" + Math.random().toString(36).slice(2, 6) });
  }

  throw new Error("URL nao mockada: " + u);
};

async function main() {
  const memDb = newDb({ autoCreateForeignKeyIndices: true });
  memDb.public.registerFunction({
    name: "now",
    returns: "timestamp",
    implementation: () => new Date(),
  });
  const { Pool } = memDb.adapters.createPg();
  const pool = new Pool();

  await db.initSchema(pool);

  const app = createApp({ pool, sessionStore: undefined });
  attachPublicRoutes(app, pool);

  const agent = request.agent(app);

  // 1. sem login, deve redirecionar pra /login
  let res = await agent.get("/");
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.location, /\/login/);
  console.log("[ok] rota protegida redireciona pra /login quando deslogado");

  // 2. login com senha errada
  res = await agent.post("/login").type("form").send({ email: "eden@example.com", password: "errada" });
  assert.strictEqual(res.status, 401);
  console.log("[ok] login com senha errada é rejeitado");

  // 3. login correto
  res = await agent.post("/login").type("form").send({ email: "eden@example.com", password: "senha-teste-123" });
  assert.strictEqual(res.status, 302);
  assert.strictEqual(res.headers.location, "/");
  console.log("[ok] login correto funciona");

  // 4. dashboard sem conta conectada
  res = await agent.get("/");
  assert.strictEqual(res.status, 200);
  assert.match(res.text, /Conecte sua conta do Instagram/);
  console.log("[ok] dashboard mostra tela de conectar quando sem conta");

  // 5. iniciar oauth
  res = await agent.get("/auth/instagram");
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.location, /instagram\.com\/oauth\/authorize/);
  const stateMatch = res.headers.location.match(/state=([^&]+)/);
  const state = stateMatch[1];
  console.log("[ok] redireciona pra autorizacao do instagram com state");

  // 6. callback oauth
  res = await agent.get(`/auth/instagram/callback?code=testcode&state=${state}`);
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.location, /success=/);
  console.log("[ok] callback do oauth conecta a conta");

  // 7. dashboard agora mostra conectado
  res = await agent.get("/");
  assert.match(res.text, /@contateste_ig/);
  console.log("[ok] dashboard mostra conta conectada");

  // 8. tela de nova automacao lista o post mockado
  res = await agent.get("/automations/new");
  assert.strictEqual(res.status, 200);
  assert.match(res.text, /Post de teste 1/);
  console.log("[ok] formulario de nova automacao lista posts recentes");

  // 9. criar automacao numa publicacao especifica
  res = await agent.post("/automations").type("form").send({
    name: "Promo Teste",
    target_type: "specific",
    media_id: "MEDIA1",
    keyword: "QUERO",
    match_type: "contains",
    reply_text: "Oi! Aqui esta o link que voce pediu.",
  });
  assert.strictEqual(res.status, 302);
  console.log("[ok] automacao criada");

  res = await agent.get("/");
  assert.match(res.text, /Promo Teste/);
  assert.match(res.text, /Ativa/);
  console.log("[ok] automacao aparece ativa no dashboard");

  // extrai o id da automacao pra usar nos proximos passos
  const idMatch = res.text.match(/\/automations\/(\d+)\/edit/);
  const automationId = idMatch[1];

  // 10. simula webhook de comentario que bate com a palavra-chave
  res = await request(app).post("/webhook/instagram").send({
    object: "instagram",
    entry: [
      {
        id: "IGUSER123",
        time: Date.now(),
        field: "comments",
        value: {
          id: "COMMENT1",
          from: { id: "FROMUSER1", username: "fulano_cliente" },
          text: "eu QUERO muito isso!",
          media: { id: "MEDIA1" },
        },
      },
    ],
  });
  assert.strictEqual(res.status, 200);
  console.log("[ok] webhook aceito (200)");

  // da um tempinho pro processamento assincrono (webhook responde antes de processar)
  await new Promise((r) => setTimeout(r, 300));

  res = await agent.get(`/automations/${automationId}/history`);
  assert.match(res.text, /fulano_cliente/);
  assert.match(res.text, /Enviada/);
  console.log("[ok] interacao registrada como DM enviada");

  res = await agent.get("/");
  assert.match(res.text, />1<\/a>/); // contagem de interacoes = 1 (link com texto 1)
  console.log("[ok] contagem de interacoes atualizada no dashboard");

  // 11. pausar automacao e confirmar que novo comentario nao dispara
  res = await agent.post(`/automations/${automationId}/pause`);
  assert.strictEqual(res.status, 302);

  res = await request(app).post("/webhook/instagram").send({
    object: "instagram",
    entry: [{ id: "IGUSER123", time: Date.now(), field: "comments", value: {
      id: "COMMENT2", from: { id: "FROMUSER2", username: "outro" }, text: "QUERO de novo", media: { id: "MEDIA1" },
    }}],
  });
  await new Promise((r) => setTimeout(r, 300));
  res = await agent.get(`/automations/${automationId}/history`);
  assert.ok(!res.text.includes("outro"), "nao deveria ter respondido com automacao pausada");
  console.log("[ok] automacao pausada nao responde a novos comentarios");

  // 12. reativar
  res = await agent.post(`/automations/${automationId}/activate`);
  assert.strictEqual(res.status, 302);
  console.log("[ok] automacao reativada");

  // 13. duplicar
  res = await agent.post(`/automations/${automationId}/duplicate`);
  assert.strictEqual(res.status, 302);
  res = await agent.get("/");
  const countPromo = (res.text.match(/Promo Teste/g) || []).length;
  assert.strictEqual(countPromo, 2, "deveria ter 2 automacoes com 'Promo Teste' no nome (original + copia)");
  assert.match(res.text, /Pausada/); // a copia nasce pausada
  console.log("[ok] duplicar cria copia pausada");

  // 14. criar automacao do tipo "proxima publicacao"
  res = await agent.post("/automations").type("form").send({
    name: "Sorteio Proximo Post",
    target_type: "next",
    keyword: "EU QUERO",
    match_type: "contains",
    reply_text: "Vai receber o link no direct!",
  });
  assert.strictEqual(res.status, 302);

  res = await agent.get("/");
  assert.match(res.text, /Aguardando próxima publicação/);
  console.log("[ok] automacao 'proxima publicacao' criada, aguardando");

  // 15. simula um post novo aparecendo e roda o poller
  mediaList = [
    { id: "MEDIA2", caption: "Post novo!", permalink: "https://instagram.com/p/bbb", timestamp: "2026-07-06T00:00:00+0000", media_type: "IMAGE" },
    { id: "MEDIA1", caption: "Post de teste 1", permalink: "https://instagram.com/p/aaa", timestamp: "2026-06-01T00:00:00+0000", media_type: "IMAGE" },
  ];

  res = await request(app).get("/internal/poll?token=poll-test");
  assert.strictEqual(res.status, 200);
  assert.ok(res.body.ok);
  console.log("[ok] poll endpoint respondeu ok:", JSON.stringify(res.body));

  res = await agent.get("/");
  assert.ok(!res.text.includes("Aguardando próxima publicação"), "automacao deveria ter sido atribuida ao post novo");
  console.log("[ok] automacao 'proxima publicacao' foi atribuida ao post novo (MEDIA2)");

  // 16. comentario no post novo (MEDIA2) dispara a automacao recem-atribuida
  res = await request(app).post("/webhook/instagram").send({
    object: "instagram",
    entry: [{ id: "IGUSER123", time: Date.now(), field: "comments", value: {
      id: "COMMENT3", from: { id: "FROMUSER3", username: "novo_seguidor" }, text: "EU QUERO participar", media: { id: "MEDIA2" },
    }}],
  });
  await new Promise((r) => setTimeout(r, 300));

  res = await agent.get("/");
  const sorteioRowMatch = res.text.match(/Sorteio Proximo Post[\s\S]*?<\/tr>/);
  assert.ok(sorteioRowMatch, "linha da automacao de sorteio nao encontrada");
  // Checagem forte: precisa ter REALMENTE registrado 1 interacao (nao so
  // existir a linha — isso pegaria o bug de target_type nunca virar
  // 'specific' apos a atribuicao, que fazia a automacao nunca combinar
  // com nenhum comentario mesmo com o post certo salvo).
  assert.match(sorteioRowMatch[0], />1<\/a>/, "automacao 'proxima publicacao' deveria ter 1 interacao registrada apos o comentario, mas nao teve (bug de target_type nao promovido pra 'specific'?)");
  console.log("[ok] fluxo completo de 'proxima publicacao' + webhook funcionando (com interacao de verdade registrada)");

  // 16b. editar uma automacao existente
  res = await agent.get(`/automations/${automationId}/edit`);
  assert.strictEqual(res.status, 200);
  assert.match(res.text, /value="Promo Teste"/);
  res = await agent.post(`/automations/${automationId}`).type("form").send({
    name: "Promo Teste (editada)",
    target_type: "specific",
    media_id: "MEDIA1",
    keyword: "QUERO",
    match_type: "contains",
    reply_text: "Mensagem atualizada.",
  });
  assert.strictEqual(res.status, 302);
  res = await agent.get("/");
  assert.match(res.text, /Promo Teste \(editada\)/);
  console.log("[ok] editar automacao funciona");

  // 16c. automacao tipo "todas as publicacoes" responde em qualquer post
  res = await agent.post("/automations").type("form").send({
    name: "Regra Geral",
    target_type: "all",
    keyword: "OI",
    match_type: "contains",
    reply_text: "Oi! Recebido.",
  });
  assert.strictEqual(res.status, 302);

  res = await request(app).post("/webhook/instagram").send({
    object: "instagram",
    entry: [{ id: "IGUSER123", time: Date.now(), field: "comments", value: {
      id: "COMMENT4", from: { id: "FROMUSER4", username: "mais_um" }, text: "oi tudo bem", media: { id: "MEDIA1" },
    }}],
  });
  await new Promise((r) => setTimeout(r, 300));
  res = await agent.get("/");
  const geralIdMatch = res.text.match(/Regra Geral[\s\S]*?automations\/(\d+)\/history/);
  assert.ok(geralIdMatch, "automacao Regra Geral nao encontrada");
  res = await agent.get(`/automations/${geralIdMatch[1]}/history`);
  assert.match(res.text, /mais_um/);
  console.log("[ok] automacao 'todas as publicacoes' responde em qualquer post");

  // 16d. automacao com resposta publica configurada (ate 5 mensagens aleatorias)
  res = await agent.post("/automations").type("form").send({
    name: "Sorteio com resposta publica",
    target_type: "specific",
    media_id: "MEDIA1",
    keyword: "SORTEIO",
    match_type: "contains",
    reply_text: "Você está participando! Boa sorte.",
    comment_reply_1: "Boa sorte! 🍀",
    comment_reply_2: "Já está participando!",
    comment_reply_3: "",
    comment_reply_4: "",
    comment_reply_5: "",
  });
  assert.strictEqual(res.status, 302);

  res = await request(app).post("/webhook/instagram").send({
    object: "instagram",
    entry: [{ id: "IGUSER123", time: Date.now(), field: "comments", value: {
      id: "COMMENT_PUB1", from: { id: "FROMUSER5", username: "participante1" }, text: "participando do SORTEIO", media: { id: "MEDIA1" },
    }}],
  });
  await new Promise((r) => setTimeout(r, 300));

  res = await agent.get("/");
  const pubIdMatch = res.text.match(/Sorteio com resposta p[\s\S]*?automations\/(\d+)\/history/);
  assert.ok(pubIdMatch, "automacao 'Sorteio com resposta publica' nao encontrada");
  assert.match(res.text, /\+ comentário público \(2 msg\.\)/);
  console.log("[ok] automacao mostra contagem de respostas publicas configuradas");

  res = await agent.get(`/automations/${pubIdMatch[1]}/history`);
  assert.match(res.text, /participante1/);
  // deve ter enviado tanto a DM quanto a resposta publica (uma das 2 configuradas)
  const sentBadges = (res.text.match(/badge active/g) || []).length;
  assert.ok(sentBadges >= 2, "esperava pelo menos 2 badges 'active' (DM + resposta publica)");
  assert.ok(res.text.includes("Boa sorte! 🍀") || res.text.includes("Já está participando!"), "resposta publica sorteada nao aparece no historico");
  console.log("[ok] DM e resposta publica (sorteada entre as configuradas) registradas no historico");

  // 16e. formulario de nova automacao tambem lista stories ativas
  res = await agent.get("/automations/new");
  assert.match(res.text, /Story de/, "formulario deveria listar a story ativa existente");
  console.log("[ok] formulario de nova automacao lista stories ativas");

  // 16f. cria automacao do tipo "proxima story"
  res = await agent.post("/automations").type("form").send({
    name: "Promo na Story",
    target_type: "next_story",
    keyword: "EU QUERO",
    match_type: "contains",
    reply_text: "Vou te mandar os detalhes no direct!",
  });
  assert.strictEqual(res.status, 302);

  res = await agent.get("/");
  assert.match(res.text, /Aguardando próxima story/);
  console.log("[ok] automacao 'proxima story' criada, aguardando");

  // 16g. publica uma story nova (a antiga, STORY_OLD, ja estava "vista" desde o
  // "connect" simulado — so a nova deve disparar a atribuicao)
  storiesList.push({ id: "STORY_NEW", media_type: "IMAGE", timestamp: "2026-07-10T00:00:00+0000" });

  res = await request(app).get("/internal/poll?token=poll-test");
  assert.strictEqual(res.status, 200);
  console.log("[ok] poll detectou story nova:", JSON.stringify(res.body.newStories));

  res = await agent.get("/");
  assert.ok(!res.text.includes("Aguardando próxima story"), "automacao deveria ter sido atribuida a STORY_NEW");
  console.log("[ok] automacao 'proxima story' foi atribuida a STORY_NEW");

  // 16h. alguem responde a story (chega como "messaging", nao "comments")
  res = await request(app).post("/webhook/instagram").send({
    object: "instagram",
    entry: [{
      id: "IGUSER123",
      time: Date.now(),
      messaging: [{
        sender: { id: "FROMUSER6" },
        recipient: { id: "IGUSER123" },
        timestamp: Date.now(),
        message: { mid: "MID1", text: "EU QUERO participar da story", reply_to: { story: { id: "STORY_NEW", url: "https://x" } } },
      }],
    }],
  });
  assert.strictEqual(res.status, 200);
  await new Promise((r) => setTimeout(r, 300));

  res = await agent.get("/");
  const storyIdMatch = res.text.match(/Promo na Story[\s\S]*?automations\/(\d+)\/history/);
  assert.ok(storyIdMatch, "automacao 'Promo na Story' nao encontrada");
  res = await agent.get(`/automations/${storyIdMatch[1]}/history`);
  assert.match(res.text, /fulano_/, "deveria ter resolvido o username de quem respondeu a story");
  assert.match(res.text, /Enviada/);
  console.log("[ok] resposta de story processada via 'messaging' e DM enviada, com username resolvido");

  // 17. apagar automacao
  res = await agent.post(`/automations/${automationId}/delete`);
  assert.strictEqual(res.status, 302);
  res = await agent.get("/");
  console.log("[ok] apagar automacao funciona");

  // 18. logout
  res = await agent.post("/logout");
  assert.strictEqual(res.status, 302);
  res = await agent.get("/");
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.location, /\/login/);
  console.log("[ok] logout funciona e protege as rotas de novo");

  console.log("\nTODOS OS TESTES PASSARAM ✔");
  process.exit(0);
}

main().catch((err) => {
  console.error("\nFALHA NO TESTE:", err);
  process.exit(1);
});
