import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import express, { type Express, type Request, type Response } from 'express';
import type Provider from 'oidc-provider';
import { ALL_SCOPES, type HomemcpConfig, type Scope } from '@homemcp/core';
import type { HomemcpDb } from '../db/database.js';
import type { ConfirmationGate } from '../jobs/confirm.js';
import type { PlanManager } from '../jobs/plans.js';
import { listOAuthClients, revokeOAuthClientAndGrants } from './adapter.js';
import type { PatManager } from './pats.js';
import type { OwnerAuthService } from './webauthn.js';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers.cookie ?? '';
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function signSessionCookie(
  payload: { sub: string; authTime: number; csrf: string; exp: number },
  secretKey: string,
): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', `sess:${secretKey}`).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySessionCookie(
  cookieVal: string | undefined,
  secretKey: string,
): { sub: string; authTime: number; csrf: string; exp: number } | null {
  if (!cookieVal) return null;
  const [data, sig] = cookieVal.split('.');
  if (!data || !sig) return null;
  const expected = createHmac('sha256', `sess:${secretKey}`).update(data).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as {
      sub: string;
      authTime: number;
      csrf: string;
      exp: number;
    };
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function buildCspHeader(nonce: string, formAction = "'self'"): string {
  return `default-src 'none'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src 'self' data:; form-action ${formAction}; frame-ancestors 'none'`;
}

function cspFormActionForRedirect(redirectUri: string): string {
  if (!redirectUri) return "'self'";
  try {
    const u = new URL(redirectUri);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && u.origin && u.origin !== 'null') {
      return `'self' ${u.origin}`;
    }
    if (/^[a-z][a-z0-9+.-]*:$/i.test(u.protocol)) {
      return `'self' ${u.protocol}`;
    }
  } catch {
    // ignore malformed URI and fall back to strict 'self'
  }
  return "'self'";
}

const SCOPE_META: Record<Scope, { label: string; description: string; badgeClass: string }> = {
  'homemcp:read': {
    label: 'Read',
    description: 'Inspect server health, containers, logs, media libraries, backups, and routes.',
    badgeClass: 'badge-info',
  },
  'homemcp:operate': {
    label: 'Operate',
    description: 'Trigger library scans, downloads, playlist updates, and non-protected restarts.',
    badgeClass: 'badge-warn',
  },
  'homemcp:admin': {
    label: 'Admin',
    description: 'Plan & apply deployments, updates, file edits, restores, and network exposure.',
    badgeClass: 'badge-danger',
  },
  'homemcp:audit': {
    label: 'Audit',
    description: 'Query the gateway audit log and security event history.',
    badgeClass: 'badge-neutral',
  },
};

const ICON_BRAND = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/><circle cx="7.5" cy="7" r="1" fill="currentColor"/><circle cx="7.5" cy="17" r="1" fill="currentColor"/><path d="M12 7h5M12 17h5"/></svg>`;
const ICON_KEY = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>`;
const ICON_SHIELD = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
const ICON_CHECK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ICON_ALERT = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

