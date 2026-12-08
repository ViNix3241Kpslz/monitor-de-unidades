/* ============================================================
   Interpretação pura da saída do ping (sem rede, sem SO).
   Usada pelo servidor e testável em milissegundos.
   ============================================================ */
'use strict';

/* Aceita a saída do ping do Windows (pt-BR/en-US) e do Linux/macOS.
   Retorna online, latência média, perda (0..1) e contagem de respostas. */
function parsePingOutput(text, count = 2, failed = false) {
  const output = String(text || '');
  const lines = output.split(/\r?\n/);
  const replies = lines.filter(line => {
    const s = line.trim();
    if (/ttl[=\s:]/i.test(s)) return true;
    return /^(?:resposta|reply|respuesta|réponse|antwort|antwort von)\b/i.test(s) &&
      /\d+(?:[.,]\d+)?\s*ms/i.test(s);
  });
  const times = [];
  for (const line of replies) {
    const m = line.match(/[=<]\s*(\d+(?:[.,]\d+)?)\s*ms/i);
    if (m) times.push(Number(m[1].replace(',', '.')));
  }
  let lossPct = null;
  const lossBefore = output.match(/(?:loss|perda|p[eé]rdida|perte|verlust)\D{0,24}(\d+(?:[.,]\d+)?)\s*%/i);
  const lossAfter = output.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+|of\s+|de\s+la\s+|des\s+)?(?:loss|perda|p[eé]rdida|perte|verlust)/i);
  if (lossAfter) lossPct = Number(lossAfter[1].replace(',', '.'));
  else if (lossBefore) lossPct = Number(lossBefore[1].replace(',', '.'));

  const recv = replies.length;
  const online = recv > 0 || (lossPct != null && lossPct < 100 && !failed);
  const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : null;
  const loss = lossPct != null
    ? Math.min(1, Math.max(0, lossPct / 100))
    : (online ? Math.max(0, 1 - recv / count) : 1);

  return {
    online,
    ms: online && avg != null ? Math.max(1, Math.round(avg)) : null,
    loss: online || loss != null ? Math.round(loss * 1000) / 1000 : null,
    sent: count,
    recv,
  };
}

module.exports = { parsePingOutput };
