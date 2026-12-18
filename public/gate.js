(async () => {
  const root = document.getElementById('root');
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg || !tg.initData) return; // outside Telegram: stays blank
  tg.ready();
  tg.expand();
  let token;
  try {
    const r = await fetch('/api/tg-auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initData: tg.initData }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'error');
    token = d.token;
  } catch (e) { root.textContent = e.message; return; }
  window.__token = token;
  const get = async (f) => {
    const r = await fetch('/ui/' + f, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error(f);
    return r.text();
  };
  let styled = false;
  window.loadPage = async (page) => {
    try {
      const [html, js, css] = await Promise.all([get(page + '.html'), get(page + '.js'), styled ? '' : get('style.css')]);
      if (!styled) {
        const l = document.createElement('link');
        l.rel = 'stylesheet';
        l.href = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
        document.head.appendChild(l);
        styled = true;
      }
      root.innerHTML = html;
      await new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
        s.onload = () => { s.remove(); ok(); };
        s.onerror = no;
        document.body.appendChild(s);
      });
    } catch (e) { root.textContent = 'আবার খুলুন'; }
  };
  window.loadPage('app');
})();