const UI_CSS = `
:root{
  --bg:#090d16;
  --bg-accent:radial-gradient(ellipse 80% 50% at 50% -10%, rgba(56,189,248,.16), transparent 70%), radial-gradient(ellipse 60% 40% at 90% 100%, rgba(99,102,241,.12), transparent 70%);
  --surface:rgba(15,23,42,.86);
  --surface-elevated:rgba(30,41,59,.62);
  --surface-inset:#0b1120;
  --border:rgba(148,163,184,.16);
  --border-strong:rgba(148,163,184,.28);
  --text:#f1f5f9;
  --text-soft:#cbd5e1;
  --text-muted:#94a3b8;
  --primary:#3b82f6;
  --primary-hover:#2563eb;
  --primary-glow:rgba(59,130,246,.28);
  --success:#10b981;
  --success-hover:#059669;
  --success-bg:rgba(16,185,129,.12);
  --success-border:rgba(16,185,129,.35);
  --warn:#f59e0b;
  --warn-bg:rgba(245,158,11,.12);
  --warn-border:rgba(245,158,11,.35);
  --danger:#ef4444;
  --danger-hover:#dc2626;
  --danger-bg:rgba(239,68,68,.12);
  --danger-border:rgba(239,68,68,.35);
  --info-bg:rgba(56,189,248,.12);
  --info-border:rgba(56,189,248,.32);
  --info-text:#7dd3fc;
  --shadow:0 24px 60px -15px rgba(2,6,23,.75), 0 0 0 1px rgba(255,255,255,.04) inset;
  --radius:16px;
  --radius-sm:10px;
  --font-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --font-mono:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono",monospace;
}
@media (prefers-color-scheme:light){
  :root{
    --bg:#f1f5f9;
    --bg-accent:radial-gradient(ellipse 80% 50% at 50% -10%, rgba(59,130,246,.12), transparent 70%), radial-gradient(ellipse 60% 40% at 90% 100%, rgba(99,102,241,.08), transparent 70%);
    --surface:rgba(255,255,255,.94);
    --surface-elevated:rgba(248,250,252,.9);
    --surface-inset:#f8fafc;
    --border:rgba(15,23,42,.1);
    --border-strong:rgba(15,23,42,.2);
    --text:#0f172a;
    --text-soft:#334155;
    --text-muted:#64748b;
    --primary:#2563eb;
    --primary-hover:#1d4ed8;
    --primary-glow:rgba(37,99,235,.22);
    --success-bg:rgba(16,185,129,.1);
    --success-border:rgba(16,185,129,.35);
    --warn-bg:rgba(245,158,11,.12);
    --warn-border:rgba(245,158,11,.4);
    --danger-bg:rgba(239,68,68,.09);
    --danger-border:rgba(239,68,68,.35);
    --info-bg:rgba(37,99,235,.08);
    --info-border:rgba(37,99,235,.24);
    --info-text:#1d4ed8;
    --shadow:0 20px 45px -15px rgba(15,23,42,.14), 0 0 0 1px rgba(15,23,42,.04);
  }
}
*,*::before,*::after{box-sizing:border-box}
html,body{min-height:100%;margin:0}
body{
  font-family:var(--font-sans);
  background-color:var(--bg);
  background-image:var(--bg-accent);
  background-attachment:fixed;
  color:var(--text);
  line-height:1.55;
  padding:clamp(1rem,3vw,2.5rem) 1rem;
  -webkit-font-smoothing:antialiased;
}
.shell{width:100%;max-width:520px;margin:0 auto}
.shell.shell-wide{max-width:780px}
.topbar{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:.75rem;
  margin-bottom:1rem;
  padding:0 .25rem;
}
.brand{
  display:inline-flex;
  align-items:center;
  gap:.6rem;
  color:var(--text);
  text-decoration:none;
  font-weight:700;
  font-size:1.05rem;
  letter-spacing:-.02em;
}
.brand-mark{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  width:34px;
  height:34px;
  border-radius:10px;
  background:linear-gradient(135deg,#3b82f6,#6366f1);
  color:#fff;
  box-shadow:0 6px 18px -4px rgba(59,130,246,.55);
}
.card{
  background:var(--surface);
  backdrop-filter:blur(14px);
  -webkit-backdrop-filter:blur(14px);
  border:1px solid var(--border);
  border-radius:var(--radius);
  padding:clamp(1.25rem,3vw,2rem);
  box-shadow:var(--shadow);
}
h1{font-size:1.45rem;font-weight:700;letter-spacing:-.025em;margin:0 0 .35rem;color:var(--text)}
h2{font-size:1.05rem;font-weight:650;letter-spacing:-.015em;margin:1.5rem 0 .75rem;color:var(--text)}
h3{font-size:.85rem;font-weight:650;text-transform:uppercase;letter-spacing:.06em;color:var(--text-muted);margin:1.25rem 0 .5rem}
p{margin:.4rem 0 1rem}
.lead{color:var(--text-muted);font-size:.95rem;margin-bottom:1.35rem}
.muted{color:var(--text-muted);font-size:.875rem}
.mono{font-family:var(--font-mono);font-size:.84em}
code{
  font-family:var(--font-mono);
  font-size:.85em;
  background:var(--surface-inset);
  border:1px solid var(--border);
  padding:.15rem .45rem;
  border-radius:6px;
  word-break:break-all;
}
pre{
  font-family:var(--font-mono);
  font-size:.82rem;
  line-height:1.5;
  background:var(--surface-inset);
  border:1px solid var(--border);
  border-radius:var(--radius-sm);
  padding:.9rem 1rem;
  overflow:auto;
  margin:.5rem 0 1rem;
  color:var(--text-soft);
}
.badge{
  display:inline-flex;
  align-items:center;
  gap:.35rem;
  padding:.2rem .6rem;
  border-radius:999px;
  font-size:.75rem;
  font-weight:600;
  letter-spacing:.02em;
  border:1px solid var(--border);
  background:var(--surface-elevated);
  color:var(--text-soft);
  white-space:nowrap;
}
.badge-info{background:var(--info-bg);border-color:var(--info-border);color:var(--info-text)}
.badge-ok{background:var(--success-bg);border-color:var(--success-border);color:var(--success)}
.badge-warn{background:var(--warn-bg);border-color:var(--warn-border);color:var(--warn)}
.badge-danger{background:var(--danger-bg);border-color:var(--danger-border);color:var(--danger)}
.badge-neutral{background:var(--surface-elevated);border-color:var(--border);color:var(--text-muted)}
.field{display:block;margin-bottom:1rem}
.field-label{display:block;font-size:.85rem;font-weight:600;color:var(--text-soft);margin-bottom:.4rem}
input[type=text],input[type=password]{
  width:100%;
  padding:.68rem .85rem;
  border-radius:var(--radius-sm);
  border:1px solid var(--border-strong);
  background:var(--surface-inset);
  color:var(--text);
  font-size:.95rem;
  font-family:inherit;
  transition:border-color .15s,box-shadow .15s;
}
input[type=text]:focus,input[type=password]:focus{
  outline:none;
  border-color:var(--primary);
  box-shadow:0 0 0 3px var(--primary-glow);
}
.input-otp{font-family:var(--font-mono);letter-spacing:.12em;font-size:1rem}
button,.btn{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:.5rem;
  background:var(--primary);
  color:#fff;
  border:1px solid transparent;
  border-radius:var(--radius-sm);
  padding:.68rem 1.15rem;
  font-size:.92rem;
  font-weight:600;
  font-family:inherit;
  cursor:pointer;
  text-decoration:none;
  transition:background .15s,transform .08s,box-shadow .15s,opacity .15s;
  box-shadow:0 4px 14px -3px var(--primary-glow);
}
button:hover,.btn:hover{background:var(--primary-hover)}
button:active,.btn:active{transform:translateY(1px)}
button:disabled{opacity:.55;cursor:not-allowed;transform:none}
button.btn-full,.btn.btn-full{width:100%}
button.btn-success{background:var(--success);box-shadow:0 4px 14px -3px rgba(16,185,129,.35)}
button.btn-success:hover{background:var(--success-hover)}
button.danger,.btn.danger{
  background:var(--danger-bg);
  color:var(--danger);
  border-color:var(--danger-border);
  box-shadow:none;
}
button.danger:hover,.btn.danger:hover{background:var(--danger);color:#fff}
button.btn-secondary,.btn.btn-secondary{
  background:var(--surface-elevated);
  color:var(--text-soft);
  border-color:var(--border-strong);
  box-shadow:none;
}
button.btn-secondary:hover,.btn.btn-secondary:hover{background:var(--border)}
button.btn-sm{padding:.38rem .75rem;font-size:.8rem;border-radius:8px}
.actions{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;margin-top:1.25rem}
.actions-end{justify-content:flex-end}
.inline-form{display:inline-flex;margin:0}
.divider{
  display:flex;
  align-items:center;
  gap:.75rem;
  margin:1.35rem 0;
  color:var(--text-muted);
  font-size:.8rem;
  text-transform:uppercase;
  letter-spacing:.08em;
}
.divider::before,.divider::after{content:"";flex:1;height:1px;background:var(--border)}
.alert{
  display:flex;
  align-items:flex-start;
  gap:.65rem;
  padding:.8rem .95rem;
  border-radius:var(--radius-sm);
  border:1px solid var(--border);
  font-size:.88rem;
  margin:.75rem 0;
}
.alert-err{background:var(--danger-bg);border-color:var(--danger-border);color:#fecaca}
.alert-warn{background:var(--warn-bg);border-color:var(--warn-border);color:#fde68a}
.alert-ok{background:var(--success-bg);border-color:var(--success-border);color:#a7f3d0}
.alert-info{background:var(--info-bg);border-color:var(--info-border);color:var(--info-text)}
@media (prefers-color-scheme:light){
  .alert-err{color:#991b1b}
  .alert-warn{color:#92400e}
  .alert-ok{color:#065f46}
}
.err{color:#fca5a5;font-size:.88rem;margin:.5rem 0;min-height:1.2em}
.err:empty{display:none}
@media (prefers-color-scheme:light){.err{color:#dc2626}}
.meta-box{
  background:var(--surface-inset);
  border:1px solid var(--border);
  border-radius:var(--radius-sm);
  padding:.85rem 1rem;
  margin-bottom:1.15rem;
  display:grid;
  gap:.45rem;
}
.meta-row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:.5rem;font-size:.86rem}
.meta-key{color:var(--text-muted);font-weight:500}
.scope-list{display:grid;gap:.6rem;margin:.75rem 0 1.25rem}
.scope-item{
  display:flex;
  align-items:flex-start;
  gap:.75rem;
  padding:.8rem .95rem;
  border-radius:var(--radius-sm);
  border:1px solid var(--border);
  background:var(--surface-inset);
  cursor:pointer;
  transition:border-color .15s,background .15s;
}
.scope-item:hover{border-color:var(--border-strong);background:var(--surface-elevated)}
.scope-item input[type=checkbox]{
  margin-top:.2rem;
  width:1.05rem;
  height:1.05rem;
  accent-color:var(--primary);
  cursor:pointer;
  flex:0 0 auto;
}
.scope-body{flex:1;min-width:0}
.scope-head{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.2rem}
.scope-desc{font-size:.82rem;color:var(--text-muted);line-height:1.4}
.stats-grid{
  display:grid;
  grid-template-columns:repeat(3,minmax(0,1fr));
  gap:.75rem;
  margin:1rem 0 1.5rem;
}
.stat-card{
  background:var(--surface-inset);
  border:1px solid var(--border);
  border-radius:var(--radius-sm);
  padding:.85rem 1rem;
}
.stat-val{font-size:1.45rem;font-weight:700;letter-spacing:-.02em;color:var(--text)}
.stat-lbl{font-size:.78rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em}
.item-list{display:grid;gap:.6rem;margin-bottom:1.25rem}
.item-row{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  justify-content:space-between;
  gap:.75rem;
  padding:.85rem 1rem;
  border-radius:var(--radius-sm);
  border:1px solid var(--border);
  background:var(--surface-inset);
}
.item-main{display:grid;gap:.25rem;min-width:0;flex:1}
.item-title{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;font-weight:600;font-size:.93rem}
.item-sub{font-size:.8rem;color:var(--text-muted);display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
.empty-state{
  padding:1.15rem;
  border-radius:var(--radius-sm);
  border:1px dashed var(--border-strong);
  text-align:center;
  color:var(--text-muted);
  font-size:.88rem;
}
.two-col{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.85rem;margin:.85rem 0}
.panel{
  background:var(--surface-inset);
  border:1px solid var(--border);
  border-radius:var(--radius-sm);
  padding:.9rem 1rem;
}
.panel h3{margin-top:0}
.clean-list{margin:.4rem 0 0;padding-left:1.15rem;color:var(--text-soft);font-size:.88rem}
.clean-list li{margin:.3rem 0}
.diff-box{
  font-family:var(--font-mono);
  font-size:.8rem;
  line-height:1.55;
  background:var(--surface-inset);
  border:1px solid var(--border);
  border-radius:var(--radius-sm);
  padding:.65rem 0;
  overflow:auto;
  max-height:320px;
  margin:.4rem 0 1rem;
}
.diff-line{display:block;padding:.05rem .9rem;white-space:pre}
.diff-add{background:rgba(16,185,129,.14);color:#6ee7b7}
.diff-del{background:rgba(239,68,68,.14);color:#fca5a5}
.diff-hunk{background:rgba(56,189,248,.1);color:#7dd3fc}
@media (prefers-color-scheme:light){
  .diff-add{color:#065f46}
  .diff-del{color:#991b1b}
  .diff-hunk{color:#0369a1}
}
.qr-wrap{
  display:inline-flex;
  padding:.75rem;
  border-radius:12px;
  background:#fff;
  border:1px solid var(--border);
  margin:.5rem 0 .85rem;
}
.qr-wrap img{display:block;width:180px;height:180px}
.secret-row{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin:.5rem 0}
.token-box{
  font-family:var(--font-mono);
  font-size:.9rem;
  word-break:break-all;
  background:var(--surface-inset);
  border:1px solid var(--border-strong);
  border-radius:var(--radius-sm);
  padding:1rem;
  margin:.85rem 0;
  user-select:all;
}
.step-box{
  background:var(--warn-bg);
  border:1px solid var(--warn-border);
  border-radius:var(--radius-sm);
  padding:1rem;
  margin-top:1rem;
}
.footer-note{text-align:center;color:var(--text-muted);font-size:.78rem;margin-top:1rem}
@media (max-width:600px){
  .stats-grid{grid-template-columns:1fr}
  .two-col{grid-template-columns:1fr}
}
`;

