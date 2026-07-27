# Dashboard de automações de Instagram (substitui o ManyChat)

Um painel próprio, com login, para gerenciar automações do tipo: *"quando
alguém comentar tal palavra num post, manda um direct (DM) automático pra
essa pessoa"* — o mesmo recurso que você usa no ManyChat, mas sem assinatura.

O que o dashboard te dá:

- Login com e-mail e senha (senha guardada com hash bcrypt, nunca em texto puro).
- Botão "Conectar Instagram" — você loga com a conta que quer automatizar,
  sem precisar copiar token manualmente.
- Criar automações escolhendo: uma publicação específica já existente, a
  **próxima** publicação que você fizer, ou todas (atuais e futuras).
- Definir a palavra/frase-gatilho e a mensagem de resposta.
- Listar, editar, duplicar, pausar/ativar e apagar cada automação.
- Ver quantas interações (respostas enviadas) cada automação já teve, com
  histórico de quem comentou o quê.

**Importante sobre o tipo de resposta:** isso responde por **mensagem direta
(DM)**, que é o recurso oficial da Meta para esse caso de uso ("Private
Reply"). A API do Instagram não permite postar uma resposta pública
automatizada sem revisão, então o padrão — e o que o ManyChat também faz —
é a resposta via DM.

---

## Visão geral da arquitetura

- **Código:** Node.js/Express, guardado num repositório no GitHub.
- **Hospedagem do servidor:** Render (gratuito).
- **Banco de dados:** Postgres gratuito no Supabase (guarda sua conta
  conectada, as automações e o histórico — precisa ser um banco de verdade,
  porque o disco do Render gratuito não é permanente).
- **Meta/Instagram:** um App no developers.facebook.com que autoriza o
  dashboard a agir em nome da sua conta.

Tempo estimado de configuração inicial: ~1h. Depois disso, tudo (criar
automação, pausar, editar) é feito pelo próprio dashboard.

---

## Passo 1 — Criar o banco de dados (Supabase)

1. Crie uma conta grátis em [supabase.com](https://supabase.com) e um novo projeto.
2. Em **Project Settings > Database > Connection string**, copie a string
   no formato `postgres://postgres:[SUA-SENHA]@...:5432/postgres`
   (use a opção "URI", modo "Session" ou "Transaction").
3. Guarde essa string — vai ser sua `DATABASE_URL`. O dashboard cria as
   tabelas sozinho na primeira vez que rodar.

---

## Passo 2 — Criar o App na Meta

1. Acesse [developers.facebook.com/apps](https://developers.facebook.com/apps) → **Create App**.
2. Caso de uso **Other** → tipo **Business** → dê um nome e um e-mail de contato.
3. No painel, ache o produto **Instagram** → **Set up** (isso já configura
   "API setup with Instagram login").
4. Em **Instagram > API setup with Instagram login**, clique **Add account**
   e faça login com a conta do Instagram que você vai automatizar (só isso
   já a autoriza como conta de teste — não precisa fazer nada com token
   manualmente, o dashboard cuida disso).
5. Ainda nessa tela, vá em **3. Set up Instagram business login → Business
   login settings** e anote:
   - **Instagram App ID** → variável `IG_APP_ID`
   - **Instagram App Secret** → variável `IG_APP_SECRET`
6. Nesse mesmo painel de configurações, em **OAuth redirect URIs**, adicione
   (você vai preencher a URL de verdade depois do deploy, no Passo 4):
   `https://SEU-APP.onrender.com/auth/instagram/callback`

---

## Passo 3 — Subir o código pro GitHub

1. Crie um repositório em [github.com/new](https://github.com/new) (pode ser privado).
2. Use **"uploading an existing file"** e arraste todos os arquivos desta
   pasta (menos `.env` e `node_modules`, que não existem aqui mesmo).
3. **Commit changes**.

---

## Passo 4 — Deploy no Render

1. Crie uma conta em [render.com](https://render.com) (dá pra usar login do GitHub).
2. **New +** → **Web Service** → conecte o repositório que você criou.
3. Configure:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Antes de criar, gere os segredos que faltam. Localmente (ou no Shell do
   próprio Render, aba **Shell**, depois de o primeiro deploy subir):

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   → use o resultado como `SESSION_SECRET`.

   Escolha uma senha forte pra você mesmo e gere o hash (com Node.js
   instalado localmente — baixe em nodejs.org se não tiver — ou pelo Shell
   do Render depois do primeiro deploy, aba **Shell** do serviço):

   ```bash
   node scripts/hash-password.js "sua-senha-aqui"
   ```
   → copie o valor de `ADMIN_PASSWORD_HASH` que aparecer.

5. Em **Environment Variables**, adicione todas as chaves do `.env.example`:

   | Variável | Valor |
   |---|---|
   | `DATABASE_URL` | a string do Supabase (Passo 1) |
   | `ADMIN_EMAIL` | o e-mail que você vai usar pra logar no dashboard |
   | `ADMIN_PASSWORD_HASH` | o hash gerado acima |
   | `SESSION_SECRET` | a string aleatória gerada acima |
   | `IG_APP_ID` | do Passo 2 |
   | `IG_APP_SECRET` | do Passo 2 |
   | `IG_REDIRECT_URI` | `https://SEU-APP.onrender.com/auth/instagram/callback` |
   | `VERIFY_TOKEN` | invente uma senha, ex: `banana123` |
   | `POLL_SECRET` | invente outra senha, ex: `melancia456` |
   | `NODE_ENV` | `production` |

6. **Create Web Service** e aguarde o deploy. Copie a URL final (algo como
   `https://ig-automation-dashboard.onrender.com`).
7. Volte no painel da Meta (Passo 2.6) e no `IG_REDIRECT_URI` do Render, e
   confirme que ambos usam a URL real (não `SEU-APP`) — se precisar, edite e
   salve de novo (o Render republica sozinho quando você muda uma env var).

> **Sobre o plano gratuito:** o Render "dorme" o serviço após ~15 min sem
> tráfego. O Passo 6 abaixo (cron externo) minimiza isso, mas pode haver um
> atraso ocasional de até ~1 min na primeira resposta depois de um período
> parado. Pra eliminar isso de vez, dá pra trocar pro plano pago mais barato
> do Render — ainda bem mais em conta que o ManyChat.

---

## Passo 5 — Configurar o Webhook na Meta

1. No painel do App, vá em **Instagram > Configure webhooks**.
2. **Callback URL:** `https://SEU-APP.onrender.com/webhook/instagram`
3. **Verify Token:** o mesmo valor que você colocou em `VERIFY_TOKEN` no Render.
4. **Verify and Save**.
5. **Manage** → marque o campo **comments**.

Você **não** precisa rodar nenhum comando manual pra "inscrever" sua conta
nesse webhook — o dashboard faz isso sozinho, automaticamente, assim que
você clica em "Conectar Instagram" (Passo 7).

---

## Passo 6 — Manter o painel ativo e "vigiando" posts novos (cron externo)

Crie uma conta grátis em [cron-job.org](https://cron-job.org) (não pede
cartão) e configure uma tarefa que chama, a cada 5–10 minutos:

```
https://SEU-APP.onrender.com/internal/poll?token=SEU_POLL_SECRET
```

Isso faz três coisas ao mesmo tempo: mantém o serviço "acordado" no Render,
detecta quando você publica um post novo (pra resolver automações do tipo
"próxima publicação") e renova seu token de acesso automaticamente antes
dele vencer (a cada ~60 dias). Você não precisa fazer mais nada de manutenção
manual depois de configurar isso uma vez.

---

## Passo 7 — Usar o dashboard

1. Acesse `https://SEU-APP.onrender.com`, faça login com o `ADMIN_EMAIL` e a
   senha que você escolheu.
2. Clique **Conectar Instagram** e autorize com a conta profissional.
3. Clique **+ Nova automação**:
   - Escolha a publicação (uma específica da lista, a próxima que você
     publicar, ou todas).
   - Defina a palavra/frase-gatilho.
   - Escreva a mensagem que a pessoa recebe no direct.
4. Pronto — comente com a palavra-chave (de outra conta) pra testar. A
   resposta chega como mensagem direta em alguns segundos.
5. No dashboard você pode a qualquer momento: **editar**, **duplicar**,
   **pausar/ativar** ou **apagar** qualquer automação, e ver quantas
   interações (e eventuais erros) cada uma teve, clicando no número da
   coluna "Interações".

---

## Segurança

- Nunca compartilhe `IG_APP_SECRET`, `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`
  ou a `DATABASE_URL` — trate como senha.
- O login tem proteção simples contra tentativas repetidas (bloqueia por 5
  min após 5 tentativas erradas).
- Se desconfiar que algum segredo vazou, gere um novo (Render → Environment)
  e, no caso do `IG_APP_SECRET`, também o regenere no painel da Meta.

## Sobre automações em Stories

Stories funcionam de um jeito diferente de posts/reels na API do Instagram:
não existe "comentário público" em story — quem responde manda uma mensagem
direta, então automações de story **só enviam DM** (a seção de resposta
pública some do formulário quando você escolhe uma opção de story). Além
disso, uma story só pode ser escolhida enquanto estiver ativa (até 24h
depois de publicada); passado isso, ela simplesmente não existe mais pra
Meta, e a automação correspondente para de receber qualquer coisa.

## Limites da API que valem a pena saber

- A resposta por DM só pode ser enviada **uma vez** por comentário, e em até
  **7 dias** após o comentário ter sido feito.
- Como você só está automatizando a sua própria conta (adicionada como
  conta de teste no App), isso roda em "Standard Access" — não precisa do
  processo completo de revisão pública da Meta (App Review).

## Rodando os testes automatizados

Este projeto tem um teste de ponta a ponta (login, conectar conta, criar
automação, simular comentário, checar histórico, etc.) que roda sem precisar
de banco nem credenciais reais:

```bash
npm install
npm test
```
