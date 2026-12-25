export async function api(path, { method = 'GET', body, signal } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {}, signal };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, opts);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw Object.assign(new Error('Cannot reach the server. Is it running?'), { status: 0 });
  }
  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    const message = data?.error || `Request failed (${res.status})`;
    throw Object.assign(new Error(message), { status: res.status, data });
  }
  return data;
}

export async function uploadBinary(path, blob, headers = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'application/octet-stream', ...headers },
      body: blob,
    });
  } catch {
    throw Object.assign(new Error('Upload failed — check your connection.'), { status: 0 });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) throw Object.assign(new Error(data?.error || `Upload failed (${res.status})`), { status: res.status });
  return data;
}

export async function uploadAudioBlob(blob, { filename = 'audio.wav', duration = 0, kind = 'clip' } = {}) {
  return uploadBinary('/audio', blob, {
    'Content-Type': blob.type || 'application/octet-stream',
    'X-File-Name': encodeURIComponent(filename),
    'X-Duration': String(Number.isFinite(duration) ? duration : 0),
    'X-Kind': kind,
  });
}

export async function uploadAvatar(blob) {
  return uploadBinary('/avatar', blob, { 'Content-Type': blob.type || 'image/jpeg' });
}
