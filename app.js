'use strict';

const API = 'https://api.github.com';
const CHAVE = 'meu-tricolor';
const ARQUIVO = 'dados.json';

const POSICOES = { GOL: 'Goleiro', ZAG: 'Zagueiro', LD: 'Lateral Direito', LE: 'Lateral Esquerdo', VOL: 'Volante', MEI: 'Meia', ATA: 'Atacante', CA: 'Centroavante' };
const PAISES = { BR: 'Brasil', AR: 'Argentina', BO: 'Bolívia', CL: 'Chile', CO: 'Colômbia', EC: 'Equador', PY: 'Paraguai', PE: 'Peru', PT: 'Portugal', UY: 'Uruguai', VE: 'Venezuela', ES: 'Espanha', OUTRO: 'Outro' };
const SITUACOES = { elenco: 'Elenco', emprestado: 'Emprestado', encostado: 'Encostado' };
const ALERTAS = { vencido: 'Contrato vencido', urgente: 'Vence em até 30 dias', seis: 'Vence em até 6 meses', ano: 'Vence em até 1 ano' };

let config = JSON.parse(localStorage.getItem(CHAVE) || 'null');
let dados = null;
let sha = '';
let rascunho = null; // escalação alterada e ainda não salva
let filtro = '';
let ordem = 'fim';
const fotos = new Map(); // caminho no repositório -> Promise de blob URL

const $ = (s) => document.querySelector(s);

/* ---------- utilidades ---------- */

// Cria elementos sempre com textContent, nunca innerHTML: nada digitado vira código.
function el(tag, props = {}, ...filhos) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  n.append(...filhos.flat(Infinity).filter((f) => f || f === 0));
  return n;
}

const dataBR = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');

function alertaContrato(fim, hoje = new Date()) {
  if (!fim) return '';
  const [a, m, d] = fim.split('-').map(Number);
  const dias = (Date.UTC(a, m - 1, d) - Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate())) / 864e5;
  if (dias < 0) return 'vencido';
  if (dias <= 30) return 'urgente';
  const meses = (a - hoje.getFullYear()) * 12 + (m - 1 - hoje.getMonth());
  if (meses <= 6) return 'seis';
  return meses <= 12 ? 'ano' : '';
}

let tempoAviso;
function avisar(texto, falha = false) {
  const a = $('#aviso');
  a.textContent = texto;
  a.className = falha ? 'falha' : '';
  a.hidden = false;
  clearTimeout(tempoAviso);
  if (texto !== 'Salvando…') tempoAviso = setTimeout(() => (a.hidden = true), falha ? 7000 : 2500);
}

/* ---------- GitHub ---------- */

async function github(caminho, opcoes = {}, aceita = 'application/vnd.github+json') {
  const url = `${API}/repos/${encodeURIComponent(config.dono)}/${encodeURIComponent(config.repo)}/contents/${caminho}`;
  const headers = { Accept: aceita, Authorization: `Bearer ${config.token}` };
  if (opcoes.body) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, { ...opcoes, cache: 'no-store', headers });
  if (!r.ok) {
    const mensagens = {
      401: 'Chave de acesso inválida ou vencida.',
      403: 'A chave não tem permissão para esta ação.',
      404: 'Repositório ou arquivo não encontrado. Confira o nome e a permissão da chave.',
    };
    throw Object.assign(new Error(mensagens[r.status] || `O GitHub respondeu com erro ${r.status}.`), { status: r.status });
  }
  return r;
}

const paraBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function carregar() {
  const arq = await (await github(ARQUIVO)).json();
  const bytes = Uint8Array.from(atob(arq.content.replace(/\s/g, '')), (c) => c.charCodeAt(0));
  dados = JSON.parse(new TextDecoder().decode(bytes));
  sha = arq.sha;
}

async function gravar(caminho, bytes, mensagem, shaAtual) {
  const corpo = { message: mensagem, content: paraBase64(bytes) };
  if (shaAtual) corpo.sha = shaAtual;
  return (await github(caminho, { method: 'PUT', body: JSON.stringify(corpo) })).json();
}

// Aplica a alteração numa cópia e só troca os dados da tela depois que o GitHub confirmar.
let fila = Promise.resolve();
function salvar(alterar, mensagem) {
  const tarefa = fila.then(async () => {
    avisar('Salvando…');
    for (let tentativa = 1; ; tentativa++) {
      const copia = structuredClone(dados);
      alterar(copia);
      try {
        const r = await gravar(ARQUIVO, new TextEncoder().encode(JSON.stringify(copia, null, 2) + '\n'), mensagem, sha);
        dados = copia;
        sha = r.content.sha;
        break;
      } catch (e) {
        // 409: o arquivo mudou em outro aparelho. Recarrega e reaplica uma vez.
        if (e.status !== 409 || tentativa > 1) throw e;
        await carregar();
      }
    }
    avisar('Salvo');
  });
  fila = tarefa.catch(() => {});
  return tarefa;
}

/* ---------- fotos ---------- */

