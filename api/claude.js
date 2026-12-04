const { Readable } = require('stream');

// Firestore settings/global.aiEnabled (관리자 AI 토글) — 공개 읽기 문서를 REST로 확인, 30초 캐시
const SETTINGS_URL = 'https://firestore.googleapis.com/v1/projects/backward-71d69/databases/(default)/documents/settings/global';
let aiCache = { value: false, at: 0 };
async function isAiEnabled() {
  if (Date.now() - aiCache.at < 30000) return aiCache.value;
  try {
    const r = await fetch(SETTINGS_URL);
    const j = r.ok ? await r.json() : {};
    aiCache = { value: j?.fields?.aiEnabled?.booleanValue === true, at: Date.now() };
  } catch (e) {
    aiCache = { value: false, at: Date.now() };
  }
  return aiCache.value;
}

module.exports = async function (req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST')   { res.status(405).json({ error: 'Method not allowed' }); return; }

  const { prompt, maxTokens: reqMaxTokens = 8000, system, userApiKey } = req.body || {};
  const maxTokens = Math.min(Math.max(parseInt(reqMaxTokens, 10) || 2500, 1), 8000);

  const userKey = userApiKey && typeof userApiKey === 'string' ? userApiKey.trim() : '';
  // 개인 키가 없으면 서버 키를 쓰는데, 관리자가 AI 모드를 켰을 때만 허용
  if (!userKey && !(await isAiEnabled())) {
    res.status(403).json({ error: 'AI 기능이 비활성화 상태입니다. 개인 API 키를 등록하면 사용할 수 있습니다.' });
    return;
  }
  if (typeof prompt === 'string' && prompt.length > 60000) {
    res.status(413).json({ error: '입력 내용이 너무 깁니다.' }); return;
  }

  // 사용자 제공 키 우선, 없으면 서버 환경변수 사용
  const rawKey = userKey || process.env.ANTHROPIC_API_KEY || '';
  if (!rawKey) { res.status(500).json({ error: 'API 키가 설정되지 않았습니다.' }); return; }
  if (!rawKey.startsWith('sk-ant-')) { res.status(400).json({ error: '유효하지 않은 Anthropic API 키 형식입니다. (sk-ant-로 시작해야 합니다)' }); return; }
  const apiKey = rawKey;
  if (!prompt) { res.status(400).json({ error: 'prompt required' }); return; }

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: maxTokens,
      stream: true,
      messages: [{ role: 'user', content: prompt }],
      ...(system ? { system } : {}),
    }),
  });

  if (!upstream.ok) {
    const err = await upstream.json().catch(() => ({}));
    res.status(upstream.status).json({ error: err?.error?.message || upstream.statusText });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  Readable.fromWeb(upstream.body).pipe(res);
};
