// "18,40 Continente" ou "Continente 18,40" -> { cents, note }. Devolve null sem valor.
(() => {
const RULES = [[/continente|pingo|lidl|aldi|mercad|almo[cç]o|jantar|caf[eé]|restaurante/i, 'Alimentação'],
  [/galp|repsol|bp\b|gas[oó]leo|gasolina|uber|bolt|comboio|metro|portagem/i, 'Transporte'],
  [/renda|luz|edp|[aá]gua|g[aá]s\b|internet|meo|nos\b|vodafone/i, 'Casa'],
  [/farm[aá]cia|m[eé]dico|dentista|consulta/i, 'Saúde'],
  [/cinema|netflix|spotify|gin[aá]sio|bilhete/i, 'Lazer']];
function parseLine(text, parseCents) {
  const words = String(text).trim().split(/\s+/);
  for (const i of [0, words.length - 1]) {
    const cents = parseCents(words[i]);
    if (cents) return { cents, note: words.filter((_, j) => j !== i).join(' ').replace(/^€\s*|\s*€$/g, '').slice(0, 80) };
  }
  return null;
}
// Primeiro o que já usou com a mesma nota; depois palavras conhecidas.
function suggest(note, tx) {
  const same = tx.filter(r => r.type === 'expense' && r.note && r.note.toLowerCase() === note.toLowerCase()).sort((a, b) => b.date.localeCompare(a.date))[0];
  return same ? same.category : RULES.find(([re]) => re.test(note))?.[1] || 'Outros';
}
const api = { parseLine, suggest };
if (typeof module !== 'undefined') module.exports = api; else globalThis.Quick = api;
})();
