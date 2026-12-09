// Outbox window: Open, Retry, Delete for each mail that has not gone yet (audit P1-3).
const L = document.getElementById('list'), E = document.getElementById('empty');
const el = (t, cls, text) => { const e = document.createElement(t); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
async function draw() {
  const items = await window.rzOutbox.list();
  L.replaceChildren(); E.hidden = items.length > 0;
  for (const m of items) {
    const li = el('li');
    li.append(el('div', 'st' + (m.waiting ? '' : ' bad'), (m.waiting ? 'Waiting to send: ' : 'NOT SENT: ') + m.subject));
    li.append(el('div', 'meta', 'To: ' + m.to + (m.cc ? '   Cc: ' + m.cc : '') + (m.at ? '   ' + new Date(m.at).toLocaleString('en-IN') : '') + (m.problem ? '   Problem: ' + m.problem : '')));
    const b = (label, cls, fn) => { const x = el('button', cls, label); x.type = 'button'; x.onclick = async () => { x.disabled = true; await fn(); draw(); }; li.append(x); };
    b('Open', '', () => window.rzOutbox.open(m.id));
    b(m.waiting ? 'Send now' : 'Retry', 'main', () => window.rzOutbox.retry(m.id));
    b('Delete', '', () => window.rzOutbox.del(m.id));
    L.append(li);
  }
}
draw(); setInterval(draw, 10000);
