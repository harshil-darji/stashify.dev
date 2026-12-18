// Slice F. A fake MCP app with its own OAuth server, and an app server whose catalog lists it.
//
//   import { test, expect } from './fixtures/fakeApp';
//   test('…', async ({ page, signIn, fakeApp }) => { … fakeApp.fake.calls … });
//
// The fake (tests/helpers/fakeMcp.ts) runs in the worker on 127.0.0.1 and auto-approves its
// /authorize. The app server is started once per worker with CONNECTORS_EXTRA_CATALOG pointing
// at a catalog with that one entry (id `fake-notes`), and CONNECTORS_ALLOW_LOOPBACK=1. Its
// PUBLIC_URL is the 127.0.0.1 base URL, so OAuth is allowed over plain http on loopback.
// `baseURL` is overridden, so `page`, `signIn` and `createNote` all talk to that server.
import { startFakeMcp, fakeCatalogEntry, writeExtraCatalog, type FakeMcp } from '../../tests/helpers/fakeMcp';
import { startAppServer, type AppServer } from './server';
import { test as base, expect } from './test';

export const FAKE_APP_ID = 'fake-notes';
export const FAKE_APP_NAME = 'Field Notes';

export interface FakeApp {
  fake: FakeMcp;
  server: AppServer;
}

export const test = base.extend<object, { fakeApp: FakeApp }>({
  fakeApp: [async ({}, use) => {
    const fake = await startFakeMcp({ auth: 'oauth' });
    const catalog = writeExtraCatalog([
      fakeCatalogEntry(fake, FAKE_APP_ID, {
        name: FAKE_APP_NAME,
        description: 'Notes and pages from a sample workspace.',
        category: 'docs',
      }),
    ]);
    const server = await startAppServer({
      CONNECTORS_EXTRA_CATALOG: catalog.file,
      CONNECTORS_ALLOW_LOOPBACK: '1',
    });
    try {
      await use({ fake, server });
    } finally {
      await server.stop();
      await fake.close();
      catalog.cleanup();
    }
  }, { scope: 'worker' }],
  baseURL: async ({ fakeApp }, use) => {
    await use(fakeApp.server.baseURL);
  },
});

export { expect };
