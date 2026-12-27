# Sinaleira

**Abrir o app: https://sinaleira.vercel.app**

Navegação para Porto Alegre com o tempo de cada sinaleira em pé no mapa, no lugar onde ela fica.

A cidade inteira está no projeto: ruas, prédios, 8.586 números de casa conhecidos e as 1.555 sinaleiras do cadastro da EPTC, em 1.283 cruzamentos.

A EPTC não publica os tempos dos semáforos. O app aprende o ciclo com as passagens de quem dirige e só mostra cor quando a previsão passou em teste.

O mapa também vai até Jurerê Internacional, em Florianópolis: 480 km pela Freeway e pela BR-101, ida e volta, com o preço de cada pedágio, polícia rodoviária, túneis, pontes, postos, radares e telefones de socorro.

## Rodar

Precisa do Node 22.18 ou mais novo. Não precisa instalar banco: sem `DATABASE_URL`, usa um Postgres embutido em `.data/db`.

```bash
npm install
node tools/import-signals.ts                # cadastro da EPTC que já vem no projeto
npm run build
npm run api                                 # http://localhost:8787
```

O site no ar é montado pela Vercel a partir do `main` deste repositório, com as regras de `vercel.json`. Enviar para `main` não atualiza o site sozinho: é preciso pedir uma nova montagem na Vercel, ou ligar o GitHub à conta de lá.

Sem servidor também funciona: `npm run build:solo -w @sinaleira/web` gera um site em `apps/web/dist-solo`, que pode ir para qualquer hospedagem com https. Nele a localização é real, os tempos são aprendidos só com as passagens daquele aparelho e nada sai dele.

Abra `http://localhost:8787/#simulacao` para ver tudo funcionando sem dados: ruas e sinaleiras reais, tempos inventados e avisados na tela. `npm run build:demo -w @sinaleira/web` gera a mesma simulação em uma pasta solta.

O celular só libera GPS em endereço `https`. Para testar na rua, publique o app ou use um túnel com https.

Em produção: `NODE_ENV=production`, `DATABASE_URL` (Postgres com PostGIS), `APP_SECRET` e, se quiser a administração, `ADMIN_TOKEN`.

## Partes

| Pasta | O que faz |
| --- | --- |
| `packages/engine` | Encaixa o GPS na rua certa (`match.ts`). Detecta passagem e parada no GPS, estima o ciclo, prevê, decide se pode mostrar, traça rotas e calcula com que cor você chega |
| `apps/api` | Fastify, PostGIS, WebSocket, limite por aparelho, administração |
| `apps/web` | App instalável com MapLibre. O mapa é do próprio projeto, sem serviço de fora |
| `data` | Sinaleiras e radares da EPTC, preços dos pedágios com data e fonte, lista de lugares |
| `tools` | Geração do mapa, importação, validação e testes no navegador |

## Regra de publicação

Fica em `packages/engine/src/assess.ts`, no objeto `GATE`. Só há cor quando:

- há 12 passagens ou mais, em 3 dias ou mais;
- um único ciclo explica os dados, com 95% de certeza;
- a abertura está definida em até ±4 s;
- os testes em dias que o modelo não viu acertam, com limite inferior de 80%;
- a última passagem tem até 14 dias.

O verde nunca é contado até o fim: 4 s são descontados pelo amarelo, e nos últimos 5 s o app diz "Prepare para parar".

## Localização

`packages/engine/src/match.ts` guarda várias hipóteses de rua ao mesmo tempo e pesa distância, rumo, mão de direção e se dava para chegar ali andando. Com a rota ativa, ela pesa a favor.

- Leitura impossível (reflexo em prédio) é descartada.
- Parado na sinaleira, o erro do GPS se repete e não muda a rua.
- Sem sinal, o carro segue pela rua por até 30 s. Em túnel de rodovia, até sair do outro lado.
- Erro acima de 65 m (computador, Wi-Fi) não é encaixado em rua: aparece o círculo e o botão para corrigir.

`node tools/validate-gps.ts` mede tudo isso em rotas reais com GPS ruim simulado. Falta medir com celular na rua.

## Estrada até Jurerê

