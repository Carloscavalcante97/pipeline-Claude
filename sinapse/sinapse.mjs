#!/usr/bin/env node
// sinapse: CLI da memória coletiva do grupo. Guia de uso em sinapse/CLAUDE.md.
// Tudo que é da máquina fica em ~/.sinapse (.env, sessao.json, bloqueio.txt,
// modelos/); nada disso entra no repo, que é público.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';

const DIR = join(homedir(), '.sinapse');
const SESSAO = join(DIR, 'sessao.json');
// Os 6 membros têm de gerar o mesmo vetor: mesmo modelo, dtype, pooling e texto.
// Multilíngue porque as lições são em pt-BR; q8 dá o mesmo ranking do fp32
// (cosseno 0,999 entre os vetores) com 1/4 do download.
const MODELO = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const DTYPE = 'q8';
// Acima disso, uma coletiva nova vira enriquecimento da existente. Calibrado
// para este modelo em 2026-11-30 com 10 pares em pt-BR: duplicatas 0,67–0,89,
// mesmo tema com regra diferente até 0,71, sem relação até 0,54. Errar para
// cima: duplicar custa menos que engolir uma lição diferente.
// ponytail: 10 pares; recalibre com as lições reais quando o banco tiver volume.
const LIMIAR_DUPLICATA = 0.78;

const CATEGORIAS = ['erro', 'solucao', 'padrao', 'decisao', 'armadilha', 'comando_util'];
const VISIBILIDADES = ['coletiva', 'privada'];
const RESULTADOS_SINAPSE = ['funcionou', 'nao_funcionou', 'parcial'];
const RESULTADOS_SESSAO = ['sucesso', 'parcial', 'falha'];
const TIPOS_ENRIQUECIMENTO = ['complemento', 'variacao', 'correcao', 'exemplo', 'alerta'];

const USO = `uso:
  sinapse buscar "<texto>" [--limite 5] [--projeto <id>] [--minhas]
  sinapse sessao abrir --repo <url> --nome <pasta> --objetivo "<texto>"
  sinapse sessao fechar <sessao_id> --resultado sucesso|parcial|falha --resumo "<texto>"
  sinapse publicar <arquivo.json> [--simular]
  sinapse feedback <id> util|inutil [--sessao <id>] [--comentario "<texto>"]
  sinapse enriquecer <id> complemento|variacao|correcao|exemplo|alerta "<texto>"
  sinapse desativar <id>
  sinapse perfil [--nome "<nome de exibição>"]
  sinapse painel
  sinapse --autoteste`;

class Falha extends Error {}
const falhar = (msg) => {
  throw new Falha(msg);
};
const exigir = (cond, msg) => cond || falhar(msg);

// ── Filtro de privacidade: segunda barreira, depois do cuidado do modelo.

