# Ferramentas

Rode da raiz do projeto. Saída grande vai para `.data/`.

| Ferramenta | O que faz | Exemplo |
| --- | --- | --- |
| `build_city.py` | Gera o mapa da cidade inteira (rotas, busca e desenho) de um recorte `.osm.pbf`. Precisa de `osmium` e `shapely` (pip) e do programa `tippecanoe`. Leva 1 minuto | `python3 tools/build_city.py --osm metro.osm.pbf --limite limite.gpkg --paradas stops.json` |
| `build_road.py` | Gera a estrada de Porto Alegre a Jurerê: malha emendada na da cidade, desenho, pedágios, radares, polícia, postos, túneis. Precisa de `pyvalhalla` e `tippecanoe`. Leva 1 minuto. Os arquivos de entrada estão no começo do script | `python3 tools/build_road.py --malha tiles/ --lugares places-rs.sqlite places-sc.sqlite --radares antt.csv --litoral basemap_data/` |
| `build-glyphs.ts` | Gera as letras do mapa a partir da fonte Overpass | `node tools/build-glyphs.ts` |
| `import-signals.ts` | Põe as sinaleiras no banco: cadastro da EPTC, OpenStreetMap ou arquivo | `node tools/import-signals.ts --source eptc` |
| `validate-engine.ts` | Mede o motor contra semáforos simulados com gabarito | `node tools/validate-engine.ts --signals 30 --counts 30,60` |
| `validate-gps.ts` | Mede o erro da localização em rotas reais, com GPS ruim simulado: cru contra o rastreador do app | `node tools/validate-gps.ts --routes 25 --sigma 5,10 --worst 1` |
| `e2e.ts` | Abre o app real no Chrome, com cadastro da EPTC e GPS sobre a rota, confere o fluxo e salva telas. `--app solo` testa o site sem servidor; `--only estrada`, só a viagem | `node tools/e2e.ts --app solo --shots .data/e2e` |
| `shot-demo.ts` | Abre a simulação, busca, compara rotas, dirige e salva telas de qualquer tamanho e tema. `--km` abre a lista da estrada e pula para quilômetros da viagem | `node tools/shot-demo.ts --theme night --to "avenida otto niemeyer 1000" --swap yes --drive 10,40` |

## Lições

- `import-signals`: o banco embutido só abre em um processo. Pare a API antes.
- `import-signals`: GeoJSON da prefeitura pode vir em metros. A ferramenta recusa; converta para EPSG:4326.
- `validate-engine`: 100 sinais com 6 quantidades leva cerca de 5 minutos. Use 30 para conferência rápida.
- `e2e`: o MapLibre 6 precisa de `setWorkerUrl` no build. Sem isso, o mapa fica vazio só depois de compilado.
- `build_city`: o campo `minzoom` do tippecanoe 2.49 descarta quase tudo. O filtro `-j` por zoom faz o mesmo papel. Use `-q`: o progresso enche a saída.
- `build_city`: blocos vizinhos vão juntos em pacotes de 600 KB. Com um arquivo por bloco eram 532 pedidos.
- `build_city`: confira se o lugar novo fica dentro da cidade. O teste de busca pegou um Parcão de Cachoeirinha.
- `shot-demo`: no servidor sem placa de vídeo o mapa anda devagar. Use rota curta com `--finish yes`.
- MapLibre 6: imagem criada sob demanda usa `setMissingStyleImageResolver`. O evento `styleimagemissing` chega tarde.
- MapLibre 6: `idle` pode nunca vir em mapa que muda toda hora. Para tirar a tela de carregamento, use `load`.
- `validate-gps`: o que mais errava a rua era o carro parado. O erro do GPS se repete, e contar cada leitura como prova nova trocava a rua.
- `e2e`: `Emulation.setGeolocationOverride` aceita velocidade e rumo. O `setGeolocation` do Playwright não.
- A página do Claude bloqueia localização e service worker. GPS só em endereço próprio com https, ou em `localhost`.
- Publicar: envie para `main` e refaça a última montagem do projeto `sinaleira` na Vercel, com "forçar nova". Ela baixa o `main` e roda `build:solo`. As regras de segurança existem em dois lugares, aqui no `vercel.json` e no da montagem: mude nos dois.
- `prefers-reduced-motion` vem ligado em muito Windows com efeitos desligados. Corta animação, nunca o 3D nem a câmera da navegação.
- Painel de navegador escondido pausa o desenho do mapa. Antes de culpar a rede, veja a hora dos pedidos em `performance.getEntriesByType('resource')`.
- `build_road`: a malha do Valhalla dá todos os trechos perto de um ponto com `locate` e `radius`. Uma grade de pontos vira um extrator de ruas, sem precisar do `.osm.pbf`.
- `build_road`: na ida para o norte o km da BR-101 diminui. O cadastro da ANTT marca quase tudo da ViaSul como "Crescente": ali o sentido sai da pista mais próxima. Sem certeza, avisa nos dois lados.
- `build_road`: sinaleira da rua de baixo caía na rodovia de cima. As de Florianópolis só valem para a via que passa no ponto exato.
- `build_road`: rode depois de `build_city`. A emenda na Freeway usa as pontas da malha da cidade e falha se não achar.
- `e2e`: na primeira visita a página chega antes do service worker e não fica guardada. "Funciona sem internet" só vale depois de pedir de novo a própria página.
- Rota de 480 km: redesenhar tudo quatro vezes por segundo trava celular. O pedaço de longe só muda a cada 5 km.
