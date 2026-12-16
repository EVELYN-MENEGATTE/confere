# Confere

Conferência de pedidos em português. O painel web guarda a foto da etiqueta e sugere campos editáveis: destinatário, CEP, número do pedido, rastreio, chave de acesso da NF-e, impressão no UpSeller e plataforma. O leitor reconhece etiquetas da Amazon, da Shopee e do Mercado Livre. A plataforma pode ser confirmada ou corrigida junto com os demais dados. O servidor também registra a data e a hora do cadastro.

## Cadastro em lote

1. Fotografe a etiqueta ou escolha a imagem no navegador. A foto é enviada quando você salva a conferência. Se fotografar novamente, a nova foto substitui a imagem em revisão. Você pode seguir sem foto e preencher os dados na conferência.
2. Tire fotos, grave vídeos ou envie os arquivos do produto. O envio para o servidor pode começar enquanto a etiqueta é lida. Remova os arquivos enviados por engano antes de prosseguir.
3. Toque em **Conferir pedido**, revise os campos destacados e escolha **Salvar e próxima** ou **Salvar e encerrar**. Quando a etiqueta anterior foi fotografada dentro do app, **Salvar e próxima** abre a câmera.

O pedido aparece na lista depois de salvo. Se houver campos em branco, ele aparece em **Pendentes**. O Confere tenta uma segunda leitura sem bloquear a conferência. Rascunhos abandonados e seus anexos expiram após 24 horas sem envio ou atualização. A mesma aba pode recuperar o rascunho após recarregar a página. A foto da etiqueta que ainda estava em revisão precisa ser selecionada novamente.

## Testar o painel

Com Node.js 24, Python 3 com ReportLab, Pillow e fontes DejaVu, FFmpeg, Tesseract, ImageMagick e libzbar instalados, execute:

```sh
npm run demo
```

Abra a porta 3000 no ambiente de desenvolvimento. O modo de demonstração usa pedidos fictícios e um banco isolado em `data/demo`. Use apenas dados fictícios na prévia. Para testar a câmera pelo celular, abra o painel por HTTPS. No Safari, você pode adicionar o painel à tela de início pelo menu Compartilhar.

## Hospedar no Cloudflare Free

O Worker em `cloudflare/worker.mjs` atende o painel web. No Cloudflare, a leitura da etiqueta, a compressão e o PDF são processados no navegador. Os pedidos, os anexos e as sessões ficam em um Durable Object com SQLite. O navegador usa a memória durante o processamento e o envio. A versão Docker usa os utilitários do servidor.

- O Worker usa a classe `ConfereOrders` com o binding `ORDERS`. Ao criar o Worker, inclua a migração `v1` com `new_sqlite_classes: ["ConfereOrders"]` e publique `worker.mjs` e `orders.mjs` como módulos ES. Em atualizações, mantenha o mesmo Durable Object para preservar os registros.
- Defina `CONFERE_REVISION` com o commit publicado no GitHub, `CONFERE_USER` com o usuário definido pelo administrador e `CONFERE_PASSWORD` como segredo do Worker. O Worker serve os arquivos web do commit configurado, com cache, e encaminha apenas os caminhos públicos fixos. A API exige sessão.
- A retenção de 60 dias é marcada por padrão. Os pedidos expiram na data calculada e uma tarefa horária remove os registros e os anexos vencidos. Rascunhos expiram após 24 horas de inatividade.
- A versão gratuita reserva até 850 MB para anexos. Cada foto pode ter até 12 MB e cada vídeo até 90 MB. O limite total de espaço e as cotas do Cloudflare Free se aplicam ao conjunto de pedidos. O navegador comprime os vídeos gravados no painel e tenta converter os vídeos importados em navegadores com suporte a WebCodecs.
- Defina `SUPABASE_URL` e salve `SUPABASE_SECRET_KEY` como segredo do Worker para armazenar novas mídias no Supabase. A configuração também aceita `SUPABASE_SERVICE_ROLE_KEY` para uma chave legada. O primeiro envio cria o bucket privado `confere-media` se ele ainda não existir. Para escolher outro bucket privado, defina `SUPABASE_BUCKET`.
- Com o Supabase configurado, cada vídeo pode ter até 50 MB. O Worker continua autorizando a visualização dos arquivos pelo login do Confere. A limpeza horária remove os objetos vencidos do bucket. Mantenha as credenciais do mesmo projeto e bucket para preservar o acesso às mídias já gravadas nele. Os arquivos anteriormente gravados no Cloudflare continuam acessíveis.