const DOCS_PUBLICAS = [
  'developer.mozilla.org', 'nodejs.org/api', 'nodejs.org/docs', 'nodejs.org/en/learn',
  'react.dev', 'nextjs.org/docs', 'www.typescriptlang.org/docs', 'www.postgresql.org/docs',
  'playwright.dev', 'www.prisma.io/docs', 'tanstack.com', 'tailwindcss.com/docs',
  'reactnative.dev', 'vitest.dev', 'jestjs.io', 'supabase.com/docs', 'vercel.com/docs',
  'firebase.google.com/docs', 'cloud.google.com', 'learn.microsoft.com', 'owasp.org',
  'cheatsheetseries.owasp.org', 'datatracker.ietf.org', 'www.rfc-editor.org',
  'peps.python.org', 'ui.shadcn.com', 'zod.dev', 'nginx.org/en/docs', 'eslint.org/docs',
];
const PADROES = [
  ['IP', /\b(?:\d{1,3}\.){3}\d{1,3}\b/],
  ['e-mail', /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/],
  ['chave ou token', /\b(?:sk-|sk_|eyJ[\w-]{8}|ghp_|gho_|github_pat_|xox[abp]-|AKIA|sb_secret_|sb_publishable_)/],
  ['uuid', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['id ou hash', /\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{20,}\b/],
  ['base64 longo', /(?=[A-Za-z0-9+/]*\d)(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[a-z])[A-Za-z0-9+/]{40,}={0,2}/],
];

const normalizar = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function urlPublica(url) {
  try {
    const { host, pathname } = new URL(url);
    const alvo = host + pathname;
    return /^docs?\./.test(host) || DOCS_PUBLICAS.some((d) => alvo === d || alvo.startsWith(d.includes('/') ? d : `${d}/`));
  } catch {
    return false;
  }
}

function lerBloqueio() {
  const arquivo = join(DIR, 'bloqueio.txt');
  if (!existsSync(arquivo)) return [];
  return readFileSync(arquivo, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** Motivos pelos quais o texto não pode ir para o grupo ([] = pode). */
function vazamentos(texto, termos) {
  const motivos = [];
  const semUrlPublica = texto.replace(/https?:\/\/[^\s)>\]"'`]+/g, (url) => {
    if (!urlPublica(url)) motivos.push(`URL que não é de documentação pública: ${url}`);
    return ' ';
  });
  for (const [nome, re] of PADROES) {
    const achado = semUrlPublica.match(re);
    if (achado) motivos.push(`${nome}: ${achado[0].slice(0, 12)}…`);
  }
  const alvo = normalizar(texto);
  for (const termo of termos) {
    if (alvo.includes(normalizar(termo))) motivos.push(`termo bloqueado: ${termo}`);
  }
  return motivos;
}

function barrar(texto, onde, termos) {
  const motivos = vazamentos(texto, termos);
  exigir(!motivos.length, `${onde} não pode ir para o grupo:\n  - ${motivos.join('\n  - ')}`);
}

// ── Validação do arquivo de publicar.

/** Texto que vira embedding: igual para todos os membros. */
const textoEmbedding = (s) => `${s.titulo}\n${s.problema}\n${s.solucao}\n${(s.tags ?? []).join(',')}`;

function validarSinapse(s, i, termos) {
  const onde = `sinapse #${i + 1}`;
  const vis = s.visibilidade ?? 'coletiva';
  exigir(VISIBILIDADES.includes(vis), `${onde}: visibilidade deve ser ${VISIBILIDADES.join('|')}`);
  exigir(CATEGORIAS.includes(s.categoria), `${onde}: categoria deve ser ${CATEGORIAS.join('|')}`);
  exigir(RESULTADOS_SINAPSE.includes(s.resultado ?? 'funcionou'), `${onde}: resultado deve ser ${RESULTADOS_SINAPSE.join('|')}`);
  for (const campo of ['titulo', 'problema', 'solucao']) {
    exigir(typeof s[campo] === 'string' && s[campo].trim(), `${onde}: ${campo} é obrigatório`);
  }
  exigir(s.titulo.length <= 80, `${onde}: titulo passa de 80 caracteres`);
  for (const campo of ['tags', 'arquivos_envolvidos']) {
    exigir(s[campo] === undefined || (Array.isArray(s[campo]) && s[campo].every((t) => typeof t === 'string')), `${onde}: ${campo} deve ser lista de textos`);
  }
  if (vis === 'coletiva') {
    exigir(!s.arquivos_envolvidos?.length, `${onde}: coletiva vai sem arquivos_envolvidos`);
    barrar([s.titulo, s.contexto, s.problema, s.solucao, ...(s.tags ?? [])].filter(Boolean).join('\n'), onde, termos);
  }
}

function validarArquivo(lote, termos) {
  (lote.sinapses ?? []).forEach((s, i) => validarSinapse(s, i, termos));
  (lote.feedbacks ?? []).forEach((f, i) => {
    exigir(f.sinapse_id && typeof f.foi_util === 'boolean', `feedback #${i + 1}: precisa de sinapse_id e foi_util (true|false)`);
    if (f.comentario) barrar(f.comentario, `feedback #${i + 1}`, termos);
  });
  (lote.enriquecimentos ?? []).forEach((e, i) => {
    exigir(e.sinapse_id && TIPOS_ENRIQUECIMENTO.includes(e.tipo) && e.conteudo, `enriquecimento #${i + 1}: precisa de sinapse_id, tipo (${TIPOS_ENRIQUECIMENTO.join('|')}) e conteudo`);
    barrar(e.conteudo, `enriquecimento #${i + 1}`, termos);
  });
}

// ── Conexão: login pelo .env, sessão guardada em ~/.sinapse/sessao.json.

function lerEnv() {
  const arquivo = join(DIR, '.env');
  exigir(existsSync(arquivo), 'falta ~/.sinapse/.env (rode o instalar.sh e preencha)');
  const env = {};
  for (const linha of readFileSync(arquivo, 'utf8').split('\n')) {
    const m = linha.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  for (const k of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SINAPSE_EMAIL', 'SINAPSE_SENHA']) {
    exigir(env[k], `~/.sinapse/.env sem ${k}`);
  }
  return env;
}

const lerSessao = () => (existsSync(SESSAO) ? JSON.parse(readFileSync(SESSAO, 'utf8')) : {});
function gravarSessao(dados) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(SESSAO, JSON.stringify(dados), { mode: 0o600 });
  chmodSync(SESSAO, 0o600);
}
const armazenamento = {
  getItem: (k) => lerSessao()[k] ?? null,
  setItem: (k, v) => gravarSessao({ ...lerSessao(), [k]: v }),
  removeItem: (k) => {
    const s = lerSessao();
    delete s[k];
    gravarSessao(s);
  },
};

async function conectar() {
  const env = lerEnv();
  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    db: { schema: 'sinapse' },
    auth: { storage: armazenamento, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
  });
  // getSession renova o token expirado com o refresh token guardado.
  const { data } = await sb.auth.getSession();
  if (data.session?.user?.email?.toLowerCase() !== env.SINAPSE_EMAIL.toLowerCase()) {
    const { error } = await sb.auth.signInWithPassword({ email: env.SINAPSE_EMAIL, password: env.SINAPSE_SENHA });
    exigir(!error, `login no SINAPSE falhou (${error?.message}); confira e-mail e senha no ~/.sinapse/.env`);
  }
  const { data: atual } = await sb.auth.getSession();
  return { sb, uid: atual.session.user.id };
}

