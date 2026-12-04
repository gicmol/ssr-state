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

async function applyUpdate() {
  const st = await git(['status', '--porcelain', '--untracked-files=no']);
  if (st.out) return { ok: false, error: 'У папці є локальні зміни файлів — оновлення скасовано, щоб їх не затерти' };
  const p = await git(['pull', '--ff-only', '--quiet'], 60000);
  if (!p.ok) return { ok: false, error: `git pull: ${p.err.split('\n').pop()}` };
  return { ok: true, version: localVersion() };
}

module.exports = { checkUpdate, applyUpdate, localVersion };