### Publicação pela branch principal

Em **Settings → Builds** do Worker `confere`, conecte `EVELYN-MENEGATTE/confere` e selecione `main` como branch de produção. Use `node cloudflare/deploy.mjs` como comando de deploy e deixe o comando de build vazio. O Cloudflare Builds deve fornecer `CLOUDFLARE_ACCOUNT_ID` e `CLOUDFLARE_API_TOKEN` com acesso de escrita ao Worker. O script exige que o vínculo com o banco e o segredo do login já existam, preserva ambos e atualiza a revisão servida para o commit do build.

## Hospedar com Docker

O projeto inclui Docker Compose com o servidor, banco SQLite em volume persistente e HTTPS por Caddy. Aponte o DNS do seu domínio para o servidor e copie `.env.example` para `.env`. Preencha `CONFERE_DOMAIN`, `CONFERE_USER` e `CONFERE_PASSWORD` com uma senha forte, depois execute `docker compose up -d --build`.

O painel tem uma conta definida pelo administrador e nenhuma tela de cadastro. A sessão dura oito horas. Use `CONFERE_TOKEN` apenas se precisar conectar a versão nativa existente ou outro cliente que use a API. Gere essa chave com `openssl rand -hex 32`. Uma instalação que ainda use somente `CONFERE_TOKEN` pode acessar o painel pela chave até configurar usuário e senha.