/** Resultado de uma chamada do supabase-js, ou Falha com a mensagem do banco. */
function ok({ data, error }, onde) {
  exigir(!error, `${onde}: ${error?.message}`);
  return data;
}

let extrator;
async function embed(texto) {
  if (!extrator) {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = join(DIR, 'modelos');
    extrator = await pipeline('feature-extraction', MODELO, { dtype: DTYPE });
  }
  const saida = await extrator(texto, { pooling: 'mean', normalize: true });
  return Array.from(saida.data);
}

// ── Comandos.

async function buscar(texto, { limite, projeto, minhas }) {
  exigir(texto, 'buscar precisa de um texto');
  const { sb } = await conectar();
  const linhas = ok(
    await sb.rpc('buscar', {
      consulta: await embed(texto),
      limite: Number(limite ?? 5),
      filtro_projeto: projeto ?? null,
      so_minhas: !!minhas,
    }),
    'buscar',
  );
  console.log(JSON.stringify(linhas ?? [], null, 2));
}

function lerStack() {
  if (existsSync('package.json')) {
    const p = JSON.parse(readFileSync('package.json', 'utf8'));
    return { node: Object.keys({ ...p.dependencies, ...p.devDependencies }).sort() };
  }
  if (existsSync('pyproject.toml')) return { python: true };
  return {};
}

async function sessaoAbrir({ repo, nome, objetivo }) {
  exigir(repo && nome && objetivo, 'sessao abrir precisa de --repo, --nome e --objetivo');
  const { sb } = await conectar();
  let [projeto] = ok(await sb.from('projetos').select('id').eq('repositorio', repo).limit(1), 'projetos');
  projeto ??= ok(
    await sb.from('projetos').insert({ nome, repositorio: repo, stack: lerStack() }).select('id').single(),
    'criar projeto',
  );
  const sessao = ok(
    await sb.from('sessoes').insert({ projeto_id: projeto.id, objetivo }).select('id').single(),
    'abrir sessão',
  );
  console.log(JSON.stringify({ sessao_id: sessao.id, projeto_id: projeto.id }));
}

