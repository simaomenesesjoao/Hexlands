import { describe, expect, it } from 'vitest';
import { ADMIN_DOCS, COMMAND_DOCS, MESSAGE_DOCS, adminSchema, clientCommandSchema, clientMessageSchema, describeApi } from '../src/index.ts';

describe('api docs', () => {
  it('document every command in the schema, with the same parameter names', () => {
    for (const option of clientCommandSchema.options) {
      const type = option.shape.type.value as string;
      const doc = COMMAND_DOCS.find((d) => d.type === type);
      expect(doc, `no doc for command ${type}`).toBeDefined();
      const schemaParams = Object.keys(option.shape).filter((k) => k !== 'type').sort();
      expect(doc!.params.map((p) => p.name).sort(), `params of ${type}`).toEqual(schemaParams);
      // The documented example must itself pass validation.
      expect(clientCommandSchema.safeParse(doc!.example).success, `example of ${type}`).toBe(true);
    }
    expect(COMMAND_DOCS.length).toBe(clientCommandSchema.options.length);
  });

  it('document every client message and admin action, with valid examples', () => {
    for (const option of clientMessageSchema.options) {
      const t = option.shape.t.value as string;
      const doc = MESSAGE_DOCS.find((d) => d.t === t && d.direction === 'client->server');
      expect(doc, `no doc for message ${t}`).toBeDefined();
      expect(clientMessageSchema.safeParse(doc!.example).success, `example of ${t}`).toBe(true);
    }
    for (const option of adminSchema.options) {
      const action = option.shape.action.value as string;
      const doc = ADMIN_DOCS.find((d) => d.action === action);
      expect(doc, `no doc for admin action ${action}`).toBeDefined();
      expect(adminSchema.safeParse(doc!.example).success, `example of ${action}`).toBe(true);
      expect(doc!.params.map((p) => p.name).sort()).toEqual(Object.keys(option.shape).filter((k) => k !== 'action').sort());
    }
  });

  it('tailors the description to the caller', () => {
    const none = describeApi({ role: 'none' });
    expect(none.messages.map((m) => m.t)).not.toContain('addBot');
    expect(none.admin).toEqual([]);

    const player = describeApi({ role: 'player', legal: { commands: [{ type: 'RollDice', player: 'p2' }], parameterized: [{ type: 'ProposeTrade' }] } });
    expect(player.commands.map((c) => c.type)).not.toContain('StartGame');
    expect(player.commands.find((c) => c.type === 'RollDice')).toMatchObject({ legalNow: true });
    expect(player.commands.find((c) => c.type === 'EndTurn')).toMatchObject({ legalNow: false });
    expect(player.commands.find((c) => c.type === 'ProposeTrade')).toMatchObject({ parameterizedNow: true });
    expect(player.admin).toEqual([]);

    const host = describeApi({ role: 'host' });
    expect(host.commands.map((c) => c.type)).toContain('StartGame');
    expect(host.messages.map((m) => m.t)).toContain('addBot');
    expect(host.admin.map((a) => a.action)).toContain('announce');
    expect(host.enums.maps.map((m) => m.id)).toEqual(['classic', 'atoll', 'longlands', 'treasure-islands']);
  });
});