function renderLayout(
  title: string,
  body: string,
  nonce: string,
  opts?: { wide?: boolean; section?: string },
): string {
  const shellCls = opts?.wide ? 'shell shell-wide' : 'shell';
  const sectionBadge = opts?.section
    ? `<span class="badge badge-neutral">${escapeHtml(opts.section)}</span>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="dark light" />
  <title>${escapeHtml(title)} — homemcp</title>
  <style nonce="${nonce}">${UI_CSS}</style>
</head>
<body>
  <div class="${shellCls}">
    <header class="topbar">
      <a class="brand" href="/account">
        <span class="brand-mark">${ICON_BRAND}</span>
        <span>homemcp</span>
      </a>
      ${sectionBadge}
    </header>
    <main class="card">${body}</main>
    <p class="footer-note">Authenticated MCP control plane &middot; Strict CSP &amp; out-of-band confirmation</p>
  </div>
</body>
</html>`;
}

function renderDiffHtml(diff: string): string {
  const raw = diff || '(no diff)';
  const lines = raw.split('\n').map((line) => {
    const safe = escapeHtml(line);
    if (line.startsWith('+') && !line.startsWith('+++')) {
      return `<span class="diff-line diff-add">${safe}</span>`;
    }
    if (line.startsWith('-') && !line.startsWith('---')) {
      return `<span class="diff-line diff-del">${safe}</span>`;
    }
    if (line.startsWith('@@')) {
      return `<span class="diff-line diff-hunk">${safe}</span>`;
    }
    return `<span class="diff-line">${safe}</span>`;
  });
  return `<div class="diff-box">${lines.join('')}</div>`;
}

function statusBadgeClass(status: string): string {
  if (status === 'approved' || status === 'active') return 'badge-ok';
  if (status === 'rejected' || status === 'revoked' || status === 'expired') return 'badge-danger';
  return 'badge-warn';
}

