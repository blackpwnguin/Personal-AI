// Lightweight dashboard client used by skills to broadcast events.
const DASH_HTTP = process.env.PAI_DASHBOARD_HTTP || 'http://127.0.0.1:3003';

export async function sendEvent(evt: any) {
  try {
    const url = DASH_HTTP.replace(/\/$/, '') + '/api/events';
    const payload = { ts: Date.now(), ...evt };
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return true;
  } catch (e) {
    return false;
  }
}

export default { sendEvent };
