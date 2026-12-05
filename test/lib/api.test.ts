import { PauboxApiClient, resolveAttachments } from '../../src/lib/api';
import { ApiError, AuthError, NetworkError, ValidationError } from '../../src/lib/errors';
import { fakeResponse, transportFailure } from '../helpers/fake-response';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

function makeFetch(status: number, body: unknown): jest.Mock {
  return jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: jest.fn().mockResolvedValue(JSON.stringify(body)),
    json: jest.fn().mockResolvedValue(body),
  });
}

const creds = { apiKey: 'testapikey' };

describe('PauboxApiClient', () => {
  // A mocked fetch cannot tell a wrong base URL from a right one, so assert the
  // /v1/email segment directly.
  it('targets the documented /v1/email base', async () => {
    const mockFetch = makeFetch(200, { sourceTrackingId: 't', data: 'ok' });
    const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
    await client.sendEmail({ to: ['to@example.com'], from: 'f@example.com', subject: 's', text: 't' });
    expect(String(mockFetch.mock.calls[0][0])).toMatch(/^https:\/\/api\.paubox\.com\/v1\/email\//);
  });

  describe('sendEmail', () => {
    it('posts to the correct endpoint with auth header', async () => {
      const mockFetch = makeFetch(200, { sourceTrackingId: 'track-1', data: 'Service accepted' });
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);

      const result = await client.sendEmail({
        to: ['to@example.com'],
        from: 'from@example.com',
        subject: 'Hello',
        text: 'World',
      });

      expect(result.sourceTrackingId).toBe('track-1');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.paubox.com/v1/email/messages',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Token token=testapikey',
            'Content-Type': 'application/json',
          }),
        }),
      );
    });

    it('builds payload with text and html content', async () => {
      const mockFetch = makeFetch(200, { sourceTrackingId: 'x', data: 'ok' });
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);

      await client.sendEmail({
        to: ['a@b.com', 'c@d.com'],
        from: 'f@g.com',
        subject: 'Sub',
        text: 'plain',
        html: '<b>html</b>',
      });

      const [, init] = mockFetch.mock.calls[0];
      const body = JSON.parse(init.body as string);
      expect(body.data.message.recipients).toEqual(['a@b.com', 'c@d.com']);
      expect(body.data.message.content['text/plain']).toBe('plain');
      expect(body.data.message.content['text/html']).toBe('<b>html</b>');
      expect(body.data.message.headers.subject).toBe('Sub');
    });

    it('sends no Idempotency-Key and does not retry without one', async () => {
      const mockFetch = jest.fn().mockResolvedValue(fakeResponse(503, 'busy'));
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(
        client.sendEmail({ to: ['x@y.com'], from: 'a@b.com', subject: 's', text: 't' }),
      ).rejects.toThrow(ApiError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty('Idempotency-Key');
    });

    it('sends the key and externalId, and retries a 503 with the same key', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValueOnce(fakeResponse(503, 'busy'))
        .mockResolvedValueOnce(fakeResponse(200, { sourceTrackingId: 'same', data: 'ok' }));
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);

      const result = await client.sendEmail(
        { to: ['x@y.com'], from: 'a@b.com', subject: 's', text: 't', externalId: 'ghl:contact:551' },
        { idempotencyKey: 'wf-1' },
      );

      expect(result.sourceTrackingId).toBe('same');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      for (const [, init] of mockFetch.mock.calls) {
        expect(init.headers['Idempotency-Key']).toBe('wf-1');
        expect(JSON.parse(init.body as string).data.message.externalId).toBe('ghl:contact:551');
      }
    });

    it('tells the user to re-run with the key when a keyed send gives up', async () => {
      const mockFetch = jest.fn().mockRejectedValue(transportFailure('ENOTFOUND'));
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(
        client.sendEmail(
          { to: ['x@y.com'], from: 'a@b.com', subject: 's', text: 't' },
          { idempotencyKey: 'wf-1' },
        ),
      ).rejects.toMatchObject({
        name: 'NetworkError',
        suggestion: expect.stringContaining('--idempotency-key wf-1'),
        requestId: expect.stringMatching(/^pbcli-/),
      });
    });

    it('explains a 422 on a keyed send as a reused key', async () => {
      const mockFetch = jest.fn().mockResolvedValue(
        fakeResponse(422, {
          errors: [{ code: 422, title: 'Unprocessable Entity', details: 'Idempotency-Key was already used with a different request' }],
        }),
      );
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(
        client.sendEmail(
          { to: ['x@y.com'], from: 'a@b.com', subject: 's', text: 't' },
          { idempotencyKey: 'wf-1' },
        ),
      ).rejects.toMatchObject({ suggestion: expect.stringContaining('already used') });
    });

    it('throws AuthError on 401', async () => {
      const mockFetch = makeFetch(401, { error: 'Unauthorized' });
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(
        client.sendEmail({ to: ['x@y.com'], from: 'a@b.com', subject: 's', text: 't' }),
      ).rejects.toThrow(AuthError);
    });

    it('throws ApiError on non-401 error', async () => {
      const mockFetch = makeFetch(422, 'Unprocessable');
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(
        client.sendEmail({ to: ['x@y.com'], from: 'a@b.com', subject: 's', text: 't' }),
      ).rejects.toThrow(ApiError);
    });
  });

  describe('getMessageStatus', () => {
    it('calls the correct endpoint', async () => {
      const responseBody = {
        sourceTrackingId: 'track-1',
        data: { message: { id: '1', message_deliveries: [] } },
      };
      const mockFetch = makeFetch(200, responseBody);
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);

      const result = await client.getMessageStatus('track-1');
      expect(result.sourceTrackingId).toBe('track-1');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.paubox.com/v1/email/message_receipt?sourceTrackingId=track-1',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Token token=testapikey' }),
        }),
      );
    });

    it('URL-encodes the tracking ID', async () => {
      const mockFetch = makeFetch(200, { sourceTrackingId: 'a b', data: { message: { id: '1', message_deliveries: [] } } });
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await client.getMessageStatus('a b');
      expect(mockFetch.mock.calls[0][0]).toContain('sourceTrackingId=a%20b');
    });

    it('throws AuthError on 401', async () => {
      const mockFetch = makeFetch(401, {});
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(client.getMessageStatus('x')).rejects.toThrow(AuthError);
    });
  });

  describe('validateCredentials', () => {
    it('probes message_receipt, which authenticates, not the unrouted GET /messages', async () => {
      const mockFetch = makeFetch(404, {});
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);

      // A valid key on an unknown tracking id answers 404, so 404 must pass.
      expect(await client.validateCredentials()).toBe(true);
      expect(mockFetch.mock.calls[0][0]).toBe(
        'https://api.paubox.com/v1/email/message_receipt?sourceTrackingId=credential-check',
      );
    });

    it('returns true when status is not 401', async () => {
      const mockFetch = makeFetch(200, {});
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      expect(await client.validateCredentials()).toBe(true);
    });

    it('returns false on 401', async () => {
      const mockFetch = makeFetch(401, {});
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      expect(await client.validateCredentials()).toBe(false);
    });

    // A network failure is not evidence the key is bad. Reporting it as
    // "credentials are invalid" is what sent users to rotate a working key.
    it('surfaces a network failure instead of calling the key invalid', async () => {
      const mockFetch = jest.fn().mockRejectedValue(transportFailure('ENOTFOUND'));
      const client = new PauboxApiClient(creds, mockFetch as unknown as typeof fetch);
      await expect(client.validateCredentials()).rejects.toThrow(NetworkError);
    });
  });
});

describe('resolveAttachments', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paubox-attach-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reads a file and returns base64 content', () => {
    const filePath = path.join(tmpDir, 'test.txt');
    fs.writeFileSync(filePath, 'hello');
    const [att] = resolveAttachments([filePath]);
    expect(att.fileName).toBe('test.txt');
    expect(att.contentType).toBe('text/plain');
    expect(att.content).toBe(Buffer.from('hello').toString('base64'));
  });

  it('detects MIME type from extension', () => {
    const filePath = path.join(tmpDir, 'doc.pdf');
    fs.writeFileSync(filePath, '%PDF');
    const [att] = resolveAttachments([filePath]);
    expect(att.contentType).toBe('application/pdf');
  });

  it('throws a validation error naming the missing file', () => {
    expect(() => resolveAttachments(['/nonexistent/file.txt'])).toThrow(ValidationError);
    expect(() => resolveAttachments(['/nonexistent/file.txt'])).toThrow(
      'Attachment not found: /nonexistent/file.txt',
    );
  });

  it('lists every missing file in one pass', () => {
    expect(() => resolveAttachments(['/no/a.txt', '/no/b.txt'])).toThrow(
      '2 attachments not found.',
    );
  });
});
