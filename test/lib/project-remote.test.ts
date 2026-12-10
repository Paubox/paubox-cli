import { fetchRemote } from '../../src/lib/project/remote';
import type { ProjectClients } from '../../src/lib/project/remote';

function hooks(n: number, offset = 0) {
  return Array.from({ length: n }, (_, i) => ({ id: `h${i + offset}`, target_url: 'https://x', status: 'active', events: [] }));
}

describe('fetchRemote', () => {
  it('pages through webhooks and forms, and reads mailboxes per receiving domain', async () => {
    const webhooks = {
      listSubscriptions: jest
        .fn()
        .mockResolvedValueOnce({ data: hooks(100), page_info: { count: 130, items: 100 } })
        .mockResolvedValueOnce({ data: hooks(30, 100), page_info: { count: 130, items: 100 } }),
    };
    const forms = {
      listForms: jest
        .fn()
        .mockResolvedValueOnce({ results: [{ id: 'a', form_json: {} }], page_info: { pages: 2 } })
        .mockResolvedValueOnce({ results: [{ id: 'b', form_json: null }], page_info: { pages: 2 } }),
      getFormAdmin: jest.fn().mockResolvedValue({ id: 'b', form_json: { full: true } }),
    };
    const email = {
      listDomains: jest.fn().mockResolvedValue({ data: [] }),
      listReceivingDomains: jest.fn().mockResolvedValue({ data: [{ id: 3, domain: 'd' }] }),
      listMailboxes: jest.fn().mockResolvedValue({ data: [{ id: 1, name: 'm' }] }),
      listTemplates: jest.fn().mockResolvedValue([]),
    };
    const state = await fetchRemote(
      { email, webhooks, forms } as unknown as ProjectClients,
      ['domains', 'webhooks', 'receiving', 'templates', 'forms'],
      42,
    );
    expect(state.webhooks).toHaveLength(130);
    expect(forms.listForms).toHaveBeenCalledWith({ customerId: 42, archived: false, page: 1, items: 100 });
    expect(forms.getFormAdmin).toHaveBeenCalledTimes(1);
    expect(state.forms?.map((f) => f.form_json)).toEqual([{}, { full: true }]);
    expect(email.listMailboxes).toHaveBeenCalledWith('3');
    expect(state.receiving).toEqual([{ domain: { id: 3, domain: 'd' }, mailboxes: [{ id: 1, name: 'm' }] }]);
    expect(state.skipped).toEqual([]);
  });

  it('skips sections with no key, and reads only the sections asked for', async () => {
    const state = await fetchRemote({ email: null, webhooks: null, forms: null }, ['templates', 'forms']);
    expect(state.skipped.map((s) => s.section)).toEqual(['templates', 'forms']);
    expect(state.domains).toBeUndefined();
  });
});

describe('fetchRemote forms access', () => {
  it('skips forms with a hint about key scope when the key may not list them', async () => {
    const { ApiError, AuthError } = jest.requireActual('../../src/lib/errors');
    for (const err of [AuthError.invalid('forms'), new ApiError('Forbidden', 403)]) {
      const forms = { listForms: jest.fn().mockRejectedValue(err) };
      const state = await fetchRemote({ email: null, webhooks: null, forms } as unknown as ProjectClients, ['forms']);
      expect(state.skipped).toEqual([{ section: 'forms', reason: expect.stringContaining('forms scope or full access') }]);
    }
  });

  it('still fails the pull on other errors', async () => {
    const { ApiError } = jest.requireActual('../../src/lib/errors');
    const forms = { listForms: jest.fn().mockRejectedValue(new ApiError('boom', 500)) };
    await expect(
      fetchRemote({ email: null, webhooks: null, forms } as unknown as ProjectClients, ['forms']),
    ).rejects.toThrow('boom');
  });

  it('leaves out domains with receiving turned off', async () => {
    const email = {
      listReceivingDomains: jest.fn().mockResolvedValue({
        data: [
          { id: 1, domain: 'on.example', capabilities: { receiving: true } },
          { id: 2, domain: 'off.example', capabilities: { receiving: false } },
          { id: 3, domain: 'legacy.example' },
        ],
      }),
      listMailboxes: jest.fn().mockResolvedValue({ data: [] }),
    };
    const state = await fetchRemote({ email, webhooks: null, forms: null } as unknown as ProjectClients, ['receiving']);
    expect(state.receiving?.map((r) => r.domain.domain)).toEqual(['on.example', 'legacy.example']);
    expect(email.listMailboxes).not.toHaveBeenCalledWith('2');
  });
});