Para executar sem Docker, defina as variáveis no ambiente, rode `npm start` e use um proxy HTTPS. `CONFERE_DATA` define o diretório persistente. O servidor inclui o modelo português [tessdata_best 4.1.0](https://github.com/tesseract-ocr/tessdata_best/tree/4.1.0), sob licença Apache 2.0 em `server/tessdata/LICENSE`.

### Sincronizar mídias do computador com o Supabase

1. Adicione `SUPABASE_URL` e `SUPABASE_SECRET_KEY` ao `.env`. Para projetos com chave legada, use `SUPABASE_SERVICE_ROLE_KEY` no lugar da chave secreta. Essas chaves ficam no servidor.
2. Inicie o servidor com `docker compose up -d --build`. Para acessar do próprio computador, você pode definir `CONFERE_DOMAIN=http://localhost` no `.env` e abrir `http://localhost`. O Confere cria o bucket privado `confere-media` quando precisar enviar o primeiro arquivo. Você pode escolher outro bucket privado com `SUPABASE_BUCKET`.
3. Fotos, etiquetas e vídeos são guardados no computador. Se o diretório local estiver indisponível ou sem espaço, o servidor envia o arquivo ao Supabase. Enquanto o Confere estiver rodando, ele verifica as cópias a cada minuto e tenta enviar ou baixar as que estiverem faltando. As mídias de pedidos anteriores entram nessa verificação. O prazo para exclusão vale para as duas cópias.

O banco de pedidos e o espaço temporário de processamento precisam continuar disponíveis no computador. Para separar a capacidade das mídias da capacidade do banco, crie um diretório gravável pelo contêiner em outro disco, defina `CONFERE_MEDIA_PATH` no `.env` e inicie com `docker compose -f compose.yaml -f compose.media.yaml up -d --build`. Em uma instalação preexistente, copie as mídias locais para o novo diretório antes de trocar o caminho. Sem Docker, a variável equivalente é `CONFERE_MEDIA_DIR`.

O bucket e o projeto precisam admitir o tamanho dos vídeos enviados. Use o mesmo projeto e bucket ao trocar as credenciais de uma instalação que já enviou arquivos. O banco SQLite desta instalação relaciona os pedidos às mídias que ela sincroniza. A instalação Cloudflare tem seu próprio banco de pedidos.

### Exportar a conferência

Abra um pedido salvo e escolha **Baixar PDF**. O relatório reúne os dados do pedido, a data do cadastro e a da exportação, a etiqueta e as fotos anexadas em uma página A4. O fuso padrão é `America/Sao_Paulo` e pode ser configurado em `CONFERE_TIME_ZONE`.

## Instalar no iPhone

O projeto requer iOS 17 ou posterior e Xcode 16 ou posterior. Para instalar diretamente em um iPhone próprio:

1. Abra `ios/Confere.xcodeproj` no Xcode em um Mac.
2. Em **Signing & Capabilities**, escolha sua equipe e um Bundle Identifier disponível. Adicione sua Conta Apple no Xcode se necessário.
3. Conecte o iPhone, selecione-o como destino e clique em **Run**. O iPhone pode solicitar a ativação do Modo de Desenvolvedor. Com equipe pessoal, a instalação de desenvolvimento pode exigir nova assinatura depois de sete dias.
4. Abra o Confere e informe o endereço HTTPS e a chave de acesso do servidor.

Para exportar um IPA fora da App Store, registre o iPhone na sua equipe do Apple Developer Program e execute:

```sh
./ios/exportar-ipa.sh SEU_TEAM_ID br.com.seudominio.confere
```

O IPA assinado sai em `ios/Build/IPA`. Instale no dispositivo registrado pelo Xcode (**Window → Devices and Simulators**) ou Apple Configurator. Para TestFlight, use **Product → Archive**, distribua pelo App Store Connect e adicione o testador. TestFlight dispensa publicar na App Store e requer uma equipe com acesso ao App Store Connect.

## Arquivos e retenção

- A câmera captura dentro do app. Uma captura do iPhone não é gravada no app Fotos. Imagens e vídeos capturados no painel web usam a câmera do navegador. Quando você escolhe um arquivo existente, o original continua no seu dispositivo.
- Fotos são codificadas em JPEG com a resolução em pixels preservada. O compressor tenta chegar abaixo de 1 MB, com variação conforme os detalhes da imagem. Vídeos são convertidos em MP4/H.264, com resolução limitada à faixa de Full HD em capturas nativas e lado maior de até 1920 pixels no servidor.
- O app usa memória para as fotos. Usa arquivos temporários durante o envio e a reprodução de vídeos e os remove ao terminar. Uma nova abertura do app limpa temporários remanescentes de uma interrupção. O servidor remove o arquivo recebido após concluir ou falhar a compressão, e só mantém o anexo final.
- Você pode anexar quantas fotos e vídeos precisar, conforme o espaço do servidor. O tamanho máximo por envio é 40 MB para foto, 2 GB para vídeo e 30 MB para foto usada na leitura da etiqueta. Cada arquivo é processado individualmente.
- A opção **Apagar após 60 dias** já vem marcada nos novos pedidos web. Você pode desligá-la na conferência ou editar a configuração de um pedido salvo antes da expiração. O prazo começa no cadastro. Ao expirar, o pedido deixa de aparecer imediatamente. O servidor apaga o registro e os arquivos ao iniciar e na checagem periódica a cada minuto. Cópias de segurança externas têm a retenção definida pelo administrador do servidor.
- A leitura funciona melhor com uma foto nítida da etiqueta inteira, sem reflexos. Na versão Cloudflare, o navegador lê o QR code, o código de barras e o texto. Na versão Docker, a leitura do texto é feita pela API do servidor. A transcrição integral é usada em memória para localizar os campos durante a leitura web.