function urlFoto(caminho) {
  if (!fotos.has(caminho)) {
    const p = github(caminho, {}, 'application/vnd.github.raw+json')
      .then((r) => r.arrayBuffer())
      .then((b) => URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })));
    p.catch(() => fotos.delete(caminho));
    fotos.set(caminho, p);
  }
  return fotos.get(caminho);
}

function avatar(pessoa) {
  const iniciais = pessoa.nome.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const caixa = el('div', { className: 'foto' }, iniciais);
  if (pessoa.foto) {
    urlFoto(pessoa.foto)
      .then((src) => caixa.replaceChildren(el('img', { src, alt: '' })))
      .catch(() => {});
  }
  return caixa;
}

// Recorta em quadrado e reduz antes de enviar, para o repositório ficar leve.
async function reduzirFoto(arquivo) {
  const img = await createImageBitmap(arquivo);
  const lado = Math.min(img.width, img.height);
  const tela = el('canvas', { width: 400, height: 400 });
  const c = tela.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 400, 400);
  // recorte alinhado ao topo para não cortar a cabeça em fotos de corpo
  c.drawImage(img, (img.width - lado) / 2, 0, lado, lado, 0, 0, 400, 400);
  const blob = await new Promise((ok) => tela.toBlob(ok, 'image/jpeg', 0.85));
  return new Uint8Array(await blob.arrayBuffer());
}

async function apagarFoto(caminho) {
  if (!caminho) return;
  try {
    const arq = await (await github(caminho)).json();
    await github(caminho, { method: 'DELETE', body: JSON.stringify({ message: 'Remove foto', sha: arq.sha }) });
    fotos.delete(caminho);
  } catch {
    avisar('A foto antiga não pôde ser apagada do repositório.', true);
  }
}

/* ---------- bandeiras (desenhadas aqui: o Windows não mostra emoji de bandeira) ---------- */

function bandeira(codigo) {
  const svg = (tag, a) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(a)) n.setAttribute(k, v);
    return n;
  };
  const r = (x, y, width, height, fill) => svg('rect', { x, y, width, height, fill });
  const c = (cx, cy, raio, fill) => svg('circle', { cx, cy, r: raio, fill });
  const horizontais = (...cores) => cores.map((cor, i) => r(0, (i * 20) / cores.length, 30, 20 / cores.length, cor));
  const verticais = (...cores) => cores.map((cor, i) => r((i * 30) / cores.length, 0, 30 / cores.length, 20, cor));
  const desenhos = {
    BR: () => [r(0, 0, 30, 20, '#009b3a'), svg('path', { d: 'M15 2 28 10 15 18 2 10Z', fill: '#fedf00' }), c(15, 10, 4.5, '#002776')],
    AR: () => [...horizontais('#74acdf', '#fff', '#74acdf'), c(15, 10, 2.4, '#f6b40e')],
    BO: () => horizontais('#d52b1e', '#f9e300', '#007934'),
    CL: () => [...horizontais('#fff', '#d52b1e'), r(0, 0, 10, 10, '#0039a6'), c(5, 5, 2.5, '#fff')],
    CO: () => [r(0, 0, 30, 10, '#fcd116'), r(0, 10, 30, 5, '#003893'), r(0, 15, 30, 5, '#ce1126')],
    EC: () => [r(0, 0, 30, 10, '#ffdd00'), r(0, 10, 30, 5, '#034ea2'), r(0, 15, 30, 5, '#ed1c24'), c(15, 10, 3, '#8a6d3b')],
    PY: () => [...horizontais('#d52b1e', '#fff', '#0038a8'), c(15, 10, 2.4, '#4c8c4a')],
    PE: () => verticais('#d91023', '#fff', '#d91023'),
    PT: () => [r(0, 0, 12, 20, '#006600'), r(12, 0, 18, 20, '#ff0000'), c(12, 10, 4, '#ffcc00')],
    UY: () => [...horizontais('#fff', '#0038a8', '#fff', '#0038a8', '#fff'), r(0, 0, 11, 11, '#fff'), c(5.5, 5.5, 3.5, '#fcd116')],
    VE: () => horizontais('#ffcc00', '#00247d', '#cf142b'),
    ES: () => [r(0, 0, 30, 20, '#aa151b'), r(0, 5, 30, 10, '#f1bf00')],
  };
  const s = svg('svg', { viewBox: '0 0 30 20', class: 'bandeira', role: 'img', 'aria-label': PAISES[codigo] || 'Outro país' });
  s.append(...(desenhos[codigo] || (() => [r(0, 0, 30, 20, '#999')]))());
  return s;
}

/* ---------- telas ---------- */

const seloPosicao = (p) => el('span', { className: `selo pos-${p || ''}` }, POSICOES[p] || 'Sem posição');

function cartao(pessoa, aoClicar, ...conteudo) {
  const c = el('article', { className: 'cartao', tabIndex: 0 }, avatar(pessoa), el('strong', {}, pessoa.nome), conteudo);
  c.onclick = aoClicar;
  c.onkeydown = (e) => e.key === 'Enter' && e.target === c && aoClicar();
  return c;
}

