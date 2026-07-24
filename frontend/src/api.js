// API 基础路径配置
// 开发环境通过 Vite 代理，生产环境可在此修改
const API_BASE = '';

async function request(url, options = {}) {
  const res = await fetch(`${API_BASE}${url}`, options);
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `请求失败 (${res.status})`);
  }
  return res;
}

export async function apiGet(url) {
  const res = await request(url);
  return res.json();
}

export async function apiPost(url, body) {
  const res = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

export async function apiGetBlob(url) {
  const res = await request(url);
  return res.blob();
}