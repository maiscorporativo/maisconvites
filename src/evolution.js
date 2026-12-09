'use strict';
// Cliente da Evolution API (servidor global definido no .env).
// Cada evento pode ter sua própria instância ('evento_<id>') conectada
// ao WhatsApp pessoal do admin do evento via QR code.

const TIMEOUT = 10000;

function base() {
  return String(process.env.EVOLUTION_API_URL || '').replace(/\/+$/, '');
}

function headers() {
  return { 'Content-Type': 'application/json', apikey: process.env.EVOLUTION_API_KEY };
}

function evolutionGlobalConfigurada() {
  return !!(process.env.EVOLUTION_API_URL && process.env.EVOLUTION_API_KEY);
}

function nomeInstancia(eventoId) {
  return `evento_${Number(eventoId)}`;
}

async function chamar(metodo, caminho, corpo, timeout = TIMEOUT) {
  const resp = await fetch(`${base()}${caminho}`, {
    method: metodo,
    headers: headers(),
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const dados = await resp.json().catch(() => ({}));
  return { resp, dados };
}

async function criarInstancia(nome) {
  const { resp, dados } = await chamar('POST', '/instance/create', {
    instanceName: nome, qrcode: true, integration: 'WHATSAPP-BAILEYS',
  });
  // 403/409 com "already in use" = instância já existe; não é erro para nós
  if (!resp.ok && !JSON.stringify(dados).toLowerCase().includes('already')) {
    throw new Error(extrairErro(dados));
  }
  return dados;
}

// QR code para parear o WhatsApp; retorna data URL base64 (ou null se já conectado)
async function qrInstancia(nome) {
  const { resp, dados } = await chamar('GET', `/instance/connect/${encodeURIComponent(nome)}`);
  if (!resp.ok) throw new Error(extrairErro(dados));
  const b64 = dados?.base64 || dados?.qrcode?.base64 || null;
  return b64 ? (b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`) : null;
}

// 'open' = conectado | 'connecting' | 'close' | 'nao_criada' | 'indisponivel'
async function estadoInstancia(nome) {
  if (!evolutionGlobalConfigurada()) return 'indisponivel';
  try {
    const { resp, dados } = await chamar('GET', `/instance/connectionState/${encodeURIComponent(nome)}`);
    if (resp.status === 404) return 'nao_criada';
    if (!resp.ok) return 'indisponivel';
    return dados?.instance?.state || dados?.state || 'close';
  } catch {
    return 'indisponivel';
  }
}

// Desconecta o WhatsApp e apaga a instância (best-effort)
async function removerInstancia(nome) {
  try { await chamar('DELETE', `/instance/logout/${encodeURIComponent(nome)}`); } catch {}
  try { await chamar('DELETE', `/instance/delete/${encodeURIComponent(nome)}`); } catch {}
}

// Envia texto; body v2 {number, text}, com fallback ao formato v1.
// opcoes.delay (ms): a Evolution mostra "digitando…" por esse tempo antes de entregar —
// deixa o envio com cara de humano (usado nos disparos segmentados de mensagens).
async function enviarTexto(nome, numero, texto, opcoes = {}) {
  const caminho = `/message/sendText/${encodeURIComponent(nome)}`;
  const delay = Number(opcoes.delay) || 0;
  // A Evolution só responde depois do "digitando…" + entrega: 10 s pode estourar e marcar
  // como falha uma mensagem que na verdade foi enviada
  const espera = TIMEOUT + delay + 20000;
  const { resp, dados } = await chamar('POST', caminho, { number: numero, text: texto, ...(delay ? { delay } : {}) }, espera);
  if (resp.ok) return dados;
  // Só tenta o formato antigo (v1) se a Evolution recusou o FORMATO do pedido. Qualquer outro
  // erro (número sem WhatsApp, instância caída…) é o erro verdadeiro: antes ele era escondido
  // pela resposta do formato antigo ("instance requires property text").
  if (resp.status === 400 && erroDeFormato(dados)) {
    const v1 = await chamar('POST', caminho, {
      number: numero, textMessage: { text: texto },
      ...(delay ? { options: { delay, presence: 'composing' } } : {}),
    }, espera);
    if (v1.resp.ok) return v1.dados;
    if (!erroDeFormato(v1.dados)) throw new Error(extrairErro(v1.dados));
  }
  throw new Error(extrairErro(dados, numero));
}

// Erro de validação do corpo do pedido (o servidor espera outro formato de mensagem)
function erroDeFormato(dados) {
  return /requires property|is not allowed|must be|textMessage|instance./i.test(JSON.stringify(dados || {}));
}

function extrairErro(dados, numero) {
  const d = dados?.response?.message || dados?.message || dados?.error || dados;
  // Evolution v2: número que não tem conta no WhatsApp → [{ exists: false, number, jid }]
  const lista = Array.isArray(d) ? d : [d];
  const semConta = lista.find(x => x && typeof x === 'object' && x.exists === false);
  if (semConta) return `o número +${semConta.number || numero || ''} não tem WhatsApp (confira DDI/DDD e o número no cadastro do convidado)`;
  if (Array.isArray(d) && d.every(x => typeof x === 'string')) return d.join('; ');
  return typeof d === 'string' ? d : JSON.stringify(d);
}

module.exports = {
  evolutionGlobalConfigurada, nomeInstancia,
  criarInstancia, qrInstancia, estadoInstancia, removerInstancia, enviarTexto,
};
