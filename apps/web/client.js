const el = id => document.getElementById(id);
const currency = new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'});
let token = '';
let refreshTimer;
let revision = 0;
let latest;

async function refresh() {
  clearTimeout(refreshTimer);
  const current = ++revision;
  try {
    const response = await fetch('/status', {headers: {Authorization: `Bearer ${token}`}});
    if (!response.ok) throw Error(await response.text());
    const data = await response.json();
    if (current !== revision) return;
    latest=data;
    if (!['dev', 'prod'].includes(data.mode)) throw Error('Unknown server environment');
    el('environment').textContent = data.mode === 'dev' ? 'Dev' : 'Prod';
    el('orders').textContent = data.orderStatus;
    el('index').textContent = data.index;
    el('source').textContent = data.source === 'kite' ? 'Kite WebSocket' : 'CSV stream';
    const updates = data.updates.map(message => {
      const entry = document.createElement('li');
      entry.textContent = message;
      return entry;
    });
    el('updates').replaceChildren(...updates);
    el('state').textContent = data.state;
    el('events').textContent = data.events;
    el('intents').textContent = data.intents;
    el('capital').textContent = currency.format(data.capitalPaise / 100);
    el('loss').textContent = currency.format(data.maxLossPaise / 100);
    el('message').textContent = data.reason || (updates.length ? '' : data.message);
    el('start').disabled = !(data.canStart ?? (data.enabled && data.state !== 'Observing'));
    el('stop').disabled = !(data.canStop ?? (data.enabled && data.state === 'Observing'));
    el('live').hidden = data.mode !== 'prod';
    if (data.mode === 'prod') {
      el('account').textContent=data.account;
      el('feed').textContent=data.feedFresh?'Fresh':'Stale';
      el('net').textContent=data.netPaise==null?'Unknown':currency.format(data.netPaise/100);
      el('quantity').textContent=data.openQuantity??'Unknown';
      el('references').textContent=data.unresolved.join(', ') || 'None recorded';
      el('halt').textContent=data.halt || '—';
    }
    el('session').hidden = false;
    el('connect').hidden = true;
    refreshTimer = setTimeout(refresh, 1000);
  } catch (error) {
    if (current !== revision) return;
    el('session').hidden = true;
    el('connect').hidden = false;
    el('environment').textContent = 'Disconnected';
    el('error').textContent = error.message;
  }
}

el('connect').onsubmit = event => {
  event.preventDefault();
  token = el('key').value;
  el('key').value = '';
  el('error').textContent = '';
  void refresh();
};

for (const action of ['start', 'stop']) {
  el(action).onclick = async () => {
    const headers={Authorization:`Bearer ${token}`};
    if(action==='start' && latest?.mode==='prod'){
      if(!window.confirm(`Start funded Zerodha trading for ${latest.account} on ${latest.index}?\nCapital ${currency.format(latest.capitalPaise/100)}. Session loss threshold ${currency.format(latest.maxLossPaise/100)}.`))return;
      headers['X-Tommy-Confirmation']=latest.confirmation;
    }
    clearTimeout(refreshTimer);
    revision++;
    el('start').disabled = el('stop').disabled = true;
    el('error').textContent = '';
    try {
      const response = await fetch('/' + action, {method: 'POST', headers});
      if (!response.ok) throw Error(await response.text());
    } catch (error) {
      el('error').textContent = error.message;
    }
    await refresh();
  };
}
