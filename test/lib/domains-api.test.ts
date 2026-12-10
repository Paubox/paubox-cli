import { PauboxApiClient } from '../../src/lib/api';
import { ApiError, AuthError } from '../../src/lib/errors';

function makeFetch(status: number, body: unknown): jest.Mock {
  return jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: jest.fn().mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body)),
    json: jest.fn().mockResolvedValue(body),
  });
}

function client(mockFetch: jest.Mock): PauboxApiClient {
  return new PauboxApiClient({ apiKey: 'testapikey' }, mockFetch as unknown as typeof fetch);
}

const BASE = 'https://api.paubox.com/v1/email';

const DOMAIN = {
  id: 1000560,
  name: 'mail.example.com',
  status: 'not_started',
  failure_reason: null,
  created_at: 'Tue, 08 Dec 2026 18:17:31 +0000',
  dns_records: [
    {
      purpose: 'dkim',
      type: 'TXT',
      name: 'paubox._domainkey.mail.example.com',
      value: 'v=DKIM1; k=rsa; p=KEY',
      ttl: 'Auto',
      required: true,
      status: 'not_started',
      failure_reason: null,
      observed: [],
    },
  ],
};

const FORBIDDEN = {
  errors: [
    {
      code: 403,
      title: 'Forbidden',
      details: "This API key can't manage domains. Use a full-access API key to add or remove a domain.",
    },
  ],
};

describe('PauboxApiClient domains', () => {
  it('lists domains with GET /domains', async () => {
    const mockFetch = makeFetch(200, { data: [DOMAIN] });

    const result = await client(mockFetch).listDomains();

    expect(result).toEqual({ data: [DOMAIN] });
    expect(mockFetch).toHaveBeenCalledWith(
      `${BASE}/domains`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Token token=testapikey' }),
      }),
    );
  });

  it('adds a domain with POST /domains and reports whether it was new', async () => {
    const created = makeFetch(201, { data: DOMAIN });
    const result = await client(created).addDomain('mail.example.com');

    expect(result).toEqual({ created: true, data: DOMAIN });
    const [url, init] = created.mock.calls[0];
    expect(url).toBe(`${BASE}/domains`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ name: 'mail.example.com' });

    const existing = makeFetch(200, { data: DOMAIN });
    expect(await client(existing).addDomain('mail.example.com')).toEqual({ created: false, data: DOMAIN });
  });

  it('points a refused add at a full-access key', async () => {
    const mockFetch = makeFetch(403, FORBIDDEN);

    const err = await client(mockFetch).addDomain('mail.example.com').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AuthError);
    expect((err as AuthError).message).toContain("This API key can't manage domains");
    expect((err as AuthError).suggestion).toContain('full-access API key');
  });

  it('gets, verifies and deletes by id', async () => {
    const get = makeFetch(200, { data: DOMAIN });
    expect(await client(get).getDomain('1000560')).toEqual({ data: DOMAIN });
    expect(get.mock.calls[0][0]).toBe(`${BASE}/domains/1000560`);

    const verify = makeFetch(202, { data: { ...DOMAIN, status: 'pending' } });
    expect((await client(verify).verifyDomain('1000560')).data.status).toBe('pending');
    expect(verify.mock.calls[0][0]).toBe(`${BASE}/domains/1000560/verify`);
    expect(verify.mock.calls[0][1].method).toBe('POST');

    const remove = makeFetch(200, {});
    await client(remove).deleteDomain('1000560');
    expect(remove.mock.calls[0][0]).toBe(`${BASE}/domains/1000560`);
    expect(remove.mock.calls[0][1].method).toBe('DELETE');
  });

  it('encodes the id into the path', async () => {
    const get = makeFetch(200, { data: DOMAIN });
    await client(get).getDomain('a/b');
    expect(get.mock.calls[0][0]).toBe(`${BASE}/domains/a%2Fb`);
  });

  it('points an unknown id at the list', async () => {
    const mockFetch = makeFetch(404, {
      errors: [{ code: 404, title: 'Not Found', details: 'Domain not found' }],
    });

    const err = await client(mockFetch).getDomain('42').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toContain('Domain not found');
    expect((err as ApiError).suggestion).toContain('paubox domains list');
  });

  it('passes a conflict through with the API message', async () => {
    const mockFetch = makeFetch(409, {
      errors: [
        {
          code: 409,
          title: 'Conflict',
          details: "This domain belongs to another Paubox account. Contact support@paubox.com if it's yours.",
        },
      ],
    });

    const err = await client(mockFetch).addDomain('taken.com').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toContain('belongs to another Paubox account');
  });
});
