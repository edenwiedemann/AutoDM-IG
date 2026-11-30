// Tudo que fala com a Instagram Graph API / OAuth (Business Login for Instagram).

const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION || "v25.0";
const GRAPH_HOST = "https://graph.instagram.com";

function authorizeUrl({ clientId, redirectUri, state }) {
  const scope = [
    "instagram_business_basic",
    "instagram_business_manage_comments",
    "instagram_business_manage_messages",
  ].join(",");

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope,
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${params.toString()}`;
}

// Passo 2 do OAuth: troca o "code" por um token de curta duracao.
async function exchangeCodeForToken({ clientId, clientSecret, redirectUri, code }) {
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
  });

  const res = await fetch("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Falha ao trocar code por token: ${JSON.stringify(data)}`);
  }
  // A API retorna { data: [ { access_token, user_id, permissions } ] }
  const entry = Array.isArray(data.data) ? data.data[0] : data;
  return entry; // { access_token, user_id, permissions }
}

// Passo 3: troca o token de curta duracao por um de longa duracao (60 dias).
async function exchangeForLongLivedToken({ clientSecret, shortLivedToken }) {
  const params = new URLSearchParams({
    grant_type: "ig_exchange_token",
    client_secret: clientSecret,
    access_token: shortLivedToken,
  });
  const res = await fetch(`${GRAPH_HOST}/access_token?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Falha ao gerar token de longa duracao: ${JSON.stringify(data)}`);
  }
  return data; // { access_token, token_type, expires_in }
}

// Renova um token de longa duracao (deve ser chamado antes dos 60 dias, e o
// token deve ter pelo menos 24h de existencia).
async function refreshLongLivedToken({ accessToken }) {
  const params = new URLSearchParams({
    grant_type: "ig_refresh_token",
    access_token: accessToken,
  });
  const res = await fetch(`${GRAPH_HOST}/refresh_access_token?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Falha ao renovar token: ${JSON.stringify(data)}`);
  }
  return data; // { access_token, token_type, expires_in }
}

async function getProfile({ accessToken }) {
  const params = new URLSearchParams({
    fields: "user_id,username",
    access_token: accessToken,
  });
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/me?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao buscar perfil: ${JSON.stringify(data)}`);
  return data; // { user_id, username }
}

// Inscreve a conta pra receber webhooks de comentarios.
async function subscribeToComments({ igUserId, accessToken }) {
  const params = new URLSearchParams({
    subscribed_fields: "comments,messages",
    access_token: accessToken,
  });
  const res = await fetch(
    `${GRAPH_HOST}/${GRAPH_API_VERSION}/${igUserId}/subscribed_apps?${params.toString()}`,
    { method: "POST" }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao inscrever webhook: ${JSON.stringify(data)}`);
  return data;
}

// Lista os posts/reels recentes da conta.
// Lista as stories ATIVAS (ainda nao expiradas, <=24h) da conta. Stories nao
// tem "caption"/"permalink" como posts, entao pedimos so o essencial.
async function listActiveStories({ igUserId, accessToken }) {
  const params = new URLSearchParams({
    fields: "id,media_type,timestamp",
    access_token: accessToken,
  });
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${igUserId}/stories?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao listar stories: ${JSON.stringify(data)}`);
  return data.data || [];
}

// Envia uma mensagem direta comum (nao e uma "private reply" de comentario -
// usado pra responder quem repondeu a uma story, que chega como mensagem).
async function sendMessage({ igUserId, accessToken, recipientId, text }) {
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${igUserId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: { text },
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao enviar mensagem: ${JSON.stringify(data)}`);
  return data;
}

// Busca nome/usuario de quem mandou uma mensagem, a partir do ID (IGSID).
// Nao e critico — se falhar, seguimos so com o ID.
async function getUserProfile({ accessToken, igsid }) {
  const params = new URLSearchParams({ fields: "name,username", access_token: accessToken });
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${igsid}?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao buscar perfil do remetente: ${JSON.stringify(data)}`);
  return data; // { name, username }
}

async function listRecentMedia({ igUserId, accessToken, limit = 25 }) {
  const params = new URLSearchParams({
    fields: "id,caption,permalink,timestamp,media_type",
    limit: String(limit),
    access_token: accessToken,
  });
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${igUserId}/media?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao listar posts: ${JSON.stringify(data)}`);
  return data.data || [];
}

// Lista os comentarios recentes de um post. Usado pela "rede de seguranca"
// (recuperacao): se o webhook perder um comentario, o poller acha ele aqui.
async function listMediaComments({ accessToken, mediaId, limit = 50 }) {
  const params = new URLSearchParams({
    fields: "id,text,username,timestamp",
    limit: String(limit),
    access_token: accessToken,
  });
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${mediaId}/comments?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) throw new Error(`Falha ao listar comentarios: ${JSON.stringify(data)}`);
  return data.data || [];
}

// Envia uma resposta PRIVADA (DM) pra quem comentou — e o que o ManyChat
// chama de "comentario -> mensagem direta".
async function sendPrivateReply({ igUserId, accessToken, commentId, message }) {
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${igUserId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: { text: message },
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Falha ao enviar DM: ${JSON.stringify(data)}`);
  }
  return data; // { recipient_id, message_id }
}

// Posta uma resposta PUBLICA a um comentario (aparece pra todo mundo, como
// se voce tivesse respondido manualmente pelo app do Instagram).
async function replyToComment({ accessToken, commentId, message }) {
  const params = new URLSearchParams({ message, access_token: accessToken });
  const res = await fetch(`${GRAPH_HOST}/${GRAPH_API_VERSION}/${commentId}/replies?${params.toString()}`, {
    method: "POST",
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Falha ao responder comentario publicamente: ${JSON.stringify(data)}`);
  }
  return data; // { id }
}

module.exports = {
  authorizeUrl,
  replyToComment,
  exchangeCodeForToken,
  exchangeForLongLivedToken,
  refreshLongLivedToken,
  getProfile,
  subscribeToComments,
  listRecentMedia,
  listActiveStories,
  listMediaComments,
  sendPrivateReply,
  sendMessage,
  getUserProfile,
};