function cartaoJogador(j) {
  const emprestado = j.situacao === 'emprestado';
  const alerta = alertaContrato(j.fim);
  const c = cartao(
    j,
    () => editarJogador(j),
    el('div', { className: 'linha' }, bandeira(j.pais), seloPosicao(j.posicao)),
    emprestado && el('div', {}, `${j.clubeEmprestimo || 'Clube não informado'}${j.paisClube ? ` (${j.paisClube})` : ''}`),
    emprestado && el('small', {}, `Empréstimo até ${dataBR(j.fimEmprestimo)}`),
    el('small', {}, `${dataBR(j.inicio)} a ${dataBR(j.fim)}`),
    alerta && el('span', { className: `selo alerta-${alerta}` }, ALERTAS[alerta]),
    j.machucado && el('span', { className: 'selo machucado' }, '✚ Machucado'),
    j.saidaIminente && el('span', { className: 'selo saida' }, 'Saída iminente'),
  );
  if (alerta) c.classList.add(`alerta-${alerta}`);
  return c;
}

const grade = (itens, vazio) => (itens.length ? el('div', { className: 'grade' }, itens) : el('p', { className: 'vazio' }, vazio));

function telaElenco() {
  const todos = dados.jogadores.filter((j) => j.situacao === 'elenco');
  const chip = (valor, texto, cor) => {
    const b = el('button', { className: `chip${filtro === valor ? ' ativa' : ''}` }, cor && el('span', { className: `bola ${cor}` }), texto);
    b.onclick = () => { filtro = filtro === valor ? '' : valor; desenhar(); };
    return b;
  };
  const visiveis = todos
    .filter((j) => !filtro || (filtro === 'saida' ? j.saidaIminente : filtro === 'machucado' ? j.machucado : filtro === 'estrangeiro' ? j.pais !== 'BR' : j.posicao === filtro))
    .sort((a, b) => {
      if (ordem === 'nome') return a.nome.localeCompare(b.nome);
      if (ordem === 'posicao') {
        const p = Object.keys(POSICOES);
        return p.indexOf(a.posicao) - p.indexOf(b.posicao) || a.nome.localeCompare(b.nome);
      }
      return (a.fim || '9999').localeCompare(b.fim || '9999') || a.nome.localeCompare(b.nome);
    });
  const seletor = el('select', { ariaLabel: 'Ordenar por' },
    [['fim', 'Fim do contrato'], ['posicao', 'Posição'], ['nome', 'Nome']].map(([value, t]) => el('option', { value, selected: ordem === value }, `Ordenar: ${t}`)));
  seletor.onchange = () => { ordem = seletor.value; desenhar(); };
  const saindo = todos.filter((j) => j.saidaIminente).sort((a, b) => (a.fim || '').localeCompare(b.fim || ''));

  return [
    el('h2', {}, 'Treinador'),
    cartaoTreinador(),
    el('div', { className: 'barra' },
      el('h2', {}, `Elenco principal (${todos.length})`), el('span', { className: 'espaco' }), seletor,
      el('button', { className: 'principal', onclick: () => editarJogador() }, '+ Jogador')),
    el('div', { className: 'barra' },
      Object.entries(POSICOES).map(([k, v]) => chip(k, `${v} ${todos.filter((j) => j.posicao === k).length}`, `pos-${k}`)),
      chip('estrangeiro', `Estrangeiros ${todos.filter((j) => j.pais !== 'BR').length}`),
      chip('saida', `Saída iminente ${saindo.length}`),
      chip('machucado', `Machucados ${todos.filter((j) => j.machucado).length}`)),
    grade(visiveis.map(cartaoJogador), 'Nenhum jogador neste filtro.'),
    el('h2', {}, 'Saída iminente'),
    saindo.length
      ? el('ul', { className: 'lista' }, saindo.map((j) => el('li', {}, el('span', {}, j.nome), el('span', {}, `contrato até ${dataBR(j.fim)}`))))
      : el('p', { className: 'vazio' }, 'Ninguém marcado.'),
  ];
}

function telaEmprestados() {
  const bloco = (situacao, titulo, vazio) => {
    const lista = dados.jogadores.filter((j) => j.situacao === situacao);
    return [
      el('div', { className: 'barra' },
        el('h2', {}, `${titulo} (${lista.length})`), el('span', { className: 'espaco' }),
        el('button', { className: 'principal', onclick: () => editarJogador(null, { situacao }) }, '+ Adicionar')),
      grade(lista.map(cartaoJogador), vazio),
    ];
  };
  return [...bloco('emprestado', 'Emprestados', 'Ninguém emprestado.'), ...bloco('encostado', 'Encostados', 'Ninguém encostado.')];
}

