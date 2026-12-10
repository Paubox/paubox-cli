import { PauboxApiClient } from '../../src/lib/api';
import { fakeResponse } from '../helpers/fake-response';

const BASE = 'https://api.paubox.com/v1/email/dynamic_templates';
const template = { id: 5, name: 'welcome', body: 'Hello {{name}}' };

function client(...responses: Response[]) {
  const fetchFn = jest.fn();
  for (const r of responses) fetchFn.mockResolvedValueOnce(r);
  return { fetchFn, api: new PauboxApiClient({ apiKey: 'k' }, fetchFn as unknown as typeof fetch) };
}

describe('dynamic templates', () => {
  it('lists every template from the unpaginated `templates` array', async () => {
    const { fetchFn, api } = client(fakeResponse(200, { templates: [template] }));
    await expect(api.listTemplates()).resolves.toEqual([template]);
    expect(fetchFn.mock.calls[0][0]).toBe(BASE);
  });

  it('creates a template as multipart with the body as an .hbs file', async () => {
    const { fetchFn, api } = client(fakeResponse(201, template));
    await api.createTemplate('welcome', 'Hello {{name}}');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(BASE);
    expect(init.method).toBe('POST');
    const form = init.body as FormData;
    expect(form.get('data[name]')).toBe('welcome');
    const file = form.get('data[body]') as File;
    expect(file.name).toBe('welcome.hbs');
    await expect(file.text()).resolves.toBe('Hello {{name}}');
  });

  it('updates and deletes by id', async () => {
    const { fetchFn, api } = client(fakeResponse(200, template), fakeResponse(200, { message: 'ok' }));
    await api.updateTemplate(5, { body: 'Hi' });
    await api.deleteTemplate(5);
    expect(fetchFn.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      [`${BASE}/5`, 'PATCH'],
      [`${BASE}/5`, 'DELETE'],
    ]);
    expect((fetchFn.mock.calls[0][1].body as FormData).get('data[name]')).toBeNull();
  });
});
