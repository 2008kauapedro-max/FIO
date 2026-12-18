# FIO na Play Store (Android)

O app da Play Store é o próprio site do FIO dentro de um app Android de verdade
(Trusted Web Activity). Toda atualização do site já chega no app, sem mandar versão nova.

Dados fixos do app (não mudar depois de publicar):

| Campo | Valor |
|---|---|
| Nome | FIO |
| Package ID | `com.usefio.app` |
| Endereço | `https://usefio.vercel.app` |
| URL de início | `/login?app=android` |
| Política de privacidade | https://usefio.vercel.app/privacidade |
| Excluir conta | https://usefio.vercel.app/excluir-conta |

## 1. Gerar o app (PWABuilder, no navegador)

1. Abra https://www.pwabuilder.com e cole `https://usefio.vercel.app`.
2. Clique em **Package for stores** → **Android** → **Generate Package** (opções).
3. Preencha: Package ID `com.usefio.app`, App name `FIO`, Launcher name `FIO`,
   Start URL `/login?app=android`, Notifications: **ligado** (notification delegation).
4. Signing key: **Create new**. Baixe o .zip.
5. GUARDE o .zip em 2 lugares (pen drive + Google Drive). Dentro dele tem `signing.keystore`
   e `signing-key-info.txt`. Se perder, não dá mais para atualizar o app. Não mande para ninguém.

## 2. Play Console

1. Crie a conta em https://play.google.com/console (pessoal, US$ 25, documento).
2. **Criar app** → nome FIO, idioma Português (Brasil), App, Gratuito.
3. **Teste → Teste fechado** → crie a faixa, envie o arquivo `.aab` do zip.
4. Em **Testadores**, adicione os e-mails Google (mínimo 12, ideal 15 a 20).
5. Depois de enviar, vá em **Configuração → Integridade do app → Assinatura do app** e copie
   a "Impressão digital do certificado SHA-256". Mande para o Claude (não é segredo):
   ele coloca em `public/.well-known/assetlinks.json` e publica. Sem isso o app abre com barra de endereço.

## 3. Formulários da loja

- Categoria: **Empresa** (Business). Sem anúncios.
- Público-alvo: 18 anos ou mais.
- Segurança dos dados: coleta nome, e-mail, telefone, fotos e atividade no app; criptografado em
  trânsito; não vende dados; usuário pode pedir exclusão (link acima).
- Acesso ao app para revisão: crie uma conta de teste (cliente) e informe e-mail/senha no formulário.

## 4. Os 14 dias

Os testadores entram pelo link do teste fechado, instalam e abrem o app de verdade.
Ninguém pode sair do teste antes de 14 dias seguidos. Depois, em **Painel → Solicitar acesso à produção**.

## Pagamentos

Dentro do app Android a contratação/pagamento do plano FIO fica escondida (regra do Google:
assinatura digital vendida dentro do app teria que usar o faturamento do Google).
O dono assina pelo site. Cobranças de serviços da barbearia (corte etc.) não entram nessa regra.
