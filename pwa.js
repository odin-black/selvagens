// Faz o papel do window.claude fora do Claude: tudo fica guardado neste telemóvel (IndexedDB).
(() => {
  const open = new Promise((ok, no) => {
    const r = indexedDB.open('selvagem', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('docs'); r.result.createObjectStore('fotos'); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = async (store, mode, fn) => {
    const t = (await open).transaction(store, mode);
    const req = fn(t.objectStore(store));
    return new Promise((ok, no) => { t.oncomplete = () => ok(req?.result); t.onerror = t.onabort = () => no(t.error); });
  };

  const listeners = new Set();
  const emit = async l => {
    const range = IDBKeyRange.bound(l.path + '/', l.path + '/\uffff');
    const t = (await open).transaction('docs');
    const s = t.objectStore('docs'), keys = s.getAllKeys(range), vals = s.getAll(range);
    t.oncomplete = () => l.next({ docs: keys.result.map((k, i) => ({ id: k.slice(l.path.length + 1), data: () => vals.result[i] }))
      .filter(d => !d.id.includes('/')) });
    t.onerror = () => l.error(t.error);
  };
  const changed = path => listeners.forEach(l => { if (path.startsWith(l.path + '/')) emit(l); });

  const db = {
    doc: path => ({
      set: async body => { await run('docs', 'readwrite', s => s.put(body, path)); changed(path); },
      delete: async () => { await run('docs', 'readwrite', s => s.delete(path)); changed(path); }
    }),
    collection: path => ({ onSnapshot(next, error) { const l = { path, next, error }; listeners.add(l); emit(l).catch(error); } })
  };
  const assets = {
    upload: async file => { const id = crypto.randomUUID(); await run('fotos', 'readwrite', s => s.put(file, id)); return { id }; },
    delete: id => run('fotos', 'readwrite', s => s.delete(id))
  };
  const downloads = {
    async save({ filename, data }) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  };

  // As fotos abrem a partir do telemóvel, não de um servidor.
  addEventListener('click', async e => {
    const a = e.target.closest?.('a[href^="/_blob/"]');
    if (!a) return;
    e.preventDefault();
    const file = await run('fotos', 'readonly', s => s.get(decodeURIComponent(a.getAttribute('href').slice(7))));
    if (file) location.assign(URL.createObjectURL(file));
  });

  const has = { db, assets, downloads, user: { id: async () => 'local' }, sample: null };
  window.claude = { use: async name => name === 'db' ? open.then(() => db, () => null) : has[name] };
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