function telaDesejos() {
  const bloco = (tipo, titulo, botao) => {
    const lista = dados.desejos.filter((d) => d.tipo === tipo);
    return [
      el('div', { className: 'barra' },
        el('h2', {}, `${titulo} (${lista.length})`), el('span', { className: 'espaco' }),
        el('button', { className: 'principal', onclick: () => editarDesejo(null, tipo) }, '+ Adicionar')),
      grade(lista.map((d) => cartao(d, () => editarDesejo(d),
        seloPosicao(d.posicao),
        d.clube && el('small', {}, d.clube),
        el('button', {
          onclick: (e) => { e.stopPropagation(); editarJogador(null, { nome: d.nome, posicao: d.posicao, foto: d.foto }, d); },
        }, botao))), 'Lista vazia.'),
    ];
  };
  return [...bloco('contratar', 'Quero contratar', 'Foi contratado'), ...bloco('base', 'Quero ver subir da base', 'Subiu')];
}

/* ---------- treinador ---------- */

function cartaoTreinador() {
  const t = dados.treinador;
  if (!t) return el('button', { className: 'principal', onclick: editarTreinador }, '+ Cadastrar treinador');
  const alerta = alertaContrato(t.fim);
  return el('button', { className: 'treinador', onclick: editarTreinador },
    avatar(t),
    el('span', { className: 'ficha' },
      el('strong', {}, t.nome),
      el('span', { className: 'linha' }, bandeira(t.pais), el('small', {}, t.inicio ? `${dataBR(t.inicio)} a ${dataBR(t.fim)}` : `Contrato até ${dataBR(t.fim)}`)),
      alerta && el('span', { className: `selo alerta-${alerta}` }, ALERTAS[alerta])));
}

/* ---------- escalação ---------- */

const pessoaPorId = (id) => dados.jogadores.find((j) => j.id === id) || dados.desejos.find((d) => d.id === id);

/* ---------- imagem da escalação ---------- */

// Desenha num canvas o que está na tela (inclusive mudanças ainda não salvas).
async function imagemEscalacao() {
  const vagas = rascunho || dados.escalacao;
  const tecnico = dados.treinador;
  const L = 1080;
  const campo = { x: 40, y: 200, l: 1000, a: 1324 };
  const A = campo.y + campo.a + (tecnico ? 210 : 40);
  const tela = el('canvas', { width: L, height: A });
  const c = tela.getContext('2d');
  const fonte = (tamanho, peso = 700) => `${peso} ${tamanho}px system-ui, "Segoe UI", Arial, sans-serif`;
  const caixa = (x, y, l, a, cor) => { c.fillStyle = cor; c.fillRect(x, y, l, a); };

  // foto que não carregar vira iniciais
  const carregarFoto = async (p) => {
    if (!p?.foto) return null;
    try {
      const img = new Image();
      img.src = await urlFoto(p.foto);
      await img.decode();
      return img;
    } catch {
      return null;
    }
  };

  const circulo = (x, y, raio, pessoa, img) => {
    c.save();
    c.beginPath();
    c.arc(x, y, raio, 0, 2 * Math.PI);
    c.clip();
    caixa(x - raio, y - raio, raio * 2, raio * 2, '#b11116');
    if (img) c.drawImage(img, x - raio, y - raio, raio * 2, raio * 2);
    else {
      c.fillStyle = '#fff';
      c.font = fonte(raio * .8);
      c.fillText(pessoa ? pessoa.nome.split(/\s+/).map((n) => n[0]).slice(0, 2).join('').toUpperCase() : '?', x, y);
    }
    c.restore();
    c.beginPath();
    c.arc(x, y, raio, 0, 2 * Math.PI);
    c.lineWidth = 5;
    c.strokeStyle = pessoa?.tipo ? '#ffe600' : '#fff';
    c.stroke();
  };

  c.textAlign = 'center';
  c.textBaseline = 'middle';
  caixa(0, 0, L, A, '#f2f0f0');
  caixa(0, 0, L, 130, '#b11116');
  caixa(0, 130, L, 22, '#fff');
  caixa(0, 152, L, 22, '#0b0b0b');
  c.fillStyle = '#fff';
  c.font = fonte(58);
  c.fillText('MEU TRICOLOR', L / 2, 68);

  for (let i = 0; i < 10; i++) caixa(campo.x, campo.y + (i * campo.a) / 10, campo.l, campo.a / 10 + 1, i % 2 ? '#338a38' : '#2e7d32');
  c.strokeStyle = '#ffffff99';
  c.lineWidth = 4;
  c.strokeRect(campo.x, campo.y, campo.l, campo.a);
  c.strokeRect(campo.x + campo.l * .22, campo.y, campo.l * .56, campo.a * .15);
  c.strokeRect(campo.x + campo.l * .22, campo.y + campo.a * .85, campo.l * .56, campo.a * .15);
  c.beginPath();
  c.moveTo(campo.x, campo.y + campo.a / 2);
  c.lineTo(campo.x + campo.l, campo.y + campo.a / 2);
  c.stroke();
  c.beginPath();
  c.arc(campo.x + campo.l / 2, campo.y + campo.a / 2, campo.l * .13, 0, 2 * Math.PI);
  c.stroke();

  const pessoas = vagas.map((v) => pessoaPorId(v.jogador));
  const imagens = await Promise.all(pessoas.map(carregarFoto));
  vagas.forEach((v, i) => {
    const p = pessoas[i];
    const x = campo.x + (v.x / 100) * campo.l;
    const y = campo.y + (v.y / 100) * campo.a;
    if (!p) {
      // vaga livre: círculo tracejado, como na tela
      c.beginPath();
      c.arc(x, y - 16, 56, 0, 2 * Math.PI);
      c.fillStyle = '#00000055';
      c.fill();
      c.setLineDash([14, 10]);
      c.lineWidth = 5;
      c.strokeStyle = '#fff';
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = '#fff';
      c.font = fonte(48);
      c.fillText('+', x, y - 16);
      c.font = fonte(28);
      caixa(x - 50, y + 46, 100, 40, '#000000cc');
      c.fillStyle = '#fff';
      c.fillText('Vaga', x, y + 67);
      return;
    }
    circulo(x, y - 16, 56, p, imagens[i]);
    c.font = fonte(28);
    const nome = `${p.machucado ? '✚ ' : ''}${p.nome}`;
    const largura = Math.min(c.measureText(nome).width + 22, 230);
    caixa(x - largura / 2, y + 46, largura, 40, p.machucado ? '#fff' : '#000000cc');
    c.fillStyle = p.machucado ? '#c00000' : '#fff';
    c.fillText(nome, x, y + 67, largura - 14);
  });

  if (tecnico) {
    const topo = campo.y + campo.a + 30;
    caixa(campo.x, topo, campo.l, 150, '#fff');
    caixa(campo.x, topo, 12, 150, '#b11116');
    circulo(campo.x + 100, topo + 75, 56, tecnico, await carregarFoto(tecnico));
    c.textAlign = 'left';
    c.fillStyle = '#6b6666';
    c.font = fonte(26, 600);
    c.fillText('TÉCNICO', campo.x + 190, topo + 50);
    c.fillStyle = '#0b0b0b';
    c.font = fonte(44);
    c.fillText(tecnico.nome, campo.x + 190, topo + 98, campo.l - 220);
  }

  return new Promise((ok, falha) => tela.toBlob((b) => (b ? ok(b) : falha(new Error('Não foi possível gerar a imagem.'))), 'image/png'));
}

