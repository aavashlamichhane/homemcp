import { afterEach, describe, expect, it } from 'vitest';
import { createGatewayDeps } from '../src/server/factory.js';

describe('MCP workflow prompts', () => {
  const openDbs: Array<{ close: () => void }> = [];

  afterEach(() => {
    for (const db of openDbs.splice(0)) {
      db.close();
    }
  });

  it('registers all 14 operational workflow prompts and renders non-empty instructions', async () => {
    const deps = createGatewayDeps({ mock: true });
    openDbs.push(deps.db);

    const prompts = deps.registry.listPrompts();
    const names = prompts.map((p) => p.name);

    expect(prompts.length).toBe(14);
    for (const expected of [
      'triage_service',
      'security_review',
      'build_playlist',
      'daily_briefing',
      'weekly_health_report',
      'restore_drill',
      'deploy_service',
      'disk_cleanup',
      'safe_update_containers',
      'incident_response',
      'exposure_audit',
      'pre_reboot_check',
      'media_maintenance',
      'first_time_setup_audit',
    ]) {
      expect(names).toContain(expected);
    }

    for (const prompt of prompts) {
      const rendered = await prompt.handler({
        service: 'jellyfin',
        name: 'uptime-kuma',
        template: 'uptime-kuma',
        symptom: 'HTTP 502 on app',
        query: 'Inception',
      });
      expect(rendered.messages.length).toBeGreaterThan(0);
      expect(rendered.messages[0]!.content.text.length).toBeGreaterThan(40);
    }
  });
});