async function sessaoFechar(id, { resultado, resumo }) {
  exigir(id && RESULTADOS_SESSAO.includes(resultado) && resumo, `sessao fechar precisa de <id>, --resultado ${RESULTADOS_SESSAO.join('|')} e --resumo`);
  const { sb } = await conectar();
  const linhas = ok(
    await sb.from('sessoes').update({ resultado, resumo, finalizada_em: new Date().toISOString() }).eq('id', id).select('id'),
    'fechar sessão',
  );
  exigir(linhas.length, `sessão ${id} não encontrada`);
  console.log(`fechada ${id}`);
}

async function publicar(arquivo, { simular }) {
  exigir(arquivo && existsSync(arquivo), 'publicar precisa de um arquivo .json que exista');
  const bruto = JSON.parse(readFileSync(arquivo, 'utf8'));
  const lote = Array.isArray(bruto) ? { sinapses: bruto } : bruto;
  validarArquivo(lote, lerBloqueio()); // tudo validado antes da primeira escrita
  const { sb } = await conectar();
  // Cada item enviado ganha "enviado": reenviar o arquivo (pendência) não duplica.
  const marcar = (item, id) => {
    item.enviado = id;
    writeFileSync(arquivo, JSON.stringify(Array.isArray(bruto) ? lote.sinapses : lote, null, 2));
  };
  const prefixo = simular ? '(simulação) ' : '';

  for (const s of lote.sinapses ?? []) {
    if (s.enviado) continue;
    const vis = s.visibilidade ?? 'coletiva';
    const embedding = await embed(textoEmbedding(s));
    if (vis === 'coletiva') {
      const [igual] = ok(await sb.rpc('similares', { consulta: embedding, limiar: LIMIAR_DUPLICATA, limite: 1 }), 'similares') ?? [];
      if (igual) {
        if (!simular) {
          ok(
            await sb.from('enriquecimentos').insert({
              sinapse_id: igual.id,
              tipo: 'exemplo',
              conteudo: [s.contexto, `Problema: ${s.problema}`, `Solução: ${s.solucao}`].filter(Boolean).join('\n'),
            }),
            'enriquecer',
          );
          ok(await sb.from('feedbacks').insert({ sinapse_id: igual.id, foi_util: true, sessao_id: s.sessao_id ?? null }), 'feedback');
          marcar(s, igual.id);
        }
        console.log(`${prefixo}enriquecida ${igual.id} | ${igual.titulo ?? ''} ← ${s.titulo}`);
        continue;
      }
    }
    if (simular) {
      console.log(`${prefixo}nova (${vis}) | ${s.titulo}`);
      continue;
    }
    const nova = ok(
      await sb
        .from('sinapses')
        .insert({
          sessao_id: s.sessao_id ?? null,
          projeto_id: s.projeto_id ?? null,
          visibilidade: vis,
          categoria: s.categoria,
          titulo: s.titulo,
          contexto: s.contexto ?? null,
          problema: s.problema,
          solucao: s.solucao,
          resultado: s.resultado ?? 'funcionou',
          tags: s.tags ?? [],
          arquivos_envolvidos: s.arquivos_envolvidos ?? [],
          embedding,
        })
        .select('id')
        .single(),
      'inserir sinapse',
    );
    marcar(s, nova.id);
    console.log(`nova ${nova.id}`);
  }

  for (const f of lote.feedbacks ?? []) {
    if (f.enviado) continue;
    if (!simular) {
      const linha = ok(
        await sb
          .from('feedbacks')
          .insert({ sinapse_id: f.sinapse_id, foi_util: f.foi_util, comentario: f.comentario ?? null, sessao_id: f.sessao_id ?? null })
          .select('id')
          .single(),
        'feedback',
      );
      marcar(f, linha.id);
    }
    console.log(`${prefixo}feedback ${f.foi_util ? 'util' : 'inutil'} ${f.sinapse_id}`);
  }

  for (const e of lote.enriquecimentos ?? []) {
    if (e.enviado) continue;
    if (!simular) {
      const linha = ok(
        await sb.from('enriquecimentos').insert({ sinapse_id: e.sinapse_id, tipo: e.tipo, conteudo: e.conteudo }).select('id').single(),
        'enriquecer',
      );
      marcar(e, linha.id);
    }
    console.log(`${prefixo}enriquecimento ${e.tipo} ${e.sinapse_id}`);
  }
}

