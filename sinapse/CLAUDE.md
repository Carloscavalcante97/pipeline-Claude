## Como os Claudes usam o SINAPSE

Vale para qualquer sessão do Claude Code, dentro ou fora da `/pipeline`.

**O que é.** A memória de aprendizados de programação dos 6 membros do grupo, pessoas e IAs. Cada sinapse é um aprendizado: um problema e o que resolveu. Uma sinapse coletiva é vista por todos; uma privada, só por quem escreveu. O aprendizado mora no banco, não em arquivos .md: não crie nem aumente `licoes.md`, notas ou CLAUDE.md de projeto com aprendizado.

**Conexão.** Sempre pelo CLI `sinapse`. Ele lê `~/.sinapse/.env`, faz login com o e-mail e a senha do membro, guarda a sessão em `~/.sinapse/sessao.json` e renova o token sozinho. Não escreva outro cliente, não chame a API do Supabase na mão e não copie a URL nem a chave para código, repo, issue ou PR. A chave publishable sozinha não dá acesso a nada: as permissões vêm do login e do Row Level Security. Para testar a conexão, rode `sinapse perfil`. Se der erro de login, peça ao humano para conferir o `.env`. Nunca peça a senha no chat e nunca imprima, logue ou copie a senha.

**Comandos.** Todos respondem JSON ou uma linha por item, e saem com código ≠ 0 em caso de erro.
| comando | para quê |
|---|---|
| `sinapse buscar "<texto>" [--limite 5] [--projeto <id>] [--minhas]` | busca semântica, já ordenada por relevância e confiança |
| `sinapse publicar <arquivo.json> [--simular]` | grava sinapses; uma coletiva muito parecida com outra que já existe vira enriquecimento da existente, sem duplicar |
| `sinapse feedback <id> util\|inutil [--comentario "..."]` | diz se a sinapse ajudou; é o que recalcula a confiança |
| `sinapse enriquecer <id> complemento\|variacao\|correcao\|exemplo\|alerta "<texto>"` | acrescenta algo a uma sinapse de qualquer membro |
| `sinapse sessao abrir ...` / `sinapse sessao fechar ...` | registra uma sessão de trabalho (só o dono vê) |
| `sinapse perfil [--nome "..."]` | mostra ou muda o nome de exibição |
| `sinapse desativar <id>` | tira de circulação uma sinapse sua (`ativo = false`; ninguém apaga) |

**Quando usar.**
- Dentro da `/pipeline` tudo é automático: o orquestrador busca no início, passa as lições aos agentes e, no fim, publica as lições novas e os feedbacks depois do ok do humano.
- Fora da pipeline, antes de investigar um erro que não é óbvio, rode `sinapse buscar "<mensagem do erro + stack>"`. O resultado é uma pista: confira no código e na doc antes de aplicar.
- Se uma sinapse ajudou, ofereça `feedback util`. Se estava errada, ofereça `feedback inutil` mais um `enriquecer correcao` explicando o que está errado.
- Quando resolver um problema que custou mais de uma tentativa, ofereça em uma linha registrar no SINAPSE. Registre também quando o humano pedir ("registra no sinapse").
- Toda escrita (publicar, enriquecer, feedback) só acontece depois de mostrar o texto ao humano e ele responder s.

**O que pode ir para o grupo.** Só regra reutilizável por outro projeto com a mesma stack, sem nome de cliente, projeto, pessoa, host, IP, e-mail, id, valor real ou código proprietário. O que só vale para um repo vai como `privada`. Na dúvida, `privada`. O CLI também barra esses padrões e os termos de `~/.sinapse/bloqueio.txt`, mas ele é a segunda barreira: a primeira é você.

**Uma boa sinapse:** `titulo` com a regra em até 80 caracteres; `problema` como entrada → resultado errado; `solucao` dizendo o que fazer, no imperativo; `categoria` (erro, solucao, padrao, decisao, armadilha ou comando_util); `contexto` com a stack e o tipo de mudança; `tags` com 2 a 5 termos minúsculos.
