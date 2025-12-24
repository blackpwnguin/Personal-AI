#!/usr/bin/env bun
// Simple status checker for ports 3002 and 3003
async function check(url: string) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    return res.ok;
  } catch (e) {
    return false;
  }
}

async function main() {
  const ports = [3002, 3003];
  for (const p of ports) {
    const ok = await check(`http://127.0.0.1:${p}/`);
    console.log(`${p}: ${ok ? '[ONLINE]' : '[OFFLINE]'}`);
  }
}

main().catch(e=>{ console.error(e); process.exit(1); });
