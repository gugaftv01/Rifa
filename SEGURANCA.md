# Segurança do site da Chá Rifa

## Área do organizador (painel ADM)
- Endereço: **https://rifa-gugaftv.web.app/admin**. Não existe link para ele no site público e ele não aparece no Google.
- Entrada **só com conta Google** (botão "Entrar com Google"). Não existe campo de senha no painel nem senha escrita no código; a senha e a verificação em duas etapas são as da própria conta Google.
- Quem abre o endereço vê só o botão. O painel (abas, dados, telas) só é montado depois que o banco confirma que a conta está na coleção `admins` (pelo código da conta, o UID).
- Conta Google que não está em `admins`: aparece "Esta conta não tem acesso" e ela é desconectada na hora.
- As regras do banco exigem as duas coisas para qualquer dado privado: login **com Google** e a conta em `admins`. Mesmo uma conta de e-mail e senha antiga que esteja em `admins` não lê nem altera nada.
- **Aba Segurança:** mostra as últimas entradas no painel (data e aparelho).
- **Saída automática:** depois de 12 horas sem usar o painel, ele pede o login de novo.

## Banco de dados (Cloud Firestore, projeto `rifa-gugaftv`)
Regras no arquivo `firestore.rules`, testadas automaticamente (`cd tests && npm test`):
- `config`, `rifas` e o status dos números: **todo mundo vê**; **só o ADM altera**.
- Números: o visitante só consegue **criar** a reserva de um número livre. Se o número já existe, a gravação é recusada, então ninguém compra o mesmo número duas vezes.
- `reservas` (nome e WhatsApp de quem comprou): **só o ADM lê**.
- `acessos`: registro de cada entrada do ADM; só ele grava e lê.
- `tentativas`: registro antigo de senhas erradas (do login com e-mail e senha). Ninguém grava mais; só o ADM lê e apaga.
- `privado`: lista de quem cobra (Guga e Marcela) usada no painel; só o ADM lê e grava. Os mesmos nomes e telefones também ficam em `config/site.contatos`, que é público, para os botões "Enviar para…" do site.
- `admins`: ninguém consegue se cadastrar como ADM pelo site; só pelo console do Firebase.
- Qualquer outro caminho: fechado.

**Atenção:** tudo que está nas rifas e na página inicial (textos, prêmios, Pix, WhatsApp, fotos) é público. Nunca coloque dados pessoais de compradores nesses campos.

## Proteções do site
- **Regra de conteúdo (CSP):** o site só carrega código dele mesmo e só se conecta aos endereços do Firebase.
  Só a página do painel (`/admin`) libera também o necessário para a janelinha do login com Google
  (`apis.google.com`, `accounts.google.com` e `rifa-gugaftv.firebaseapp.com`).
- **Bibliotecas do Firebase dentro do site** (`public/vendor/firebase/13.4.0/`): são cópias idênticas às oficiais do Google, conferidas byte a byte. Assim o site não depende de código vindo de fora.
- O painel não pode ser aberto dentro de outro site (proteção contra clique falso).
- Todo texto digitado por visitantes é tratado como texto, nunca como código.

## Para adicionar outro administrador
1. A pessoa abre o painel e toca em **Entrar com Google** com a conta Google dela.
   Ela vai ver "Esta conta não tem acesso" (normal: ainda não é ADM).
   Se o projeto estiver com a criação de contas desligada, ligue antes em
   Firebase Console → Authentication → Configurações → **Ações do usuário** → "Ativar criação (inscrição)"
   e desligue de novo depois deste passo.
2. Firebase Console → Authentication → Usuários: copie o **UID** da conta (a que tem o ícone do Google).
3. Firestore → coleção `admins` → **Adicionar documento** com o ID igual ao UID.

Para tirar o acesso, apague o documento dessa pessoa em `admins`.

## Backup
No painel: **Segurança → Baixar backup completo**. O arquivo tem nome e WhatsApp dos compradores: guarde em lugar seguro.

## O que só pode ser feito no console (pelo dono do projeto)
- **Limitar a chave do Firebase ao site:** Google Cloud Console → APIs e serviços → Credenciais → chave "Browser key".
  Em "Restrições de aplicativo", escolha **Referenciadores HTTP** e adicione `https://rifa-gugaftv.web.app/*` e
  `https://rifa-gugaftv.firebaseapp.com/*`. Se o site for para outro endereço, adicione esse endereço também.
- **Login com Google:** Firebase Console → Authentication → Método de login: **Google** ativado e
  **E-mail/senha** desativado (o painel não usa mais senha).

## Revisão de 30/11/2026
- Cadastro de contas novas desligado no Firebase Auth (só o ADM existente entra).
- Política de senha: 8+ caracteres, maiúscula, minúscula e número.
- Chave do Firebase restrita aos endereços do site (charifa.guga-sites.com.br, rifa-gugaftv.web.app,
  rifa-gugaftv.firebaseapp.com e o servidor de testes local) e só às APIs Firestore e Login.
  Se um dia usar outro domínio, ele precisa ser adicionado na chave (Google Cloud → APIs e serviços → Credenciais).
- Modo de teste (?emulador) só funciona no computador local.
- Cabeçalhos: HSTS, X-Frame-Options, Permissions-Policy, COOP e CSP sem scripts de fora.
