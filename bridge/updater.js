// SSR State · © 2026 bugkachu. Made by bugkachu.
// Оновлення з git: перевірити, чи є нова версія в репозиторії, і підтягнути її (git pull --ff-only).
// Працює через git-облікові дані того, хто встановив (SSH-ключ чи keychain), тож підходить і для приватного репозиторію.
'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ENV = {
  ...process.env,
  // Chrome запускає міст з мінімальним PATH — додаємо типові місця, де лежить git
  PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':'),
  GIT_TERMINAL_PROMPT: '0', // ніколи не чекати пароля в невидимому терміналі
};

function git(args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile('git', ['-C', ROOT, ...args], { env: ENV, timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout).trim(), err: String(stderr || (err && err.message) || '').trim() });
    });
  });
}

const localVersion = () => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version; } catch { return '?'; }
};

async function checkUpdate() {
  const local = localVersion();
  if (!fs.existsSync(path.join(ROOT, '.git'))) return { ok: true, git: false, local };
  const f = await git(['fetch', '--quiet']);
  if (!f.ok) return { ok: false, git: true, local, error: `git fetch: ${f.err.split('\n').pop()}` };
  const behind = await git(['rev-list', '--count', 'HEAD..@{u}']);
  if (!behind.ok) return { ok: false, git: true, local, error: 'немає upstream-гілки (git branch -u origin/main)' };
  const n = Number(behind.out) || 0;
  let remote = local;
  if (n) {
    const m = await git(['show', '@{u}:manifest.json']);
    try { remote = JSON.parse(m.out).version; } catch {}
  }
  return { ok: true, git: true, local, remote, behind: n };
}

// Зміна лише прав файлу (chmod +x install.sh) — не справжня зміна, її не рахуємо
const NOMODE = ['-c', 'core.fileMode=false'];

async function applyUpdate() {
  const st = await git([...NOMODE, 'status', '--porcelain', '--untracked-files=no']);
  let stashed = '';
  if (st.out) {
    // Локальні правки не губимо: відкладаємо в git stash (повернути: git stash pop), потім оновлюємось
    const files = st.out.split('\n').map(l => l.trim().replace(/^\S+\s+/, '')).join(', ');
    const s = await git([...NOMODE, 'stash', 'push', '-m', `ssr-state: перед оновленням ${new Date().toISOString().slice(0, 16)}`]);
    if (!s.ok) return { ok: false, error: `У папці змінені файли (${files}), а відкласти їх не вдалось: ${s.err.split('\n').pop()}` };
    stashed = files;
  }
  const p = await git([...NOMODE, 'pull', '--ff-only', '--quiet'], 60000);
  if (!p.ok) return { ok: false, error: `git pull: ${p.err.split('\n').pop()}` };
  return { ok: true, version: localVersion(), stashed };
}

module.exports = { checkUpdate, applyUpdate, localVersion };