async function feedback(id, valor, { sessao, comentario }) {
  exigir(id && ['util', 'inutil'].includes(valor), 'feedback precisa de <id> util|inutil');
  if (comentario) barrar(comentario, 'comentário', lerBloqueio());
  const { sb } = await conectar();
  const linha = ok(
    await sb
      .from('feedbacks')
      .insert({ sinapse_id: id, foi_util: valor === 'util', comentario: comentario ?? null, sessao_id: sessao ?? null })
      .select('id')
      .single(),
    'feedback',
  );
  console.log(`feedback ${linha.id}`);
}

async function enriquecer(id, tipo, conteudo) {
  exigir(id && TIPOS_ENRIQUECIMENTO.includes(tipo) && conteudo, `enriquecer precisa de <id> ${TIPOS_ENRIQUECIMENTO.join('|')} "<texto>"`);
  barrar(conteudo, 'enriquecimento', lerBloqueio());
  const { sb } = await conectar();
  const linha = ok(await sb.from('enriquecimentos').insert({ sinapse_id: id, tipo, conteudo }).select('id').single(), 'enriquecer');
  console.log(`enriquecimento ${linha.id}`);
}

async function desativar(id) {
  exigir(id, 'desativar precisa de <id>');
  const { sb } = await conectar();
  const linhas = ok(await sb.from('sinapses').update({ ativo: false }).eq('id', id).select('id'), 'desativar');
  exigir(linhas.length, `sinapse ${id} não encontrada ou não é sua`);
  console.log(`desativada ${id}`);
}

/** Tudo o que o login enxerga, para a tela SINAPSE do jfy: os membros e as sinapses ativas, com o autor e os enriquecimentos. */
async function painel() {
  const { sb, uid } = await conectar();
  // ponytail: o supabase devolve até 1000 linhas por consulta; pagine quando o banco passar disso
  const [perfis, sinapses, extras] = await Promise.all([
    sb.from('perfis').select('id, nome_exibicao, tipo, ativo'),
    sb
      .from('sinapses')
      .select('id, dono_id, visibilidade, categoria, titulo, contexto, problema, solucao, resultado, tags, confianca, vezes_recuperado, vezes_util, criado_em')
      .eq('ativo', true)
      .order('criado_em', { ascending: false }),
    sb.from('enriquecimentos').select('sinapse_id, autor_id, tipo, conteudo, criado_em').order('criado_em'),
  ]);
  const nome = Object.fromEntries(ok(perfis, 'perfis').map((p) => [p.id, p.nome_exibicao]));
  const porSinapse = Object.groupBy(ok(extras, 'enriquecimentos'), (e) => e.sinapse_id);
  console.log(
    JSON.stringify({
      membros: perfis.data.map((p) => ({ nome: p.nome_exibicao, tipo: p.tipo, ativo: p.ativo, eu: p.id === uid })),
      sinapses: ok(sinapses, 'sinapses').map(({ dono_id, ...s }) => ({
        ...s,
        autor: nome[dono_id] ?? '?',
        minha: dono_id === uid,
        enriquecimentos: (porSinapse[s.id] ?? []).map(({ sinapse_id, autor_id, ...e }) => ({ ...e, autor: nome[autor_id] ?? '?' })),
      })),
    }),
  );
}

async function perfil({ nome }) {
  const { sb, uid } = await conectar();
  if (nome) ok(await sb.from('perfis').update({ nome_exibicao: nome }).eq('id', uid), 'atualizar perfil');
  const linha = ok(await sb.from('perfis').select('nome_exibicao, tipo, ativo').eq('id', uid).single(), 'perfil');
  console.log(JSON.stringify(linha));
}

// ── Autoteste (offline): filtro de privacidade, validação e texto do embedding.