async function copiarEscalacao() {
  const imagem = imagemEscalacao();
  // a cópia precisa ser pedida já no clique; a imagem chega depois, pela promessa
  let copia;
  try {
    copia = navigator.clipboard.write([new ClipboardItem({ 'image/png': imagem })]);
  } catch (e) {
    copia = Promise.reject(e);
  }
  const copiou = copia.then(() => true, () => false);

  let blob;
  try {
    blob = await imagem;
  } catch (e) {
    return avisar(e.message, true);
  }
  mostrarImagem(blob, await copiou);
}

function mostrarImagem(blob, copiou) {
  const janela = $('#janela');
  const arquivo = new File([blob], 'escalacao.png', { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const compartilhar = navigator.canShare?.({ files: [arquivo] })
    && el('button', { className: 'principal', onclick: () => navigator.share({ files: [arquivo] }).catch(() => {}) }, 'Compartilhar');
  janela.onclose = () => { URL.revokeObjectURL(url); janela.onclose = null; };
  janela.replaceChildren(
    el('p', { className: copiou ? 'sucesso' : 'erro' }, copiou
      ? 'Imagem copiada. É só colar no WhatsApp ou onde quiser.'
      : 'Este navegador não deixou copiar. Use os botões abaixo.'),
    el('img', { src: url, alt: 'Escalação', className: 'previa' }),
    el('div', { className: 'barra' },
      el('a', { href: url, download: 'escalacao.png' }, 'Baixar imagem'), el('span', { className: 'espaco' }),
      el('button', { onclick: () => janela.close() }, 'Fechar'), compartilhar));
  janela.showModal();
}

function telaEscalacao() {
  const vagas = rascunho || dados.escalacao;
  const mudar = (alterar) => {
    rascunho = structuredClone(rascunho || dados.escalacao);
    alterar(rascunho);
    desenhar();
  };

  const campo = el('div', { className: 'campo' },
    ['meio', 'circulo', 'area-cima', 'area-baixo'].map((c) => el('div', { className: `marca ${c}` })));

  vagas.forEach((vaga, i) => {
    const p = pessoaPorId(vaga.jogador);
    const b = el('button', { className: `vaga${p ? '' : ' livre'}${p?.tipo ? ' desejo' : ''}${p?.machucado ? ' machucado' : ''}` },
      p ? avatar(p) : el('div', { className: 'foto' }, '+'),
      el('span', { className: 'nome' }, p ? `${p.machucado ? '✚ ' : ''}${p.nome}` : 'Escolher'));
    const posicionar = (x, y) => { b.style.left = `${x}%`; b.style.top = `${y}%`; };
    posicionar(vaga.x, vaga.y);

    let inicio = null;
    let destino = null;
    b.onpointerdown = (e) => { b.setPointerCapture(e.pointerId); inicio = [e.clientX, e.clientY]; destino = null; };
    b.onpointermove = (e) => {
      if (!inicio || (!destino && Math.hypot(e.clientX - inicio[0], e.clientY - inicio[1]) < 8)) return;
      const r = campo.getBoundingClientRect();
      const limite = (v) => Math.round(Math.min(93, Math.max(7, v)));
      destino = [limite(((e.clientX - r.left) / r.width) * 100), limite(((e.clientY - r.top) / r.height) * 100)];
      posicionar(...destino);
    };
    b.onpointerup = () => {
      if (!inicio) return;
      inicio = null;
      if (destino) mudar((v) => { [v[i].x, v[i].y] = destino; });
      else escolher();
    };
    b.onpointercancel = () => { inicio = null; posicionar(vaga.x, vaga.y); };
    b.onclick = (e) => e.detail === 0 && escolher(); // teclado

    function escolher() {
      const grupo = (label, lista) => el('optgroup', { label },
        lista.map((x) => el('option', { value: x.id, selected: x.id === vaga.jogador }, `${x.nome}${x.posicao ? ` — ${POSICOES[x.posicao]}` : ''}${x.machucado ? ' (machucado)' : ''}`)));
      const sel = el('select', {},
        el('option', { value: '' }, '(vaga livre)'),
        grupo('Elenco', dados.jogadores.filter((j) => j.situacao === 'elenco')),
        grupo('Emprestados e encostados', dados.jogadores.filter((j) => j.situacao !== 'elenco')),
        grupo('Desejos', dados.desejos));
      abrirJanela('Quem joga aqui?', [el('label', {}, 'Jogador', sel)], async () => {
        mudar((v) => {
          // se ele já está em outra vaga, os dois trocam de lugar
          const outra = v.find((o, k) => k !== i && o.jogador && o.jogador === sel.value);
          if (outra) outra.jogador = v[i].jogador;
          v[i].jogador = sel.value;
        });
      }, null, 'Escalar');
    }
    campo.append(b);
  });

  const salvarBotao = el('button', { className: 'principal', disabled: !rascunho }, 'Salvar escalação');
  salvarBotao.onclick = async () => {
    const nova = rascunho;
    salvarBotao.disabled = true;
    try {
      await salvar((d) => { d.escalacao = nova; }, 'Atualiza escalação');
      rascunho = null;
    } catch (e) {
      avisar(e.message, true);
    }
    desenhar();
  };

  return [
    el('div', { className: 'barra' },
      el('h2', {}, `Time titular (${vagas.filter((v) => pessoaPorId(v.jogador)).length}/11)`), el('span', { className: 'espaco' }),
      rascunho && el('button', { onclick: () => { rascunho = null; desenhar(); } }, 'Desfazer'),
      el('button', { onclick: copiarEscalacao }, '📋 Copiar imagem'),
      salvarBotao),
    el('p', { className: 'vazio' }, 'Toque numa vaga para escolher o jogador e arraste para mudar o lugar. Borda amarela é jogador da lista de desejos.'),
    campo,
    el('h2', {}, 'Treinador'),
    cartaoTreinador(),
  ];
}

/* ---------- janelas de cadastro ---------- */

function abrirJanela(titulo, campos, aoSalvar, aoExcluir, textoSalvar = 'Salvar') {
  const janela = $('#janela');
  const erro = el('p', { className: 'erro' });
  const salvarBotao = el('button', { className: 'principal', type: 'submit' }, textoSalvar);
  let excluirBotao = null;
  const executar = async (acao) => {
    salvarBotao.disabled = true;
    if (excluirBotao) excluirBotao.disabled = true;
    erro.textContent = '';
    try {
      await acao();
      janela.close();
      desenhar();
    } catch (e) {
      erro.textContent = e.message;
      salvarBotao.disabled = false;
      if (excluirBotao) excluirBotao.disabled = false;
    }
  };
  if (aoExcluir) {
    let confirmado = false;
    excluirBotao = el('button', { type: 'button', className: 'perigo' }, 'Excluir');
    excluirBotao.onclick = () => {
      if (confirmado) return executar(aoExcluir);
      confirmado = true;
      excluirBotao.textContent = 'Confirmar exclusão';
    };
  }
  const form = el('form', {}, el('h3', {}, titulo), campos, erro,
    el('div', { className: 'barra' }, excluirBotao, el('span', { className: 'espaco' }),
      el('button', { type: 'button', onclick: () => janela.close() }, 'Cancelar'), salvarBotao));
  form.onsubmit = (e) => { e.preventDefault(); executar(aoSalvar); };
  janela.replaceChildren(form);
  janela.showModal();
}

const opcoes = (mapa, atual) => Object.entries(mapa).map(([value, t]) => el('option', { value, selected: value === atual }, t));
const rotulo = (texto, campo) => el('label', {}, texto, campo);

function campoFoto(atual) {
  const arquivo = el('input', { type: 'file', accept: 'image/*' });
  const remover = el('input', { type: 'checkbox' });
  return {
    nos: [rotulo('Foto', arquivo), atual && el('label', { className: 'marcar' }, remover, 'Remover a foto atual')],
    // devolve o caminho que deve ficar gravado no cadastro
    async enviar(id) {
      if (!arquivo.files[0]) return remover.checked ? '' : atual || '';
      let bytes;
      try {
        bytes = await reduzirFoto(arquivo.files[0]);
      } catch {
        throw new Error('Não consegui ler essa imagem. Use JPG ou PNG.');
      }
      const caminho = `fotos/${id}-${Date.now()}.jpg`;
      await gravar(caminho, bytes, 'Adiciona foto');
      return caminho;
    },
  };
}

const emUso = (caminho) => [...dados.jogadores, ...dados.desejos, dados.treinador].some((x) => x?.foto === caminho);
const limparFotoSemUso = async (caminho) => { if (caminho && !emUso(caminho)) await apagarFoto(caminho); };
const trocarNaEscalacao = (vagas, de, para) => vagas.forEach((v) => { if (v.jogador === de) v.jogador = para; });

function aposMudanca(de, para) {
  if (rascunho) trocarNaEscalacao(rascunho, de, para);
}

function editarJogador(jogador, padrao = {}, desejo = null) {
  const j = { nome: '', posicao: '', pais: 'BR', inicio: '', fim: '', situacao: 'elenco', saidaIminente: false, machucado: false, foto: '', ...padrao, ...jogador };
  const nome = el('input', { value: j.nome, required: true });
  const posicao = el('select', {}, el('option', { value: '' }, 'Sem posição'), opcoes(POSICOES, j.posicao));
  const pais = el('select', {}, opcoes(PAISES, j.pais));
  const inicio = el('input', { type: 'date', value: j.inicio });
  const fim = el('input', { type: 'date', value: j.fim });
  const situacao = el('select', {}, opcoes(SITUACOES, j.situacao));
  const saida = el('input', { type: 'checkbox', checked: j.saidaIminente });
  const machucado = el('input', { type: 'checkbox', checked: j.machucado });
  const clube = el('input', { value: j.clubeEmprestimo || '' });
  const paisClube = el('input', { value: j.paisClube || '' });
  const fimEmp = el('input', { type: 'date', value: j.fimEmprestimo || '' });
  const doEmprestimo = el('div', { className: 'grupo' }, rotulo('Clube', clube), rotulo('País do clube', paisClube), rotulo('Fim do empréstimo', fimEmp));
  const ajustar = () => (doEmprestimo.hidden = situacao.value !== 'emprestado');
  situacao.onchange = ajustar;
  ajustar();
  const foto = campoFoto(j.foto);
  const id = jogador?.id || crypto.randomUUID();

  abrirJanela(
    jogador ? 'Editar jogador' : 'Novo jogador',
    [
      rotulo('Nome', nome), rotulo('Posição', posicao), rotulo('Nacionalidade', pais),
      rotulo('Início do contrato', inicio), rotulo('Fim do contrato', fim), rotulo('Situação', situacao), doEmprestimo,
      el('label', { className: 'marcar' }, machucado, 'Machucado'),
      el('label', { className: 'marcar' }, saida, 'Saída iminente'), foto.nos,
    ],
    async () => {
      const novo = {
        id, nome: nome.value.trim(), posicao: posicao.value, pais: pais.value, inicio: inicio.value, fim: fim.value,
        situacao: situacao.value, saidaIminente: saida.checked, machucado: machucado.checked, foto: await foto.enviar(id),
      };
      if (!novo.nome) throw new Error('Informe o nome.');
      if (novo.situacao === 'emprestado') {
        Object.assign(novo, { clubeEmprestimo: clube.value.trim(), paisClube: paisClube.value.trim(), fimEmprestimo: fimEmp.value });
      }
      await salvar((d) => {
        const i = d.jogadores.findIndex((x) => x.id === id);
        if (i < 0) d.jogadores.push(novo);
        else d.jogadores[i] = novo;
        if (desejo) {
          d.desejos = d.desejos.filter((x) => x.id !== desejo.id);
          trocarNaEscalacao(d.escalacao, desejo.id, id);
        }
      }, `Salva ${novo.nome}`);
      if (desejo) aposMudanca(desejo.id, id);
      await limparFotoSemUso(j.foto);
    },
    jogador && (async () => {
      await salvar((d) => {
        d.jogadores = d.jogadores.filter((x) => x.id !== id);
        trocarNaEscalacao(d.escalacao, id, '');
      }, `Remove ${j.nome}`);
      aposMudanca(id, '');
      await limparFotoSemUso(j.foto);
    }),
  );
}

function editarDesejo(desejo, tipo) {
  const d0 = { nome: '', posicao: '', clube: '', tipo, foto: '', ...desejo };
  const nome = el('input', { value: d0.nome, required: true });
  const posicao = el('select', {}, el('option', { value: '' }, 'Sem posição'), opcoes(POSICOES, d0.posicao));
  const lista = el('select', {}, opcoes({ contratar: 'Quero contratar', base: 'Quero ver subir da base' }, d0.tipo));
  const clube = el('input', { value: d0.clube });
  const foto = campoFoto(d0.foto);
  const id = desejo?.id || `d-${crypto.randomUUID()}`;

  abrirJanela(
    desejo ? 'Editar desejo' : 'Novo desejo',
    [rotulo('Nome', nome), rotulo('Lista', lista), rotulo('Posição', posicao), rotulo('Clube atual', clube), foto.nos],
    async () => {
      const novo = { id, tipo: lista.value, nome: nome.value.trim(), posicao: posicao.value, clube: clube.value.trim(), foto: await foto.enviar(id) };
      if (!novo.nome) throw new Error('Informe o nome.');
      await salvar((d) => {
        const i = d.desejos.findIndex((x) => x.id === id);
        if (i < 0) d.desejos.push(novo);
        else d.desejos[i] = novo;
      }, `Salva desejo ${novo.nome}`);
      await limparFotoSemUso(d0.foto);
    },
    desejo && (async () => {
      await salvar((d) => {
        d.desejos = d.desejos.filter((x) => x.id !== id);
        trocarNaEscalacao(d.escalacao, id, '');
      }, `Remove desejo ${d0.nome}`);
      aposMudanca(id, '');
      await limparFotoSemUso(d0.foto);
    }),
  );
}

/* ---------- entrada e navegação ---------- */

function editarTreinador() {
  const atual = dados.treinador;
  const t0 = { nome: '', pais: 'BR', inicio: '', fim: '', foto: '', ...atual };
  const nome = el('input', { value: t0.nome, required: true });
  const pais = el('select', {}, opcoes(PAISES, t0.pais));
  const inicio = el('input', { type: 'date', value: t0.inicio });
  const fim = el('input', { type: 'date', value: t0.fim });
  const foto = campoFoto(t0.foto);

  abrirJanela(
    atual ? 'Editar treinador' : 'Novo treinador',
    [rotulo('Nome', nome), rotulo('Nacionalidade', pais), rotulo('Início do contrato', inicio), rotulo('Fim do contrato', fim), foto.nos],
    async () => {
      if (!nome.value.trim()) throw new Error('Informe o nome.');
      const novo = { nome: nome.value.trim(), pais: pais.value, inicio: inicio.value, fim: fim.value, foto: await foto.enviar('treinador') };
      await salvar((d) => { d.treinador = novo; }, `Salva treinador ${novo.nome}`);
      await limparFotoSemUso(t0.foto);
    },
    atual && (async () => {
      await salvar((d) => { delete d.treinador; }, `Remove treinador ${t0.nome}`);
      await limparFotoSemUso(t0.foto);
    }),
  );
}

const TELAS = { elenco: telaElenco, emprestados: telaEmprestados, desejos: telaDesejos, escalacao: telaEscalacao };

function desenhar() {
  if (!dados) return;
  const aba = TELAS[location.hash.slice(1)] ? location.hash.slice(1) : 'elenco';
  document.querySelectorAll('#abas a').forEach((a) => a.classList.toggle('ativa', a.hash === `#${aba}`));
  $('#tela').replaceChildren(...TELAS[aba]().flat().filter(Boolean));
}

function telaEntrar(mensagem = '') {
  const dono = el('input', { value: config?.dono || 'devalancarvalho', required: true, autocomplete: 'off' });
  const repo = el('input', { value: config?.repo || 'spfc-dados', required: true, autocomplete: 'off' });
  const token = el('input', { type: 'password', required: true, autocomplete: 'off' });
  const form = el('form', { className: 'entrar' },
    el('h3', {}, 'Conectar aos seus dados'),
    rotulo('Usuário do GitHub', dono), rotulo('Repositório privado dos dados', repo), rotulo('Chave de acesso (token)', token),
    el('small', {}, 'A chave fica guardada só neste navegador.'),
    el('p', { className: 'erro' }, mensagem),
    el('button', { className: 'principal' }, 'Entrar'));
  form.onsubmit = (e) => {
    e.preventDefault();
    config = { dono: dono.value.trim(), repo: repo.value.trim(), token: token.value.trim() };
    iniciar(true);
  };
  $('#abas').hidden = $('#sair').hidden = true;
  $('#tela').replaceChildren(form);
}

async function iniciar(guardar = false) {
  if (!config) return telaEntrar();
  $('#tela').replaceChildren(el('p', {}, 'Carregando…'));
  try {
    await carregar();
  } catch (e) {
    return telaEntrar(e.status ? e.message : 'Não foi possível falar com o GitHub. Verifique a internet.');
  }
  if (guardar) localStorage.setItem(CHAVE, JSON.stringify(config));
  $('#abas').hidden = $('#sair').hidden = false;
  desenhar();
}

$('#sair').onclick = () => {
  localStorage.removeItem(CHAVE);
  location.reload();
};
window.addEventListener('hashchange', desenhar);
window.addEventListener('beforeunload', (e) => { if (rascunho) e.preventDefault(); });
iniciar();
