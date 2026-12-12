import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { startHttpGateway, type HttpGatewayHandle } from '../src/auth/http-server.js';
import {
  createDefaultMockConfig,
  createGatewayDeps,
  type GatewayDeps,
} from '../src/server/factory.js';

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  public capture(resp: Response): void {
    const headers = resp.headers as unknown as { getSetCookie?: () => string[] };
    const list = headers.getSetCookie ? headers.getSetCookie() : [];
    for (const raw of list) {
      const first = raw.split(';')[0] ?? '';
      const eq = first.indexOf('=');
      if (eq > 0) {
        this.cookies.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
      }
    }
  }

  public header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function assertStrictCspHtml(resp: Response, html: string): void {
  const csp = resp.headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(resp.headers.get('x-frame-options')).toBe('DENY');
  expect(resp.headers.get('referrer-policy')).toBe('no-referrer');
  // Strict style-src/script-src nonces disallow inline style="" and on*="..." attributes
  expect(html).not.toMatch(/\sstyle="/i);
  expect(html).not.toMatch(/\sonclick="/i);
  expect(html).toContain('class="topbar"');
  expect(html).toContain('homemcp');
}

describe('Gateway Web UI screens', () => {
  const handles: HttpGatewayHandle[] = [];
  const depsList: GatewayDeps[] = [];

  afterEach(async () => {
    for (const h of handles.splice(0)) {
      await h.close();
    }
    for (const d of depsList.splice(0)) {
      d.db.close();
    }
  });

  async function bootTestGateway(): Promise<{
    baseUrl: string;
    gw: HttpGatewayHandle;
    deps: GatewayDeps;
  }> {
    const config = createDefaultMockConfig();
    config.server.allowedHosts = ['127.0.0.1', 'localhost'];
    const deps = createGatewayDeps({ config, mock: true });
    depsList.push(deps);

    const probe = await startHttpGateway(deps, {
      host: '127.0.0.1',
      port: 0,
      issuerOverride: 'http://127.0.0.1',
    });
    await probe.close();

    const baseUrl = `http://127.0.0.1:${probe.port}`;
    const gw = await startHttpGateway(deps, {
      host: '127.0.0.1',
      port: probe.port,
      issuerOverride: baseUrl,
      mcpResourceOverride: `${baseUrl}/mcp`,
    });
    handles.push(gw);
    return { baseUrl, gw, deps };
  }

  it('renders bootstrap, OAuth login/consent, account portal, PAT reveal, and plan confirmation pages cleanly', async () => {
    const { baseUrl, gw, deps } = await bootTestGateway();
    const { authenticator } = await import('otplib');
    const totp = await gw.authService.setupTotp();

    // 1. Bootstrap missing token -> 400 styled error, with token -> 200 setup form
    const bootMissing = await fetch(`${baseUrl}/account/bootstrap`);
    expect(bootMissing.status).toBe(400);
    const bootMissingHtml = await bootMissing.text();
    assertStrictCspHtml(bootMissing, bootMissingHtml);
    expect(bootMissingHtml).toContain('Missing bootstrap token');

    const bootOk = await fetch(`${baseUrl}/account/bootstrap?token=boot-tok-fixture`);
    expect(bootOk.status).toBe(200);
    const bootOkHtml = await bootOk.text();
    assertStrictCspHtml(bootOk, bootOkHtml);
    expect(bootOkHtml).toContain('id="pk-name"');
    expect(bootOkHtml).toContain('id="btn-reg"');
    expect(bootOkHtml).toContain('id="out"');

    // 2. Unauthenticated /account and /account/pat-reveal/:id
    const acctUnauth = await fetch(`${baseUrl}/account`);
    expect(acctUnauth.status).toBe(200);
    const acctUnauthHtml = await acctUnauth.text();
    assertStrictCspHtml(acctUnauth, acctUnauthHtml);
    expect(acctUnauthHtml).toContain('id="btn-login"');

    const patUnauth = await fetch(`${baseUrl}/account/pat-reveal/nonexistent`);
    expect(patUnauth.status).toBe(401);
    assertStrictCspHtml(patUnauth, await patUnauth.text());

    // 3. DCR + OAuth login & consent screens (also establishes homemcp_sess cookie!)
    const asm = (await (
      await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)
    ).json()) as {
      authorization_endpoint: string;
      registration_endpoint: string;
    };
    const dcr = (await (
      await fetch(asm.registration_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Modern UI Test Client',
          application_type: 'native',
          redirect_uris: ['http://127.0.0.1:43211/cb'],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
        }),
      })
    ).json()) as { client_id: string };

    const { challenge } = pkcePair();
    const jar = new CookieJar();
    const authUrl = new URL(asm.authorization_endpoint);
    authUrl.searchParams.set('client_id', dcr.client_id);
    authUrl.searchParams.set('redirect_uri', 'http://127.0.0.1:43211/cb');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set(
      'scope',
      'openid homemcp:read homemcp:operate homemcp:admin homemcp:audit',
    );
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('resource', `${baseUrl}/mcp`);

    const step1 = await fetch(authUrl, { redirect: 'manual' });
    jar.capture(step1);
    const loginLoc = new URL(step1.headers.get('location')!, baseUrl);
    const loginPage = await fetch(loginLoc, { headers: { cookie: jar.header() } });
    jar.capture(loginPage);
    expect(loginPage.status).toBe(200);
    const loginHtml = await loginPage.text();
    assertStrictCspHtml(loginPage, loginHtml);
    expect(loginHtml).toContain('id="btn-pk"');
    expect(loginHtml).toContain('data-json-redirect="1"');

    const totpRes = await fetch(`${baseUrl}${loginLoc.pathname}/totp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        cookie: jar.header(),
      },
      body: new URLSearchParams({ code: authenticator.generate(totp.secret) }),
    });
    jar.capture(totpRes);
    const totpJson = (await totpRes.json()) as { redirectTo: string };

    const resume1 = await fetch(new URL(totpJson.redirectTo, baseUrl), {
      headers: { cookie: jar.header() },
      redirect: 'manual',
    });
    jar.capture(resume1);
    const consentLoc = new URL(resume1.headers.get('location')!, baseUrl);
    const consentPage = await fetch(consentLoc, { headers: { cookie: jar.header() } });
    expect(consentPage.status).toBe(200);
    const consentHtml = await consentPage.text();
    assertStrictCspHtml(consentPage, consentHtml);
    expect(consentHtml).toContain('homemcp:read');
    expect(consentHtml).toContain('homemcp:operate');
    expect(consentHtml).toContain('homemcp:admin');
    expect(consentHtml).toContain('homemcp:audit');
    expect(consentHtml).toContain('Approve Access');
    expect(consentHtml).toContain('Deny Request');

    // 4. Authenticated /account dashboard + one-time PAT reveal
    const createdPat = deps.pats.createPat({
      name: 'ui-test-pat',
      scopes: ['homemcp:read'],
      cidrs: ['127.0.0.1/32'],
      ttlDays: 7,
    });
    const acctAuth = await fetch(`${baseUrl}/account`, { headers: { cookie: jar.header() } });
    expect(acctAuth.status).toBe(200);
    const acctAuthHtml = await acctAuth.text();
    assertStrictCspHtml(acctAuth, acctAuthHtml);
    expect(acctAuthHtml).toContain('Modern UI Test Client');
    expect(acctAuthHtml).toContain('ui-test-pat');
    expect(acctAuthHtml).toContain(createdPat.record.prefix);
    expect(acctAuthHtml).toContain('/account/clients/revoke');

    const patReveal = await fetch(`${baseUrl}/account/pat-reveal/${createdPat.revealId}`, {
      headers: { cookie: jar.header() },
    });
    expect(patReveal.status).toBe(200);
    const patRevealHtml = await patReveal.text();
    assertStrictCspHtml(patReveal, patRevealHtml);
    expect(patRevealHtml).toContain(createdPat.token);
    expect(patRevealHtml).toContain('id="btn-copy-pat"');

    // Second view returns 404 expired page
    const patReplay = await fetch(`${baseUrl}/account/pat-reveal/${createdPat.revealId}`, {
      headers: { cookie: jar.header() },
    });
    expect(patReplay.status).toBe(404);
    assertStrictCspHtml(patReplay, await patReplay.text());

    // 5. Confirmation UI: missing (404), T3 passkey step-up, T2 approve/reject, and HTML escaping
    const confMissing = await fetch(`${baseUrl}/confirm/does-not-exist`);
    expect(confMissing.status).toBe(404);
    assertStrictCspHtml(confMissing, await confMissing.text());

    const t3Plan = deps.plans.createPlan({
      tool: 'expose_apply',
      tier: 'T3',
      payload: { hostname: 'app.example.com' },
      summary: 'Expose <script>alert(1)</script> app',
      diff: '@@ -1,2 +1,2 @@\n-old <tag>\n+new <script>xss</script>',
      sideEffects: ['Creates public DNS route'],
      rollback: ['Deletes DNS route'],
      createdBy: 'owner',
    });
    const t3Chal = deps.confirmations.createChallenge(t3Plan.id, 'url');
    const t3Page = await fetch(`${baseUrl}/confirm/${t3Chal.id}`);
    expect(t3Page.status).toBe(200);
    const t3Html = await t3Page.text();
    assertStrictCspHtml(t3Page, t3Html);
    expect(t3Html).toContain('id="pk-btn"');
    expect(t3Html).toContain('T3 Critical');
    expect(t3Html).toContain('diff-add');
    expect(t3Html).toContain('diff-del');
    expect(t3Html).toContain('diff-hunk');
    // Must escape raw HTML inside summary and diff
    expect(t3Html).not.toContain('<script>alert(1)</script>');
    expect(t3Html).not.toContain('<script>xss</script>');
    expect(t3Html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const t2Plan = deps.plans.createPlan({
      tool: 'docker_update_service',
      tier: 'T2',
      payload: { service: 'jellyfin' },
      summary: 'Update jellyfin image',
      diff: '-image: jellyfin:10.11\n+image: jellyfin:12.4',
      sideEffects: ['Recreates jellyfin container'],
      rollback: ['Rollback to previous digest'],
      createdBy: 'owner',
    });
    const t2Chal = deps.confirmations.createChallenge(t2Plan.id, 'url');
    const t2Page = await fetch(`${baseUrl}/confirm/${t2Chal.id}`, {
      headers: { cookie: jar.header() },
    });
    expect(t2Page.status).toBe(200);
    const t2Html = await t2Page.text();
    assertStrictCspHtml(t2Page, t2Html);
    expect(t2Html).toContain('T2 Admin');
    expect(t2Html).toContain('Approve Plan');
    expect(t2Html).toContain('Reject');
  });
});
