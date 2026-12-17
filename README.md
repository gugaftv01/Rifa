# Rifa

Chá Rifa em formato de cartaz: foto do casal ao fundo, cartela de corações (8 cartelas
independentes de 100 números), reservas em tempo real e painel administrativo.
Hospedado no Firebase (projeto `rifa-gugaftv`). Veja também o [SEGURANCA.md](SEGURANCA.md).

- **Site:** https://rifa-gugaftv.web.app
- **Painel ADM:** https://rifa-gugaftv.web.app/admin (não há link no site público)

## Como funciona

| Parte | Tecnologia |
|---|---|
| Páginas | HTML/CSS/JS puros em `public/` (sem etapa de build) |
| Banco de dados | Cloud Firestore (`southamerica-east1`), atualização em tempo real |
| Login do ADM | Firebase Authentication, **só com conta Google** (sem e-mail e senha) |
| Segurança | Regras do Firestore em `firestore.rules`, verificadas no servidor do Google |

### Dados no Firestore

| Caminho | Conteúdo | Quem lê | Quem grava |
|---|---|---|---|
| `config/site` | título, nomes, aviso do sorteio, foto de fundo, Pix, WhatsApp | todos | ADM |
| `rifas/{rifaId}` | nome, prêmio, valor, primeiro número e quantidade (ex.: 101 a 200) | todos | ADM |
| `rifas/{rifaId}/numeros/{n}` | status público do número (sem dados pessoais) | todos | visitante cria (nunca sobrescreve); ADM altera |
| `reservas/{rifaId}_{n}` | nome e WhatsApp do comprador | só ADM | visitante cria junto com o número; ADM altera |
| `admins/{uid}` | quem é administrador | o próprio usuário | só pelo console do Firebase |

Número sem documento em `numeros` = **disponível** (coração preto). Com documento =
**vendido/reservado** (coração com X vermelho). Os números escolhidos pelo visitante ficam em vermelho.

### Por que não dá para reservar o mesmo número duas vezes

O visitante só tem permissão para **criar** o documento do número. Se o número já existe,
a gravação vira uma "atualização", que as regras negam. O Firestore processa uma gravação
de cada vez por documento, então, quando duas pessoas clicam juntas, só uma consegue.

## Administração

- **Resumo:** vendidos, reservados, disponíveis e valores por rifa.
- **Números:** toque num número para vender, reservar, confirmar pagamento ou liberar.
- **Reservas:** lista com nome e WhatsApp, filtros e exportação CSV.
- **Rifas:** criar, editar (prêmios, valor, quantidade de números, data, imagem), ocultar ou excluir.
- **Página inicial:** título, nomes, aviso do sorteio, foto de fundo, Pix e WhatsApp.
- **Conta:** mostra com qual conta Google você entrou e quem cobra pelo WhatsApp.

### Criar um administrador

1. A pessoa abre o painel e toca em **Entrar com Google** com a conta Google dela.
   Ela vai ver "Esta conta não tem acesso" (normal: ainda não é ADM).
   Se o projeto estiver com a criação de contas desligada, ligue antes em
   Firebase Console → Authentication → Configurações → **Ações do usuário** → "Ativar criação (inscrição)"
   e desligue de novo depois deste passo.
2. Firebase Console → Authentication → Usuários: copie o **UID** da conta (a que tem o ícone do Google).
3. Firestore → coleção `admins` → **Adicionar documento** com o ID igual ao UID
   (campo `email` com o e-mail, só para referência).

Para remover o acesso, apague o documento em `admins`.

## Testes

Precisa de Node 20+ e Java (para os emuladores do Firebase).

```bash
cd tests
npm install
npm test        # regras de segurança (11 testes)
npm run e2e     # site completo no navegador contra os emuladores (20 verificações)
npm run smoke   # verificação SOMENTE LEITURA do banco de produção
```

`npm test` e `npm run e2e` usam emuladores locais e **não tocam no banco de produção**.
`npm run smoke` lê o banco real, mas não grava nada.

## Publicar

```bash
cd tests && npx firebase deploy --only firestore,hosting,auth --project rifa-gugaftv
```

O `auth` do `firebase.json` deixa o login por e-mail e senha **desligado**. Antes de publicar,
confira que o login com **Google** está ativado (Firebase Console → Authentication → Método de login)
e que a sua conta Google está em `admins`; senão ninguém consegue entrar no painel.

## Limitações conhecidas (plano gratuito Spark)

- Reservas não expiram sozinhas: libere pelo painel os números não pagos.
- As imagens enviadas pelo painel ficam guardadas no próprio Firestore (otimizadas no
  navegador para caber no limite de 1 MB por documento), porque o Cloud Storage exige o plano pago.
