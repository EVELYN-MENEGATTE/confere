# Confere

Conferência de pedidos em português. O painel web guarda a foto da etiqueta e sugere campos editáveis: destinatário, CEP, número do pedido, rastreio, chave de acesso da NF-e, impressão no UpSeller e plataforma. O leitor reconhece etiquetas da Amazon e da Shopee. A plataforma pode ser confirmada ou corrigida junto com os demais dados. O servidor também registra a data e a hora do cadastro.

## Cadastro em lote

1. Fotografe a etiqueta ou escolha a imagem no navegador. A foto é salva no servidor ao terminar a leitura, já no rascunho. Se fotografar novamente, a nova foto substitui a anterior. Você pode seguir sem foto e preencher os dados na conferência.
2. Tire fotos, grave vídeos ou envie os arquivos do produto. O envio para o servidor pode começar enquanto a etiqueta é lida. Remova os arquivos enviados por engano antes de prosseguir.
3. Toque em **Conferir pedido**, revise os campos destacados e escolha **Salvar e próxima** ou **Salvar e encerrar**. Quando a etiqueta anterior foi fotografada dentro do app, **Salvar e próxima** abre a câmera.

O pedido aparece na lista somente depois de salvo. Rascunhos abandonados e seus anexos expiram após 24 horas sem envio ou atualização. No navegador, a mesma aba pode recuperar o rascunho após recarregar a página.

## Testar o painel

Com Node.js 24, Python 3, FFmpeg, Tesseract, ImageMagick e libzbar instalados, execute:

```sh
npm run demo
```

Abra a porta 3000 no ambiente de desenvolvimento. O modo de demonstração usa pedidos fictícios e um banco isolado em `data/demo`. Use apenas dados fictícios na prévia. Para testar a câmera pelo celular, abra o painel por HTTPS. No Safari, você pode adicionar o painel à tela de início pelo menu Compartilhar.

## Hospedar o servidor

O projeto inclui Docker Compose com o servidor, o banco SQLite em volume persistente e HTTPS por Caddy. Em um servidor persistente com Docker Compose e portas 80 e 443 acessíveis, aponte o DNS do domínio para a máquina e crie um arquivo `.env` ao lado de `compose.yaml`:

```dotenv
CONFERE_DOMAIN=pedidos.seudominio.com.br
CONFERE_TOKEN=substitua_por_uma_chave_aleatoria_longa
```

Gere uma chave própria com `openssl rand -hex 32`. Execute `docker compose up -d --build`. Use o endereço HTTPS e a mesma chave no navegador e no iPhone. A instalação é de uso individual e usa uma única chave compartilhada pelos dispositivos. A chave fica no Keychain no iPhone e o navegador recebe uma sessão de oito horas.

Para executar sem Docker, configure `CONFERE_TOKEN`, rode `npm start` e coloque o serviço atrás do seu proxy HTTPS. `CONFERE_DATA` define o diretório persistente. O servidor inclui o modelo português [tessdata_best 4.1.0](https://github.com/tesseract-ocr/tessdata_best/tree/4.1.0), sob licença Apache 2.0 em `server/tessdata/LICENSE`. A leitura roda no próprio servidor.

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
- A chave **Apagar após 60 dias** vale para cada pedido e pode ser desligada no formulário antes da expiração. O prazo começa no cadastro. Ao expirar, o pedido deixa de aparecer imediatamente. O servidor apaga o registro e os arquivos ao iniciar e na checagem periódica a cada minuto. Cópias de segurança externas têm a retenção definida pelo administrador do servidor.
- O OCR e a leitura de QR code acontecem no servidor. A etapa funciona melhor com uma foto nítida da etiqueta inteira, sem reflexos. Abra a foto salva para conferir qualquer informação ausente. A transcrição integral é usada em memória para localizar os campos durante a leitura web.