const WEBAUTHN_HELPER_JS = `
async function b64uToBuf(s){const b=s.replace(/-/g,'+').replace(/_/g,'/');const pad='='.repeat((4-b.length%4)%4);const raw=atob(b+pad);return Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer;}
function bufToB64u(buf){const bytes=new Uint8Array(buf);let bin='';for(const b of bytes)bin+=String.fromCharCode(b);return btoa(bin).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');}
async function runPasskeyReg(beginUrl, finishUrl, nameInputId, extraBody){
  const r1=await fetch(beginUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(extraBody||{})});
  const opts=await r1.json();
  if(!r1.ok)throw new Error(opts.error||'Registration start failed');
  opts.challenge=await b64uToBuf(opts.challenge);
  opts.user.id=await b64uToBuf(opts.user.id);
  if(opts.excludeCredentials){opts.excludeCredentials=await Promise.all(opts.excludeCredentials.map(async c=>({...c,id:await b64uToBuf(c.id)})));}
  const cred=await navigator.credentials.create({publicKey:opts});
  const payload={id:cred.id,rawId:bufToB64u(cred.rawId),type:cred.type,response:{clientDataJSON:bufToB64u(cred.response.clientDataJSON),attestationObject:bufToB64u(cred.response.attestationObject),transports:cred.response.getTransports?cred.response.getTransports():[]}};
  const r2=await fetch(finishUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...extraBody,response:payload,name:document.getElementById(nameInputId)?.value||'Passkey'})});
  const j=await r2.json();if(!r2.ok)throw new Error(j.error||'Registration verify failed');return j;
}
async function runPasskeyAuth(beginUrl, finishUrl, extraBody){
  const r1=await fetch(beginUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(extraBody||{})});
  const opts=await r1.json();
  if(!r1.ok)throw new Error(opts.error||'Auth start failed');
  opts.challenge=await b64uToBuf(opts.challenge);
  if(opts.allowCredentials){opts.allowCredentials=await Promise.all(opts.allowCredentials.map(async c=>({...c,id:await b64uToBuf(c.id)})));}
  const cred=await navigator.credentials.get({publicKey:opts});
  const payload={id:cred.id,rawId:bufToB64u(cred.rawId),type:cred.type,response:{clientDataJSON:bufToB64u(cred.response.clientDataJSON),authenticatorData:bufToB64u(cred.response.authenticatorData),signature:bufToB64u(cred.response.signature),userHandle:cred.response.userHandle?bufToB64u(cred.response.userHandle):null}};
  const r2=await fetch(finishUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...extraBody,response:payload})});
  const j=await r2.json();if(!r2.ok)throw new Error(j.error||'Auth verify failed');return j;
}
function bindCopyBtn(btn, text){
  if(!btn)return;
  btn.addEventListener('click',async()=>{
    try{
      await navigator.clipboard.writeText(text);
      const prev=btn.textContent;
      btn.textContent='Copied';
      setTimeout(()=>{btn.textContent=prev;},1600);
    }catch(_e){}
  });
}`;

const FORM_SUBMIT_HELPER_JS = `
for(const f of document.querySelectorAll('form[data-json-redirect]')){
  f.addEventListener('submit',async(e)=>{
    e.preventDefault();
    const errEl=document.getElementById('form-err');
    if(errEl)errEl.textContent='';
    const btns=[...document.querySelectorAll('button[type="submit"]')];
    for(const b of btns)b.disabled=true;
    try{
      const body=new URLSearchParams(new FormData(f));
      const r=await fetch(f.action,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body});
      const j=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(j.error||'Request failed ('+r.status+')');
      if(j.redirectTo){location.href=j.redirectTo;return;}
      for(const b of btns)b.disabled=false;
    }catch(err){
      if(errEl)errEl.textContent=err instanceof Error?err.message:String(err);
      for(const b of btns)b.disabled=false;
    }
  });
}`;

