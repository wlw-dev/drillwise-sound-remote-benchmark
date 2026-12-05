let used = false;
window.addEventListener('message', event => {
  const data = event.data, port = event.ports[0];
  if (used || event.source !== window.parent || !port || data?.type !== 'DW_BEATS' || data.nonce !== location.hash.slice(1)) return;
  used = true;
  const worker = new Worker(new URL('./beat-worker.ts', import.meta.url), { type: 'module' });
  const stop = () => { worker.terminate(); port.close(); };
  port.onmessage = event => { if (event.data?.type === 'cancel') stop(); };
  window.addEventListener('pagehide', stop, { once: true });
  worker.onmessage = ({ data }) => {
    if (data.type === 'result') { port.postMessage(data, [data.rhythm.beats.buffer, data.rhythm.downbeats.buffer]); stop(); }
    else { port.postMessage(data); if (data.type === 'error') stop(); }
  };
  worker.onerror = () => { port.postMessage({ type: 'error' }); stop(); };
  port.postMessage({ type: 'ready' });
  worker.postMessage({ audio: data.audio }, [data.audio.buffer]);
});
