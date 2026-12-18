import { bindings, defineConfig, triggers } from 'cf/config';

// D1 migrations use the default `migrations` directory.
export default defineConfig({
  accountId: '86ff820ef99c8f2a035eb3ab03ce095a',
  worker: {
    name: 'jp-bent-build',
    compatibilityDate: '2026-10-01',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: './src/worker.ts',
    observability: { enabled: true },
    domains: ['jp.bent.build'],
    triggers: [triggers.scheduled({ schedule: '* * * * *' })],
    env: {
      CATEGORY_ICON_MODEL: bindings.text('gpt-image-2.5-sunburst-2026-09-08'),
      DB: bindings.d1({
        name: 'jp-bent-build',
        id: '494e1afb-5e5f-4268-b07d-f298abdc2a7d',
      }),
      SESSION: bindings.kv({ id: '60dafa46ce954aa090382e6729e8f1cb' }),
      MEDIA: bindings.r2({ name: 'jp-bent-build-media' }),
      EMAIL: bindings.sendEmail({
        allowedSenderAddresses: ['login@auth.jp.bent.build'],
      }),
      IMAGES: bindings.images({}),
    },
  },
});