export function registerAuthUiRoutes(
  app: Express,
  deps: {
    db: HomemcpDb;
    config: HomemcpConfig;
    provider: Provider;
    authService: OwnerAuthService;
    pats: PatManager;
    plans?: PlanManager | undefined;
    confirmations?: ConfirmationGate | undefined;
    mcpResourceUrl: string;
  },
): void {
  const { db, config, provider, authService, pats, plans, confirmations } = deps;

  app.use((req, res, next) => {
    if (
      req.path.startsWith('/oauth/interaction') ||
      req.path.startsWith('/account') ||
      req.path.startsWith('/confirm')
    ) {
      const nonce = randomBytes(16).toString('base64');
      res.locals['cspNonce'] = nonce;
      res.setHeader('Content-Security-Policy', buildCspHeader(nonce));
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
    }
    next();
  });

  const setSession = (res: Response, authTime: number) => {
    const csrf = randomBytes(16).toString('hex');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const val = signSessionCookie({ sub: 'owner', authTime, csrf, exp }, config.auth.secretKey);
    const secureAttr = config.server.publicUrl.startsWith('https://') ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `homemcp_sess=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600${secureAttr}`,
    );
    return csrf;
  };

  const getSession = (req: Request) =>
    verifySessionCookie(parseCookies(req)['homemcp_sess'], config.auth.secretKey);

  // 1) Bootstrap page
  app.get('/account/bootstrap', (req, res) => {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : '';
    const nonce = String(res.locals['cspNonce'] ?? '');
    if (!token) {
      res.status(400).send(
        renderLayout(
          'Bootstrap',
          `<h1>Owner Bootstrap</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>Missing bootstrap token. Generate a fresh one-time URL via <code>homemcp auth bootstrap</code>.</span></div>`,
          nonce,
          { section: 'Setup' },
        ),
      );
      return;
    }
    const html = renderLayout(
      'Owner Bootstrap',
      `<h1>Bootstrap Owner Access</h1>
      <p class="lead">Enroll your primary hardware or platform Passkey, then save your TOTP secret and one-time recovery codes.</p>
      <label class="field">
        <span class="field-label">Passkey Label</span>
        <input id="pk-name" type="text" value="Primary Passkey" autocomplete="off" />
      </label>
      <button id="btn-reg" class="btn-full" type="button">${ICON_KEY}<span>Register Passkey &amp; Setup TOTP</span></button>
      <p id="reg-err" class="err"></p>
      <div id="out"></div>
      <script nonce="${nonce}">${WEBAUTHN_HELPER_JS}
      const regBtn=document.getElementById('btn-reg');
      const regErr=document.getElementById('reg-err');
      regBtn.onclick=async()=>{
        regErr.textContent='';
        regBtn.disabled=true;
        try{
          const r=await runPasskeyReg('/account/bootstrap/webauthn/begin','/account/bootstrap/webauthn/finish','pk-name',{token:${JSON.stringify(token)}});
          const out=document.getElementById('out');
          out.replaceChildren();
          const okBanner=document.createElement('div');
          okBanner.className='alert alert-ok';
          okBanner.textContent='Passkey enrolled. Scan the QR code below and store your recovery codes somewhere safe.';
          const h2=document.createElement('h2');
          h2.textContent='TOTP & Recovery Codes';
          const qrWrap=document.createElement('div');
          qrWrap.className='qr-wrap';
          const img=document.createElement('img');
          img.src=r.totp.qrDataUrl;
          img.alt='TOTP QR Code';
          qrWrap.appendChild(img);
          const secRow=document.createElement('div');
          secRow.className='secret-row';
          const secLbl=document.createElement('span');
          secLbl.className='muted';
          secLbl.textContent='Manual secret:';
          const secCode=document.createElement('code');
          secCode.textContent=r.totp.secret;
          const copySec=document.createElement('button');
          copySec.type='button';
          copySec.className='btn-secondary btn-sm';
          copySec.textContent='Copy Secret';
          bindCopyBtn(copySec,r.totp.secret);
          secRow.append(secLbl,secCode,copySec);
          const codesPre=document.createElement('pre');
          const codesText=r.totp.recoveryCodes.join('\\n');
          codesPre.textContent=codesText;
          const act=document.createElement('div');
          act.className='actions';
          const copyCodes=document.createElement('button');
          copyCodes.type='button';
          copyCodes.className='btn-secondary';
          copyCodes.textContent='Copy Recovery Codes';
          bindCopyBtn(copyCodes,codesText);
          const go=document.createElement('a');
          go.className='btn';
          go.href='/account';
          go.textContent='Open Account Portal';
          act.append(copyCodes,go);
          out.append(okBanner,h2,qrWrap,secRow,codesPre,act);
        }catch(e){
          regErr.textContent=e instanceof Error?e.message:String(e);
          regBtn.disabled=false;
        }
      };</script>`,
      nonce,
      { section: 'Owner Setup' },
    );
    res.type('html').send(html);
  });

  app.post('/account/bootstrap/webauthn/begin', express.json(), async (req, res) => {
    try {
      const token = String((req.body as { token?: string })?.token ?? '');
      if (!token) {
        res.status(400).json({ error: 'Missing token' });
        return;
      }
      const options = await authService.beginPasskeyRegistration(`boot:${token.slice(0, 12)}`);
      res.json(options);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  app.post('/account/bootstrap/webauthn/finish', express.json(), async (req, res) => {
    try {
      const body = req.body as {
        token?: string;
        name?: string;
        response?: RegistrationResponseJSON;
      };
      if (!body.token || !body.response || !pats.consumeBootstrapToken(body.token)) {
        res.status(403).json({ error: 'Invalid or expired bootstrap token' });
        return;
      }
      const key = await authService.finishPasskeyRegistration(
        `boot:${body.token.slice(0, 12)}`,
        body.response,
        body.name ?? 'Primary Passkey',
      );
      const totp = await authService.setupTotp();
      setSession(res, Math.floor(Date.now() / 1000));
      res.json({ ok: true, credentialId: key.credential_id, totp });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  // 2) OIDC Interaction: Login & Consent
  app.get('/oauth/interaction/:uid', async (req, res) => {
    const nonce = String(res.locals['cspNonce'] ?? '');
    try {
      const details = await provider.interactionDetails(req, res);
      const { uid, prompt, params } = details;
      const clientId = typeof params['client_id'] === 'string' ? params['client_id'] : 'unknown';
      const redirectUri = typeof params['redirect_uri'] === 'string' ? params['redirect_uri'] : '';
      res.setHeader(
        'Content-Security-Policy',
        buildCspHeader(nonce, cspFormActionForRedirect(redirectUri)),
      );

      if (prompt.name === 'login') {
        const html = renderLayout(
          'Sign In',
          `<h1>Sign in to homemcp</h1>
          <p class="lead">Verify your identity to authorize an MCP client session.</p>
          <div class="meta-box">
            <div class="meta-row">
              <span class="meta-key">Requesting client</span>
              <code>${escapeHtml(clientId)}</code>
            </div>
          </div>
          <button id="btn-pk" class="btn-full" type="button">${ICON_KEY}<span>Sign in with Passkey</span></button>
          <p id="pk-err" class="err"></p>
          <div class="divider">or use authenticator code</div>
          <form data-json-redirect="1" method="post" action="/oauth/interaction/${escapeHtml(uid)}/totp">
            <label class="field">
              <span class="field-label">TOTP or Recovery Code</span>
              <input class="input-otp" name="code" type="text" autocomplete="one-time-code" placeholder="6-digit code or recovery code" required />
            </label>
            <button type="submit" class="btn-secondary btn-full">Verify Code</button>
          </form>
          <p id="form-err" class="err"></p>
          <script nonce="${nonce}">${WEBAUTHN_HELPER_JS}${FORM_SUBMIT_HELPER_JS}
          const pkBtn=document.getElementById('btn-pk');
          pkBtn.onclick=async()=>{
            document.getElementById('pk-err').textContent='';
            pkBtn.disabled=true;
            try{
              const r=await runPasskeyAuth('/oauth/interaction/${encodeURIComponent(uid)}/webauthn/begin','/oauth/interaction/${encodeURIComponent(uid)}/webauthn/finish',{});
              if(r.redirectTo)location.href=r.redirectTo;
            }catch(e){
              document.getElementById('pk-err').textContent=e instanceof Error?e.message:String(e);
              pkBtn.disabled=false;
            }
          };</script>`,
          nonce,
          { section: 'OAuth 2.1 Sign-In' },
        );
        res.type('html').send(html);
        return;
      }

      if (prompt.name === 'consent') {
        const reqScopeStr = typeof params['scope'] === 'string' ? params['scope'] : 'homemcp:read';
        const reqScopes = reqScopeStr.split(/\s+/).filter(Boolean);
        const homemcpScopes = ALL_SCOPES.filter((s) => reqScopes.includes(s));
        const scopesToShow = homemcpScopes.length > 0 ? homemcpScopes : ['homemcp:read' as Scope];

        const checkboxes = scopesToShow
          .map((s) => {
            const meta = SCOPE_META[s];
            return `<label class="scope-item">
              <input type="checkbox" name="scopes" value="${escapeHtml(s)}" checked />
              <div class="scope-body">
                <div class="scope-head">
                  <code>${escapeHtml(s)}</code>
                  <span class="badge ${meta.badgeClass}">${escapeHtml(meta.label)}</span>
                </div>
                <div class="scope-desc">${escapeHtml(meta.description)}</div>
              </div>
            </label>`;
          })
          .join('');

        const html = renderLayout(
          'Authorize Access',
          `<h1>Authorize MCP Client</h1>
          <p class="lead">Review the requested permissions. You can untick scopes to grant least-privilege access.</p>
          <div class="meta-box">
            <div class="meta-row">
              <span class="meta-key">Client ID</span>
              <code>${escapeHtml(clientId)}</code>
            </div>
            <div class="meta-row">
              <span class="meta-key">Redirect URI</span>
              <code>${escapeHtml(redirectUri || 'none')}</code>
            </div>
          </div>
          <form id="consent-form" data-json-redirect="1" method="post" action="/oauth/interaction/${escapeHtml(uid)}/confirm">
            <h3>Permitted Scopes</h3>
            <div class="scope-list">${checkboxes}</div>
            <div class="actions">
              <button type="submit" class="btn-success">${ICON_CHECK}<span>Approve Access</span></button>
            </div>
          </form>
          <form class="actions" data-json-redirect="1" method="post" action="/oauth/interaction/${escapeHtml(uid)}/abort">
            <button type="submit" class="danger">Deny Request</button>
          </form>
          <p id="form-err" class="err"></p>
          <script nonce="${nonce}">${FORM_SUBMIT_HELPER_JS}</script>`,
          nonce,
          { section: 'Consent' },
        );
        res.type('html').send(html);
        return;
      }

      res.status(400).send(
        renderLayout(
          'Interaction',
          `<h1>Unsupported Interaction</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>Unsupported prompt: <code>${escapeHtml(prompt.name)}</code></span></div>`,
          nonce,
          { section: 'OAuth 2.1' },
        ),
      );
    } catch (err) {
      res.status(400).send(
        renderLayout(
          'Error',
          `<h1>Interaction Error</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>${escapeHtml(err instanceof Error ? err.message : 'Interaction error')}</span></div>`,
          nonce,
          { section: 'OAuth 2.1' },
        ),
      );
    }
  });

  app.post('/oauth/interaction/:uid/webauthn/begin', async (req, res) => {
    try {
      const uid = String(req.params['uid']);
      const options = await authService.beginPasskeyAuthentication(`oidc:${uid}`);
      res.json(options);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  app.post('/oauth/interaction/:uid/webauthn/finish', express.json(), async (req, res) => {
    try {
      const uid = String(req.params['uid']);
      const body = req.body as { response?: AuthenticationResponseJSON };
      if (!body.response) {
        res.status(400).json({ error: 'Missing assertion' });
        return;
      }
      const verified = await authService.finishPasskeyAuthentication(`oidc:${uid}`, body.response);
      setSession(res, verified.authTime);
      const redirectTo = await provider.interactionResult(
        req,
        res,
        { login: { accountId: 'owner', ts: verified.authTime } },
        { mergeWithLastSubmission: false },
      );
      res.json({ ok: true, redirectTo });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Auth failed' });
    }
  });

  app.post(
    '/oauth/interaction/:uid/totp',
    express.urlencoded({ extended: false }),
    async (req, res) => {
      const wantsJson = Boolean(req.headers.accept?.includes('application/json'));
      try {
        const code = String((req.body as { code?: string })?.code ?? '');
        const ok = await authService.verifyTotpOrRecovery(code);
        if (!ok) {
          if (wantsJson) {
            res.status(403).json({ error: 'Invalid TOTP or recovery code' });
            return;
          }
          res.status(403).send('Invalid TOTP or recovery code');
          return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        setSession(res, nowSec);
        const result = { login: { accountId: 'owner', ts: nowSec } };
        if (wantsJson) {
          const redirectTo = await provider.interactionResult(req, res, result, {
            mergeWithLastSubmission: false,
          });
          res.json({ ok: true, redirectTo });
          return;
        }
        await provider.interactionFinished(req, res, result, {
          mergeWithLastSubmission: false,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'TOTP error';
        if (wantsJson) {
          res.status(403).json({ error: msg });
          return;
        }
        res.status(403).send(msg);
      }
    },
  );

  app.post(
    '/oauth/interaction/:uid/confirm',
    express.urlencoded({ extended: false }),
    async (req, res) => {
      const wantsJson = Boolean(req.headers.accept?.includes('application/json'));
      try {
        const details = await provider.interactionDetails(req, res);
        const rawScopes = (req.body as { scopes?: string | string[] })?.scopes;
        const selected = Array.isArray(rawScopes)
          ? rawScopes
          : typeof rawScopes === 'string'
            ? [rawScopes]
            : [];
        const allowed = selected.filter((s): s is Scope =>
          (ALL_SCOPES as readonly string[]).includes(s),
        );

        const grant = details.grantId
          ? await provider.Grant.find(details.grantId)
          : new provider.Grant({
              accountId: details.session?.accountId ?? 'owner',
              clientId: String(details.params['client_id']),
            });
        if (!grant) {
          if (wantsJson) {
            res.status(400).json({ error: 'Grant not found' });
            return;
          }
          res.status(400).send('Grant not found');
          return;
        }

        const reqScopeStr =
          typeof details.params['scope'] === 'string' ? details.params['scope'] : '';
        const requestedTokens = reqScopeStr.split(/\s+/).filter(Boolean);
        const oidcScopes = requestedTokens.filter((s) => s === 'openid' || s === 'offline_access');
        if (oidcScopes.length > 0) {
          grant.addOIDCScope(oidcScopes.join(' '));
        }
        const missingClaims = (details.prompt.details as { missingOIDCClaims?: string[] })
          .missingOIDCClaims;
        if (Array.isArray(missingClaims) && missingClaims.length > 0) {
          grant.addOIDCClaims(missingClaims);
        }

        const grantWithReject = grant as unknown as {
          rejectOIDCScope?: (scope: string) => void;
          rejectResourceScope?: (resource: string, scope: string) => void;
        };

        if (allowed.length > 0) {
          grant.addResourceScope(deps.mcpResourceUrl, allowed.join(' '));
        }
        const requestedHomemcp = requestedTokens.filter((s): s is Scope =>
          (ALL_SCOPES as readonly string[]).includes(s),
        );
        const rejected = requestedHomemcp.filter((s) => !allowed.includes(s));
        if (rejected.length > 0) {
          grantWithReject.rejectResourceScope?.(deps.mcpResourceUrl, rejected.join(' '));
          grantWithReject.rejectOIDCScope?.(rejected.join(' '));
        }

        const grantId = await grant.save();
        const result = { consent: { grantId } };
        if (wantsJson) {
          const redirectTo = await provider.interactionResult(req, res, result, {
            mergeWithLastSubmission: true,
          });
          res.json({ ok: true, redirectTo });
          return;
        }
        await provider.interactionFinished(req, res, result, {
          mergeWithLastSubmission: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Consent error';
        if (wantsJson) {
          res.status(400).json({ error: msg });
          return;
        }
        res.status(400).send(msg);
      }
    },
  );

  app.post('/oauth/interaction/:uid/abort', async (req, res) => {
    const wantsJson = Boolean(req.headers.accept?.includes('application/json'));
    const result = { error: 'access_denied', error_description: 'Owner denied request' };
    try {
      if (wantsJson) {
        const redirectTo = await provider.interactionResult(req, res, result, {
          mergeWithLastSubmission: false,
        });
        res.json({ ok: true, redirectTo });
        return;
      }
      await provider.interactionFinished(req, res, result, {
        mergeWithLastSubmission: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Abort error';
      if (wantsJson) {
        res.status(400).json({ error: msg });
        return;
      }
      res.status(400).send(msg);
    }
  });

  // 3) Account management & one-time PAT reveal
  app.get('/account', (req, res) => {
    const nonce = String(res.locals['cspNonce'] ?? '');
    const sess = getSession(req);
    if (!sess) {
      res.type('html').send(
        renderLayout(
          'Account Login',
          `<h1>Account Portal</h1>
          <p class="lead">Sign in with your enrolled Passkey to review credentials, OAuth clients, and Personal Access Tokens.</p>
          <button id="btn-login" class="btn-full" type="button">${ICON_KEY}<span>Sign in with Passkey</span></button>
          <p id="err" class="err"></p>
          <script nonce="${nonce}">${WEBAUTHN_HELPER_JS}
          const loginBtn=document.getElementById('btn-login');
          loginBtn.onclick=async()=>{
            document.getElementById('err').textContent='';
            loginBtn.disabled=true;
            try{await runPasskeyAuth('/account/webauthn/begin','/account/webauthn/finish',{});location.reload();}
            catch(e){
              document.getElementById('err').textContent=e instanceof Error?e.message:String(e);
              loginBtn.disabled=false;
            }
          };</script>`,
          nonce,
          { section: 'Account' },
        ),
      );
      return;
    }

    const keys = authService.listPasskeys();
    const clients = listOAuthClients(db);
    const patList = pats.listPats();
    const activePats = patList.filter((p) => !p.revoked_at).length;

    const passkeysHtml =
      keys.length === 0
        ? '<div class="empty-state">No passkeys registered.</div>'
        : `<div class="item-list">${keys
            .map(
              (k) => `<div class="item-row">
                <div class="item-main">
                  <div class="item-title">${ICON_KEY}<span>${escapeHtml(k.name)}</span><code>${escapeHtml(k.credential_id.slice(0, 14))}...</code></div>
                  <div class="item-sub">
                    <span>Created ${escapeHtml(k.created_at)}</span>
                    ${k.last_used_at ? `<span>&middot; Last used ${escapeHtml(k.last_used_at)}</span>` : ''}
                  </div>
                </div>
                <span class="badge badge-ok">Enrolled</span>
              </div>`,
            )
            .join('')}</div>`;

    const clientsHtml =
      clients.length === 0
        ? '<div class="empty-state">No OAuth clients authorized yet.</div>'
        : `<div class="item-list">${clients
            .map(
              (c) => `<div class="item-row">
                <div class="item-main">
                  <div class="item-title">
                    <span>${escapeHtml(c.client_name ?? c.client_id)}</span>
                    <span class="badge badge-info">${escapeHtml(c.source.toUpperCase())}</span>
                  </div>
                  <div class="item-sub">
                    <code>${escapeHtml(c.client_id)}</code>
                  </div>
                </div>
                <form class="inline-form" method="post" action="/account/clients/revoke">
                  <input type="hidden" name="csrf" value="${escapeHtml(sess.csrf)}" />
                  <input type="hidden" name="client_id" value="${escapeHtml(c.client_id)}" />
                  <button class="danger btn-sm" type="submit">Revoke</button>
                </form>
              </div>`,
            )
            .join('')}</div>`;

    const patsHtml =
      patList.length === 0
        ? '<div class="empty-state">No Personal Access Tokens issued.</div>'
        : `<div class="item-list">${patList
            .map((p) => {
              const status = p.revoked_at ? 'revoked' : 'active';
              return `<div class="item-row">
                <div class="item-main">
                  <div class="item-title">
                    <span>${escapeHtml(p.name)}</span>
                    <code>${escapeHtml(p.prefix)}...</code>
                    <span class="badge ${statusBadgeClass(status)}">${escapeHtml(status)}</span>
                  </div>
                  <div class="item-sub">
                    <span>Scopes: ${escapeHtml(p.scopes.join(', '))}</span>
                    <span>&middot; Expires ${escapeHtml(p.expires_at)}</span>
                    ${p.cidrs && p.cidrs.length > 0 ? `<span>&middot; CIDRs: ${escapeHtml(p.cidrs.join(', '))}</span>` : ''}
                  </div>
                </div>
              </div>`;
            })
            .join('')}</div>`;

    res.type('html').send(
      renderLayout(
        'Account Portal',
        `<h1>Account Portal</h1>
        <p class="lead">Manage enrolled passkeys, connected MCP OAuth clients, and scoped Personal Access Tokens.</p>
        <div class="stats-grid">
          <div class="stat-card"><div class="stat-val">${keys.length}</div><div class="stat-lbl">Passkeys</div></div>
          <div class="stat-card"><div class="stat-val">${clients.length}</div><div class="stat-lbl">OAuth Clients</div></div>
          <div class="stat-card"><div class="stat-val">${activePats}</div><div class="stat-lbl">Active PATs</div></div>
        </div>
        <h2>Passkeys (${keys.length})</h2>
        ${passkeysHtml}
        <h2>OAuth Clients (${clients.length})</h2>
        ${clientsHtml}
        <h2>Personal Access Tokens (${patList.length})</h2>
        ${patsHtml}`,
        nonce,
        { wide: true, section: 'Owner Portal' },
      ),
    );
  });

  app.post('/account/webauthn/begin', async (_req, res) => {
    try {
      res.json(await authService.beginPasskeyAuthentication('account'));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  app.post('/account/webauthn/finish', express.json(), async (req, res) => {
    try {
      const body = req.body as { response?: AuthenticationResponseJSON };
      if (!body.response) {
        res.status(400).json({ error: 'Missing assertion' });
        return;
      }
      const verified = await authService.finishPasskeyAuthentication('account', body.response);
      setSession(res, verified.authTime);
      res.json({ ok: true });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  app.post('/account/clients/revoke', express.urlencoded({ extended: false }), (req, res) => {
    const sess = getSession(req);
    const body = req.body as { csrf?: string; client_id?: string };
    if (!sess || body.csrf !== sess.csrf || !body.client_id) {
      res.status(403).send('Forbidden');
      return;
    }
    revokeOAuthClientAndGrants(db, body.client_id);
    res.redirect('/account');
  });

  app.get('/account/pat-reveal/:id', (req, res) => {
    const nonce = String(res.locals['cspNonce'] ?? '');
    const sess = getSession(req);
    if (!sess) {
      res.status(401).send(
        renderLayout(
          'Auth Required',
          `<h1>Authentication Required</h1>
          <div class="alert alert-warn">${ICON_SHIELD}<span>Sign in with your Passkey first to reveal this one-time Personal Access Token.</span></div>
          <div class="actions"><a class="btn" href="/account">Sign in at Account Portal</a></div>`,
          nonce,
          { section: 'PAT Reveal' },
        ),
      );
      return;
    }
    const token = pats.consumeOneTimeReveal(String(req.params['id']));
    if (!token) {
      res.status(404).send(
        renderLayout(
          'Expired',
          `<h1>Reveal Link Unavailable</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>This PAT reveal link has expired or was already viewed.</span></div>
          <div class="actions"><a class="btn btn-secondary" href="/account">Return to Account Portal</a></div>`,
          nonce,
          { section: 'PAT Reveal' },
        ),
      );
      return;
    }
    res.type('html').send(
      renderLayout(
        'Reveal PAT',
        `<h1>Personal Access Token</h1>
        <div class="alert alert-warn">${ICON_SHIELD}<span>Copy and store this token now. For security, it cannot be displayed again.</span></div>
        <div id="pat-token" class="token-box">${escapeHtml(token)}</div>
        <div class="actions">
          <button id="btn-copy-pat" type="button">Copy Token</button>
          <a class="btn btn-secondary" href="/account">Open Account Portal</a>
        </div>
        <script nonce="${nonce}">${WEBAUTHN_HELPER_JS}
        bindCopyBtn(document.getElementById('btn-copy-pat'), ${JSON.stringify(token)});</script>`,
        nonce,
        { section: 'One-Time Secret' },
      ),
    );
  });

  // Out-of-band human confirmation page for T2 & T3 (passkey step-up)
  app.get('/confirm/:id', (req, res) => {
    const nonce = String(res.locals['cspNonce'] ?? '');
    if (!confirmations || !plans) {
      res.status(404).send(
        renderLayout(
          'Unavailable',
          `<h1>Confirmation Gate Unavailable</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>Confirmation gate is disabled on this gateway.</span></div>`,
          nonce,
          { section: 'Confirm' },
        ),
      );
      return;
    }
    const conf = confirmations.getConfirmation(String(req.params['id']));
    if (!conf) {
      res.status(404).send(
        renderLayout(
          'Not Found',
          `<h1>Confirmation Not Found</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>No pending or historical confirmation matches this ID.</span></div>`,
          nonce,
          { section: 'Confirm' },
        ),
      );
      return;
    }
    const plan = plans.getPlan(conf.plan_id);
    if (!plan) {
      res.status(404).send(
        renderLayout(
          'Not Found',
          `<h1>Plan Not Found</h1>
          <div class="alert alert-err">${ICON_ALERT}<span>The plan associated with this confirmation could not be found.</span></div>`,
          nonce,
          { section: 'Confirm' },
        ),
      );
      return;
    }
    const sess = getSession(req);
    const csrf = sess?.csrf ?? randomBytes(16).toString('hex');
    const isFreshPasskey = sess !== null && Math.floor(Date.now() / 1000) - sess.authTime <= 300;
    const needsPasskey = plan.tier === 'T3' && !isFreshPasskey;

    const sideEffectsHtml = plan.side_effects.map((s) => `<li>${escapeHtml(s)}</li>`).join('');
    const rollbackHtml = plan.rollback.map((s) => `<li>${escapeHtml(s)}</li>`).join('');
    const tierBadgeCls = plan.tier === 'T3' ? 'badge-danger' : 'badge-warn';

    const actionHtml =
      conf.status !== 'pending'
        ? `<div class="alert ${conf.status === 'approved' ? 'alert-ok' : 'alert-err'}">
            ${conf.status === 'approved' ? ICON_CHECK : ICON_ALERT}
            <span>Confirmation is <strong>${escapeHtml(conf.status)}</strong>${conf.approved_by ? ` by ${escapeHtml(conf.approved_by)}` : ''}${conf.approved_at ? ` at ${escapeHtml(conf.approved_at)}` : ''}.</span>
          </div>`
        : needsPasskey
          ? `<div id="pk-box" class="step-box">
              <div class="item-title">${ICON_SHIELD}<span>Fresh Passkey step-up required for T3 Critical operation</span></div>
              <p class="muted">Approving this plan requires an out-of-band hardware/platform passkey assertion.</p>
              <div id="pk-err" class="err"></div>
              <div class="actions">
                <button id="pk-btn" type="button" class="btn-success">${ICON_KEY}<span>Verify Passkey &amp; Approve</span></button>
                <form class="inline-form" method="post" action="/confirm/${escapeHtml(conf.id)}/decision">
                  <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
                  <input type="hidden" name="action" value="reject" />
                  <button class="danger" type="submit">Reject Plan</button>
                </form>
              </div>
            </div>
            <script nonce="${nonce}">${WEBAUTHN_HELPER_JS}
            const pkBtn=document.getElementById('pk-btn');
            pkBtn.onclick=async()=>{
              document.getElementById('pk-err').textContent='';
              pkBtn.disabled=true;
              try{
                const r=await runPasskeyAuth('/confirm/${escapeHtml(conf.id)}/webauthn/begin','/confirm/${escapeHtml(conf.id)}/webauthn/finish',{});
                if(r.ok)location.reload();
              }catch(e){
                document.getElementById('pk-err').textContent=e instanceof Error?e.message:String(e);
                pkBtn.disabled=false;
              }
            };</script>`
          : `<div class="actions">
              <form class="inline-form" method="post" action="/confirm/${escapeHtml(conf.id)}/decision">
                <input type="hidden" name="csrf" value="${escapeHtml(sess?.csrf ?? '')}" />
                <input type="hidden" name="action" value="approve" />
                <button type="submit" class="btn-success">${ICON_CHECK}<span>Approve Plan</span></button>
              </form>
              <form class="inline-form" method="post" action="/confirm/${escapeHtml(conf.id)}/decision">
                <input type="hidden" name="csrf" value="${escapeHtml(sess?.csrf ?? '')}" />
                <input type="hidden" name="action" value="reject" />
                <button class="danger" type="submit">Reject</button>
              </form>
            </div>`;

    const html = renderLayout(
      `Confirm ${plan.tier} Action`,
      `<div class="item-title">
        <span class="badge ${tierBadgeCls}">${escapeHtml(plan.tier)} ${plan.tier === 'T3' ? 'Critical' : 'Admin'}</span>
        <span class="badge ${statusBadgeClass(conf.status)}">${escapeHtml(conf.status)}</span>
        <code>${escapeHtml(plan.tool)}</code>
      </div>
      <h1>Confirm ${escapeHtml(plan.tier)} Operation</h1>
      <p class="lead">${escapeHtml(plan.summary)}</p>
      <div class="meta-box">
        <div class="meta-row">
          <span class="meta-key">Plan ID</span>
          <code>${escapeHtml(plan.id)}</code>
        </div>
        <div class="meta-row">
          <span class="meta-key">Expires</span>
          <code>${escapeHtml(conf.expires_at)}</code>
        </div>
      </div>
      <h3>Proposed Diff</h3>
      ${renderDiffHtml(plan.diff)}
      <div class="two-col">
        <div class="panel">
          <h3>Side Effects</h3>
          <ul class="clean-list">${sideEffectsHtml || '<li>None documented</li>'}</ul>
        </div>
        <div class="panel">
          <h3>Rollback Steps</h3>
          <ul class="clean-list">${rollbackHtml || '<li>None documented</li>'}</ul>
        </div>
      </div>
      ${actionHtml}`,
      nonce,
      { wide: true, section: 'Plan Confirmation' },
    );
    res.type('html').send(html);
  });

  app.post('/confirm/:id/webauthn/begin', async (req, res) => {
    try {
      const id = String(req.params['id']);
      res.json(await authService.beginPasskeyAuthentication(`confirm:${id}`));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  app.post('/confirm/:id/webauthn/finish', express.json(), async (req, res) => {
    if (!confirmations) {
      res.status(404).json({ error: 'Unavailable' });
      return;
    }
    try {
      const id = String(req.params['id']);
      const body = req.body as { response?: AuthenticationResponseJSON };
      if (!body.response) {
        res.status(400).json({ error: 'Missing assertion' });
        return;
      }
      const verified = await authService.finishPasskeyAuthentication(
        `confirm:${id}`,
        body.response,
      );
      setSession(res, verified.authTime);
      confirmations.approveConfirmation(id, {
        approvedBy: config.auth.owner.name,
        method: 'url',
        authTime: verified.authTime,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  app.post('/confirm/:id/decision', express.urlencoded({ extended: false }), (req, res) => {
    if (!confirmations) {
      res.status(404).send('Unavailable');
      return;
    }
    const id = String(req.params['id']);
    const body = req.body as { action?: string; csrf?: string };
    if (body.action === 'reject') {
      confirmations.rejectConfirmation(id);
      res.redirect(`/confirm/${id}`);
      return;
    }
    const sess = getSession(req);
    if (!sess || body.csrf !== sess.csrf) {
      res.status(403).send('Session & CSRF verification required');
      return;
    }
    try {
      confirmations.approveConfirmation(id, {
        approvedBy: config.auth.owner.name,
        method: 'url',
        authTime: sess.authTime,
      });
      res.redirect(`/confirm/${id}`);
    } catch (err) {
      res.status(403).send(err instanceof Error ? err.message : 'Forbidden');
    }
  });
}