`tools/build_road.py` tira a malha de rodovias, saídas, túneis e pontes do OpenStreetMap e emenda na da cidade, no ponto exato em que a Freeway sai de Porto Alegre. É uma malha só: rota, encaixe do GPS e recálculo funcionam na viagem toda.

| O quê | De onde |
| --- | --- |
| Preço e lugar dos 8 pedágios | `data/pedagios.json`, com fonte e data de cada tarifa. Conferido em 27/12/2026 |
| Radares | Cadastro da ANTT de outubro de 2026. Só os ativos e da pista principal |
| Polícia, postos, eletropostos, bases | OpenStreetMap |
| Túneis e pontes | Medidos na própria malha |
| Mar e lagoas | GSHHG. Erra cerca de 100 m na beira da praia |

- **Preço muda.** O reajuste é anual em cada concessionária. Ao mudar, edite `data/pedagios.json`, inclusive `conferido`, e rode a ferramenta de novo.
- A rota bate com a do Valhalla: 479,7 km contra 481,3 km.
- O tempo é o ritmo da via. Não conta fila, obra, acidente nem parada.
- Posto e eletroposto só aparecem do lado da pista em que você está. Horário e preço de combustível não aparecem: não há fonte aberta.
- Fora da faixa da rodovia e da ilha, as cidades do caminho não têm ruas no mapa.
- No norte da ilha entram todas as ruas. No resto de Florianópolis, só as principais.
- "Guardar o mapa" baixa cerca de 6 MB para usar sem sinal.

## Suposições ainda não medidas na rua

- O ciclo recomeça no mesmo ponto todo dia.
- Os planos trocam às 6h, 9h, 11h30, 14h, 17h e 20h.
- A linha de retenção fica a 12 m do centro do cruzamento, e o amarelo dura 4 s.
- Fila arranca a 5 m/s, com 2 s de reação do primeiro carro.

Se alguma estiver errada em um cruzamento, o esperado é a previsão não ser publicada ali. O piloto existe para confirmar isso.

## Limites conhecidos

- Conversão à esquerda com fase própria é descartada, não prevista.
- Com a tela apagada, o navegador para de ler o GPS. Coleta em segundo plano exige o app nativo.
- O aviso ao vivo funciona em um processo. Para vários, falta um canal comum, como o Redis.
- A base de ruas da cidade é do OpenStreetMap de maio de 2024; a da estrada, de dezembro de 2026. Para atualizar, rode `tools/build_city.py` com um recorte novo.
- Número de casa que não está na base é estimado pela distância na rua, e o app avisa que a posição é aproximada.
- Radares municipais são os 84 ativos no cadastro da EPTC de novembro de 2026; os 4 de rodovia vêm do OpenStreetMap. Radar móvel não aparece.
- Relato de acidente e trânsito entre motoristas exige o servidor no ar.
- O tempo de viagem não conta trânsito: falta uma fonte ao vivo.
- A importação pelo Overpass foi testada com resposta simulada, não com o serviço real.

## Testes

```bash
npm test             # motor, rotas, busca e API
npm run typecheck
node tools/e2e.ts               # app com servidor no Chrome, depois de npm run build
node tools/e2e.ts --app solo    # site sem servidor, depois de build:solo
```

`TEST_DATABASE_URL` faz os testes da API usarem um Postgres de verdade, em um banco vazio.

## Dados e licenças

Mapa: © colaboradores do OpenStreetMap, licença ODbL. Sinaleiras e radares: EPTC, dados abertos de Porto Alegre, uso livre com citação da fonte. Os dois créditos precisam continuar visíveis no app. Os cadastros foram copiados do projeto [sim-poa](https://github.com/rlueder/sim-poa), licença MIT, © 2026 Rafael Lüder.

Estrada até Jurerê: malha, lugares e postos do OpenStreetMap (ODbL), nos pacotes do Valhalla de [andorinha](https://github.com/murkiriel/andorinha) e [valhalla-tiles-brasil](https://github.com/mrocha-montes/valhalla-tiles-brasil). Radares e praças de pedágio: dados abertos da ANTT (CC BY). Coordenadas das praças: [SEM-PARAR-PEDAGIOS](https://github.com/Sem-Parar/SEM-PARAR-PEDAGIOS) (CC BY 4.0). Litoral: GSHHG 2.3 (LGPL), Wessel e Smith.