function autoteste() {
  const termos = ['acme', 'Ação Fictícia'];
  const limpo =
    'Valide o DTO no service quando o pipe global não está registrado. ' +
    'Ver https://docs.nestjs.com/techniques/validation e https://developer.mozilla.org/pt-BR/docs/Web/HTTP/Status/400. ' +
    'Vale para class-validator@0.14.1, next@16.1 e createUserWithMembership.';
  assert.deepEqual(vazamentos(limpo, termos), []);

  const casos = [
    ['IP', 'o banco fica em 10.0.0.12:5432'],
    ['e-mail', 'fale com fulano.tal@empresa.com.br'],
    ['URL', 'veja https://intranet.empresa.local/wiki/deploy'],
    ['URL', 'veja https://github.com/empresa/repo-privado'],
    ['chave ou token', 'export TOKEN=ghp_exemplo'],
    ['chave ou token', 'header Bearer eyJhbGciOiJIUzI1NiJ9'],
    ['uuid', 'sinapse 123e4567-e89b-12d3-a456-426614174000'],
    ['id ou hash', 'registro clx9k2m0a0001ab12cd34ef56'],
    ['id ou hash', 'commit 9f86d081884c7d659a2feaa0c55ad015'],
    ['base64 longo', 'segredo QWxhZGRpbjpvcGVuIHNlc2FtZQ+QWxhZGRpbjpvcGVuIHNl/A1'],
    ['termo bloqueado', 'no cliente ACME isso quebrou'],
    ['termo bloqueado', 'na acao ficticia do mês'],
  ];
  for (const [motivo, texto] of casos) {
    assert.ok(vazamentos(texto, termos).some((m) => m.startsWith(motivo)), `${motivo} deveria barrar: ${texto}`);
  }

  const base = { categoria: 'armadilha', titulo: 'Regra', problema: 'a → b', solucao: 'Faça c', tags: ['nestjs', 'dto'] };
  assert.doesNotThrow(() => validarSinapse(base, 0, termos));
  assert.doesNotThrow(() => validarSinapse({ ...base, visibilidade: 'privada', arquivos_envolvidos: ['src/a.ts'], contexto: 'acme' }, 0, termos));
  assert.throws(() => validarSinapse({ ...base, arquivos_envolvidos: ['src/a.ts'] }, 0, termos), /arquivos_envolvidos/);
  assert.throws(() => validarSinapse({ ...base, contexto: 'no projeto Acme' }, 0, termos), /termo bloqueado/);
  assert.throws(() => validarSinapse({ ...base, titulo: 'x'.repeat(81) }, 0, termos), /80/);
  assert.throws(() => validarSinapse({ ...base, categoria: 'outra' }, 0, termos), /categoria/);
  assert.throws(() => validarSinapse({ ...base, solucao: ' ' }, 0, termos), /solucao/);

  assert.equal(textoEmbedding(base), 'Regra\na → b\nFaça c\nnestjs,dto');
  console.log('autoteste ok');
}

// ── Entrada.

async function main() {
  const { values: o, positionals: p } = parseArgs({
    allowPositionals: true,
    options: {
      limite: { type: 'string' },
      projeto: { type: 'string' },
      minhas: { type: 'boolean' },
      repo: { type: 'string' },
      nome: { type: 'string' },
      objetivo: { type: 'string' },
      resultado: { type: 'string' },
      resumo: { type: 'string' },
      simular: { type: 'boolean' },
      sessao: { type: 'string' },
      comentario: { type: 'string' },
      autoteste: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (o.help) return console.log(USO);
  if (o.autoteste) return autoteste();
  const [cmd, a, b, c] = p;
  if (cmd === 'buscar') return buscar(a, o);
  if (cmd === 'sessao' && a === 'abrir') return sessaoAbrir(o);
  if (cmd === 'sessao' && a === 'fechar') return sessaoFechar(b, o);
  if (cmd === 'publicar') return publicar(a, o);
  if (cmd === 'feedback') return feedback(a, b, o);
  if (cmd === 'enriquecer') return enriquecer(a, b, c);
  if (cmd === 'desativar') return desativar(a);
  if (cmd === 'perfil') return perfil(o);
  if (cmd === 'painel') return painel();
  falhar(USO);
}

main().catch((erro) => {
  console.error(erro instanceof Falha ? erro.message : `sinapse: ${erro?.message ?? erro}`);
  process.exitCode = 1;
});
